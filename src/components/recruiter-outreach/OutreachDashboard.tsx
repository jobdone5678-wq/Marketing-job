'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  BriefcaseIcon,
  InfoIcon,
  MailIcon,
  MessageSquareReplyIcon,
  RefreshCwIcon,
  UserSearchIcon,
  XIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { WorkspaceError, WorkspaceSkeleton } from '@/components/layout/workspace-ui';
import type {
  DiscoveryQueueItem,
  OutreachDashboardContactItem,
  OutreachJobRecord,
  OutreachSummaryStats,
} from '@/lib/recruiter-outreach/types';
import { OutreachStats } from './OutreachStats';
import { OutreachFilters, type OutreachFilterValues } from './OutreachFilters';
import { RecruiterContactsTable } from './RecruiterContactsTable';
import { DiscoveryQueue } from './DiscoveryQueue';
import { EmailComposer } from './EmailComposer';
import { ProspeoAdminPanel } from './ProspeoAdminPanel';
import { PullContactsPanel } from './PullContactsPanel';
import { JobDiscoveryBadge } from './JobDiscoveryBadge';

export type OutreachTab =
  | 'all'
  | 'job_matches'
  | 'drafts'
  | 'sent'
  | 'replies'
  | 'queue';

interface DashboardPayload {
  access: {
    tier: string;
    isAdmin: boolean;
    canAccessProspeo: boolean;
  };
  stats: OutreachSummaryStats;
  contacts: OutreachDashboardContactItem[];
  jobs: OutreachJobRecord[];
  queue: DiscoveryQueueItem[];
  suppressedEmails: string[];
}

const EMPTY_FILTERS: OutreachFilterValues = {
  company: '',
  jobTitle: '',
  source: '',
  verification: '',
  relevance: '',
  status: '',
  dateRange: '',
};

const TABS: Array<{ id: OutreachTab; label: string }> = [
  { id: 'all', label: 'All Contacts' },
  { id: 'job_matches', label: 'Job Matches' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'replies', label: 'Replies' },
  { id: 'queue', label: 'Discovery Queue' },
];

