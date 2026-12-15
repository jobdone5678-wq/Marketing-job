'use client';

import type {
  DiscoveryQueueStatus,
  OutreachMessageStatus,
  RelevanceClassification,
  VerificationStatus,
} from '@/lib/recruiter-outreach/types';
import { Badge } from '@/components/ui/badge';

const OUTREACH_STYLES: Record<OutreachMessageStatus, { label: string; className: string }> = {
  NOT_CONTACTED: {
    label: 'Not Contacted',
    className: 'border-border bg-muted/40 text-muted-foreground',
  },
  DRAFT: {
    label: 'Draft Saved',
    className: 'border-blue-500/20 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  },
  READY_TO_SEND: {
    label: 'Ready to Send',
    className: 'border-indigo-500/20 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  },
  SENDING: {
    label: 'Sending...',
    className: 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  SENT: {
    label: 'Sent',
    className: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  REPLIED: {
    label: 'Replied',
    className: 'border-primary/30 bg-primary/10 text-primary',
  },
  FAILED: {
    label: 'Failed',
    className: 'border-destructive/30 bg-destructive/10 text-destructive',
  },
  SUPPRESSED: {
    label: 'Suppressed',
    className: 'border-amber-600/30 bg-amber-600/10 text-amber-800 dark:text-amber-300',
  },
};

export function OutreachStatusBadge({ status }: { status: OutreachMessageStatus }) {
  const cfg = OUTREACH_STYLES[status] ?? OUTREACH_STYLES.NOT_CONTACTED;
  return (
    <Badge variant="outline" className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cfg.className}`}>
      {cfg.label}
    </Badge>
  );
}

export function VerificationBadge({ status }: { status: VerificationStatus }) {
  if (status === 'verified') {
    return (
      <Badge
        variant="outline"
        className="rounded-full border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
      >
        Verified
      </Badge>
    );
  }
  if (status === 'catch_all') {
    return (
      <Badge
        variant="outline"
        className="rounded-full border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
      >
        Catch-all
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-border bg-muted/40 text-muted-foreground rounded-full px-2 py-0.5 text-[11px]">
      {status === 'unverified' ? 'Unverified' : 'Public / Unchecked'}
    </Badge>
  );
}

const RELEVANCE_LABELS: Record<RelevanceClassification, string> = {
  JOB_SPECIFIC: 'Job Specific',
  DEPARTMENT_RECRUITER: 'Dept Recruiter',
  COMPANY_RECRUITER: 'Company Recruiter',
  GENERAL_RECRUITMENT: 'General Recruiting',
  UNVERIFIED: 'Unverified',
};

export function RelevanceBadge({ classification }: { classification: RelevanceClassification }) {
  const highlight =
    classification === 'JOB_SPECIFIC' || classification === 'DEPARTMENT_RECRUITER';
  return (
    <Badge
      variant="outline"
      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
        highlight
          ? 'border-primary/25 bg-primary/10 text-primary'
          : 'border-border bg-muted/40 text-muted-foreground'
      }`}
    >
      {RELEVANCE_LABELS[classification] ?? classification}
    </Badge>
  );
}

export function QueueStatusBadge({ status }: { status: DiscoveryQueueStatus }) {
  const map: Record<DiscoveryQueueStatus, string> = {
    pending: 'border-blue-500/20 bg-blue-500/10 text-blue-700 dark:text-blue-300',
    processing: 'border-indigo-500/20 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
    completed: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    no_contact_found: 'border-border bg-muted/50 text-muted-foreground',
    quota_exhausted: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    failed: 'border-destructive/30 bg-destructive/10 text-destructive',
    skipped: 'border-border bg-muted/40 text-muted-foreground',
  };
  return (
    <Badge
      variant="outline"
      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${map[status] ?? map.pending}`}
    >
      {status.replaceAll('_', ' ')}
    </Badge>
  );
}
