'use client';

import * as React from 'react';
import { BriefcaseIcon, Loader2Icon, SearchIcon, SparklesIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface PullContactsPanelProps {
  canAccessProspeo: boolean;
  onComplete: () => Promise<void> | void;
}

export function PullContactsPanel({ canAccessProspeo, onComplete }: PullContactsPanelProps) {
  const [companyName, setCompanyName] = React.useState('');
  const [companyDomain, setCompanyDomain] = React.useState('');
  const [targetRole, setTargetRole] = React.useState('');
  const [jobQuery, setJobQuery] = React.useState('');
  const [pullingCompany, setPullingCompany] = React.useState(false);
  const [pullingJobs, setPullingJobs] = React.useState(false);
  const [lastResult, setLastResult] = React.useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  const handleCompanyPull = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pullingCompany || pullingJobs) return;
    if (!companyName.trim() && !companyDomain.trim()) {
      toast.error('Enter a company name or domain to pull recruiter contacts.');
      return;
    }

    setPullingCompany(true);
    setLastResult(null);
    try {
      const res = await fetch('/api/recruiter-outreach/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'company',
          companyName: companyName.trim() || undefined,
          companyDomain: companyDomain.trim() || undefined,
          targetRole: targetRole.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const msg = json.error || 'Failed to pull contacts for this company.';
        setLastResult({ tone: 'error', text: msg });
        toast.error(msg);
        return;
      }

      if (json.status === 'failed' || json.status === 'quota_exhausted') {
        const msg = json.errorMessage || 'Contact lookup could not complete.';
        setLastResult({ tone: 'error', text: msg });
        toast.error(msg);
      } else if ((json.contactsCount ?? 0) > 0) {
        const msg = `Found ${json.contactsCount} contact(s) (${json.contactsSaved} newly saved) for ${companyName.trim() || companyDomain.trim()}.`;
        setLastResult({ tone: 'success', text: msg });
        toast.success(msg);
      } else {
        const msg = `No verified recruiter emails found yet for ${companyName.trim() || companyDomain.trim()}. Try adding the exact company domain (e.g. company.com).`;
        setLastResult({ tone: 'info', text: msg });
        toast.info(msg);
      }

      await onComplete();
    } catch {
      setLastResult({ tone: 'error', text: 'Network error while pulling recruiter contacts.' });
      toast.error('Network error while pulling recruiter contacts.');
    } finally {
      setPullingCompany(false);
    }
  };

  const handleJobsPull = async () => {
    if (pullingCompany || pullingJobs) return;
    setPullingJobs(true);
    setLastResult(null);
    try {
      const res = await fetch('/api/recruiter-outreach/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'current_jobs',
          query: jobQuery.trim() || undefined,
          limit: 5,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const msg = json.error || 'Could not pull contacts from current jobs.';
        setLastResult({ tone: 'error', text: msg });
        toast.error(msg);
        return;
      }

      const msg = `Synced ${json.fetched ?? 0} job(s), registered ${json.registered ?? 0}, re-queued ${json.requeued ?? 0}, and processed ${json.processed ?? 0} contact lookups.`;
      setLastResult({ tone: 'success', text: msg });
      toast.success(msg);
      await onComplete();
    } catch {
      setLastResult({ tone: 'error', text: 'Network error pulling contacts from current jobs.' });
      toast.error('Network error pulling contacts from current jobs.');
    } finally {
      setPullingJobs(false);
    }
  };

  return (
    <section
      aria-label="Pull recruiter contacts and emails"
      className="border-border/70 bg-card space-y-4 rounded-[16px] border p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="bg-primary/10 text-primary flex size-9 items-center justify-center rounded-[10px]">
            <SparklesIcon className="size-4.5" />
          </div>
          <div>
            <h2 className="text-foreground text-[15px] font-medium">
              Pull Recruiter Contacts &amp; Emails
            </h2>
            <p className="text-muted-foreground text-[12px]">
              {canAccessProspeo
                ? 'Look up verified recruiter emails directly by company/domain via Prospeo or pull contacts for Current Jobs right here.'
                : 'Pull publicly listed recruiter contacts by company/domain or sync from Current Jobs right here.'}
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleCompanyPull} className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          aria-label="Company name"
          placeholder="Company name (e.g. Stripe)"
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          className="h-9 rounded-[10px] text-[13px]"
        />
        <Input
          aria-label="Company domain"
          placeholder="Company domain (e.g. stripe.com)"
          value={companyDomain}
          onChange={(e) => setCompanyDomain(e.target.value)}
          className="h-9 rounded-[10px] text-[13px]"
        />
        <Input
          aria-label="Target recruiter or job role"
          placeholder="Role / title (optional, e.g. Recruiter)"
          value={targetRole}
          onChange={(e) => setTargetRole(e.target.value)}
          className="h-9 rounded-[10px] text-[13px]"
        />
        <Button
          type="submit"
          disabled={pullingCompany || pullingJobs}
          className="h-9 rounded-[10px] px-4 text-[13px]"
        >
          {pullingCompany ? (
            <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
          ) : (
            <SearchIcon className="mr-1.5 size-3.5" />
          )}
          Pull Emails &amp; Contacts
        </Button>
      </form>

      <div className="border-border/60 flex flex-col gap-2.5 border-t pt-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <span className="text-muted-foreground shrink-0 text-[12px] font-medium">
            Or pull from Current Jobs:
          </span>
          <Input
            aria-label="Job search keyword"
            placeholder="Optional keyword (e.g. software, diesel, nurse)"
            value={jobQuery}
            onChange={(e) => setJobQuery(e.target.value)}
            className="h-8 max-w-xs rounded-[10px] text-[12px]"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pullingCompany || pullingJobs}
          onClick={() => void handleJobsPull()}
          className="h-8 shrink-0 rounded-[10px] px-3 text-[12px]"
        >
          {pullingJobs ? (
            <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
          ) : (
            <BriefcaseIcon className="mr-1.5 size-3.5" />
          )}
          Pull Contacts from Current Jobs
        </Button>
      </div>

      {lastResult && (
        <p
          role={lastResult.tone === 'error' ? 'alert' : 'status'}
          className={`text-[12px] ${
            lastResult.tone === 'error'
              ? 'text-destructive'
              : lastResult.tone === 'success'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-muted-foreground'
          }`}
        >
          {lastResult.text}
        </p>
      )}
    </section>
  );
}