export function OutreachDashboard({ initialData }: { initialData?: DashboardPayload | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const jobSlugFilter = searchParams.get('job') || '';

  const [data, setData] = React.useState<DashboardPayload | null>(initialData ?? null);
  const [loading, setLoading] = React.useState(!initialData);
  const [error, setError] = React.useState<string | null>(null);
  const [activeTab, setActiveTab] = React.useState<OutreachTab>('all');
  const [filters, setFilters] = React.useState<OutreachFilterValues>(EMPTY_FILTERS);
  const [syncingReplies, setSyncingReplies] = React.useState(false);
  const [retryingQueue, setRetryingQueue] = React.useState(false);
  const [referenceNow] = React.useState(() => Date.now());

  const [composerState, setComposerState] = React.useState<{
    open: boolean;
    contact: OutreachDashboardContactItem | null;
    action: 'compose' | 'generate' | 'draft' | 'send';
  }>({ open: false, contact: null, action: 'compose' });

  const loadData = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (jobSlugFilter) qs.set('job', jobSlugFilter);
      const url = `/api/recruiter-outreach${qs.toString() ? `?${qs}` : ''}`;
      const res = await fetch(url, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Could not load recruiter outreach data.');
        return;
      }
      setData(json as DashboardPayload);
    } catch {
      setError('Unable to load recruiter outreach data. Please retry.');
    } finally {
      setLoading(false);
    }
  }, [jobSlugFilter]);

  React.useEffect(() => {
    void Promise.resolve().then(() => loadData(Boolean(initialData)));
  }, [loadData, initialData]);

  // Supabase Realtime updates without full-page refresh
  React.useEffect(() => {
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void loadData(true);
      }, 200);
    };

    const channel = supabase
      .channel(`recruiter-outreach-${crypto.randomUUID()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'outreach_jobs' },
        scheduleRefresh,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'recruiter_contacts' },
        scheduleRefresh,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'job_recruiter_contacts' },
        scheduleRefresh,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'contact_discovery_queue' },
        scheduleRefresh,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'recruiter_outreach_messages' },
        scheduleRefresh,
      )
      .subscribe();

    const onFocus = () => scheduleRefresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') scheduleRefresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      void supabase.removeChannel(channel);
    };
  }, [loadData]);

  const handleSyncReplies = async () => {
    if (syncingReplies) return;
    setSyncingReplies(true);
    try {
      const res = await fetch('/api/recruiter-outreach/sync-replies', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Could not sync replies from Gmail.');
        return;
      }
      toast.success(
        `Checked ${json.checked} threads: ${json.repliesDetected} replies, ${json.bouncesDetected} bounces detected.`,
      );
      await loadData(true);
    } catch {
      toast.error('Network error syncing Gmail replies.');
    } finally {
      setSyncingReplies(false);
    }
  };

  const handleRetryQueue = async (jobSlug?: string) => {
    if (retryingQueue) return;
    setRetryingQueue(true);
    try {
      const res = await fetch('/api/recruiter-outreach/queue/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(jobSlug ? { jobSlug } : {}),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Could not retry discovery queue.');
        return;
      }
      toast.success(`Re-queued ${json.requeued} job(s), processed ${json.processed}.`);
      await loadData(true);
    } catch {
      toast.error('Failed to retry discovery queue.');
    } finally {
      setRetryingQueue(false);
    }
  };

  const handleSuppressContact = async (contact: OutreachDashboardContactItem) => {
    if (!contact.email) return;
    try {
      const res = await fetch('/api/recruiter-outreach/suppression', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: contact.email,
          reason: 'manual_opt_out',
          notes: 'Suppressed from Recruiter Outreach dashboard',
        }),
      });
      if (!res.ok) {
        toast.error('Could not add contact to suppression list.');
        return;
      }
      toast.success(`${contact.email} added to your suppression list.`);
      await loadData(true);
    } catch {
      toast.error('Network error adding contact to suppression list.');
    }
  };

  const filteredContacts = React.useMemo(() => {
    let items = data?.contacts ?? [];

    if (activeTab === 'drafts') {
      items = items.filter((c) => c.outreachStatus === 'DRAFT' || c.outreachStatus === 'READY_TO_SEND');
    } else if (activeTab === 'sent') {
      items = items.filter((c) => c.outreachStatus === 'SENT');
    } else if (activeTab === 'replies') {
      items = items.filter((c) => c.outreachStatus === 'REPLIED');
    }

    if (filters.company) {
      const q = filters.company.trim().toLowerCase();
      items = items.filter(
        (c) =>
          (c.companyName || '').toLowerCase().includes(q) ||
          (c.companyDomain || '').toLowerCase().includes(q),
      );
    }
    if (filters.jobTitle) {
      const q = filters.jobTitle.trim().toLowerCase();
      items = items.filter((c) => c.jobTitle.toLowerCase().includes(q));
    }
    if (filters.source) {
      items = items.filter((c) => c.discoverySource === filters.source);
    }
    if (filters.verification) {
      items = items.filter((c) => c.verificationStatus === filters.verification);
    }
    if (filters.relevance) {
      items = items.filter((c) => c.relevanceClassification === filters.relevance);
    }
    if (filters.status) {
      items = items.filter((c) => c.outreachStatus === filters.status);
    }
    if (filters.dateRange) {
      const hours =
        filters.dateRange === '24h' ? 24 : filters.dateRange === '7d' ? 24 * 7 : 24 * 30;
      const cutoff = referenceNow - hours * 3600 * 1000;
      items = items.filter((c) => Date.parse(c.discoveredAt) >= cutoff);
    }

    return items;
  }, [data?.contacts, activeTab, filters, referenceNow]);

  const contactsByJob = React.useMemo(() => {
    const map = new Map<string, OutreachDashboardContactItem[]>();
    for (const c of filteredContacts) {
      const list = map.get(c.jobSlug) ?? [];
      list.push(c);
      map.set(c.jobSlug, list);
    }
    return map;
  }, [filteredContacts]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="text-primary mb-1 flex items-center gap-2 text-[13px] font-medium">
            <span className="bg-primary inline-block h-1.5 w-1.5 rounded-full" />
            Automated Contact Discovery &amp; Gmail Outreach
          </div>
          <h1 className="text-foreground flex items-center gap-2.5 text-[24px] font-medium tracking-tight">
            <span className="bg-primary/10 text-primary flex size-9 items-center justify-center rounded-[12px]">
              <UserSearchIcon className="size-5" />
            </span>
            Recruiter Outreach
          </h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-[13px]">
            Review verified hiring contacts for imported jobs, draft grounded AI cover letters with your resume, and send individual emails via your connected Gmail account.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => setComposerState({ open: true, contact: null, action: 'compose' })}
            className="h-9 rounded-[12px] px-3.5 text-[13px]"
          >
            <MailIcon className="mr-1.5 size-3.5" />
            Draft &amp; Send Cover Letter
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => void loadData(false)}
            className="h-9 rounded-[12px] px-3 text-[13px]"
          >
            <RefreshCwIcon className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={syncingReplies}
            onClick={handleSyncReplies}
            className="h-9 rounded-[12px] px-3 text-[13px]"
          >
            <MessageSquareReplyIcon className={`mr-1.5 size-3.5 ${syncingReplies ? 'animate-spin' : ''}`} />
            Sync Gmail Replies
          </Button>
          <Button
            type="button"
            variant="outline"
            render={<Link href="/dashboard/jobs" />}
            className="h-9 rounded-[12px] px-3 text-[13px]"
          >
            <BriefcaseIcon className="mr-1.5 size-3.5" />
            Current Jobs
          </Button>
        </div>
      </div>

      {/* License notice for non-Prospeo external users */}
      {data && !data.access.canAccessProspeo && (
        <div className="border-border/70 bg-muted/30 text-muted-foreground flex items-start gap-2.5 rounded-[12px] border p-3.5 text-[12px]">
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-blue-600 dark:text-blue-400" />
          <span>
            Showing publicly published job-posting and company-website recruiting contacts. Provider-sourced contacts are restricted to authorized internal workspace accounts under data licensing policy.
          </span>
        </div>
      )}

      {/* Active Job Filter Banner (when linked from Current Jobs -> View Contacts) */}
      {jobSlugFilter && (
        <div className="border-primary/30 bg-primary/5 flex items-center justify-between gap-2 rounded-[12px] border px-4 py-2.5 text-[13px]">
          <span>
            Filtered to job: <strong className="font-semibold">{jobSlugFilter}</strong>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => router.push('/dashboard/recruiter-outreach')}
            className="h-7 rounded-[8px] px-2 text-[12px]"
          >
            <XIcon className="mr-1 size-3.5" />
            Clear job filter
          </Button>
        </div>
      )}

      {/* Summary Stats */}
      {data && <OutreachStats stats={data.stats} />}

      {/* Admin-only Prospeo Integration Panel */}
      {data?.access.isAdmin && <ProspeoAdminPanel />}

      {/* Direct Email & Contact Discovery inside Recruiter Outreach */}
      {data && (
        <PullContactsPanel
          canAccessProspeo={data.access.canAccessProspeo}
          onComplete={() => loadData(true)}
        />
      )}

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Outreach views"
        className="border-border/70 flex flex-wrap items-center gap-1.5 border-b pb-2"
      >
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-[10px] px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Filters (hidden on Discovery Queue tab) */}
      {activeTab !== 'queue' && (
        <OutreachFilters
          filters={filters}
          onChange={setFilters}
          onReset={() => setFilters(EMPTY_FILTERS)}
        />
      )}

      {/* Content */}
      {error && (
        <WorkspaceError message={error}>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadData(false)}>
            Retry
          </Button>
        </WorkspaceError>
      )}

      {loading && !data ? (
        <WorkspaceSkeleton rows={5} />
      ) : activeTab === 'queue' ? (
        <DiscoveryQueue
          items={data?.queue ?? []}
          retrying={retryingQueue}
          onRetryAll={() => void handleRetryQueue()}
          onRetrySingle={(slug) => void handleRetryQueue(slug)}
        />
      ) : activeTab === 'job_matches' ? (
        <div className="space-y-3">
          {(data?.jobs ?? []).length === 0 ? (
            <div className="border-border/80 bg-muted/10 rounded-[16px] border border-dashed p-10 text-center text-[13px] text-muted-foreground">
              No jobs registered yet. Open Current Jobs to start automatic contact discovery.
            </div>
          ) : (
            (data?.jobs ?? []).map((job) => {
              const matched = contactsByJob.get(job.jobSlug) ?? [];
              return (
                <div
                  key={job.id}
                  className="border-border/70 bg-card space-y-3 rounded-[16px] border p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <Link
                        href={`/dashboard/jobs/${encodeURIComponent(job.jobSlug)}`}
                        className="text-foreground hover:text-primary text-[15px] font-semibold hover:underline"
                      >
                        {job.title}
                      </Link>
                      <p className="text-muted-foreground text-[12px]">
                        {job.companyName || 'Company'}
                        {job.location ? ` · ${job.location}` : ''}
                        {job.department ? ` · ${job.department}` : ''}
                      </p>
                    </div>
                    <JobDiscoveryBadge
                      jobSlug={job.jobSlug}
                      status={job.discoveryStatus}
                      contactCount={matched.length}
                      compact
                    />
                  </div>
                  {matched.length > 0 && (
                    <RecruiterContactsTable
                      contacts={matched}
                      pageSize={5}
                      onCompose={(contact, action) =>
                        setComposerState({ open: true, contact, action })
                      }
                      onSuppress={(contact) => void handleSuppressContact(contact)}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <RecruiterContactsTable
          contacts={filteredContacts}
          onCompose={(contact, action) =>
            setComposerState({ open: true, contact, action })
          }
          onSuppress={(contact) => void handleSuppressContact(contact)}
        />
      )}

      {/* Direct Email Composer */}
      <EmailComposer
        isOpen={composerState.open}
        contact={composerState.contact}
        initialAction={composerState.action}
        onClose={() =>
          setComposerState({ open: false, contact: null, action: 'compose' })
        }
        onSuccess={() => void loadData(true)}
      />
    </div>
  );
}
