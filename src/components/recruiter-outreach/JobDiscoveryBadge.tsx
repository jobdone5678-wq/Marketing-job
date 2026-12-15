'use client';

import Link from 'next/link';
import { AlertTriangle, CheckCircle2, Loader2, SearchX, Users } from 'lucide-react';
import type { JobDiscoveryStatus } from '@/lib/recruiter-outreach/types';

interface JobDiscoveryBadgeProps {
  jobSlug: string;
  status?: JobDiscoveryStatus | null;
  contactCount?: number;
  compact?: boolean;
}

export function JobDiscoveryBadge({
  jobSlug,
  status,
  contactCount = 0,
  compact = false,
}: JobDiscoveryBadgeProps) {
  if (!status) return null;

  const outreachHref = `/dashboard/recruiter-outreach?job=${encodeURIComponent(jobSlug)}`;

  if (status === 'contacts_available' || contactCount > 0) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300/80 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
          <CheckCircle2 className="size-3 shrink-0" />
          <span>
            Contacts Available{contactCount > 0 ? ` (${contactCount})` : ''}
          </span>
        </span>
        <Link
          href={outreachHref}
          className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-neutral-800 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
        >
          <Users className="size-3 shrink-0" />
          <span>View Contacts</span>
        </Link>
      </div>
    );
  }

  if (status === 'pending' || status === 'discovering') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-800 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300">
        <Loader2 className="size-3 shrink-0 animate-spin" />
        <span>Discovering Contacts</span>
      </span>
    );
  }

  if (status === 'quota_exhausted') {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/80 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
          <AlertTriangle className="size-3 shrink-0" />
          <span>Quota Exhausted</span>
        </span>
        {!compact && (
          <Link
            href={outreachHref}
            className="text-[11px] font-medium text-neutral-600 underline hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
          >
            View Contacts
          </Link>
        )}
      </div>
    );
  }

  if (status === 'failed') {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-[11px] font-medium text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
          <AlertTriangle className="size-3 shrink-0" />
          <span>Discovery Failed</span>
        </span>
        {!compact && (
          <Link
            href={outreachHref}
            className="text-[11px] font-medium text-neutral-600 underline hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
          >
            View Contacts
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-0.5 text-[11px] font-medium text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
        <SearchX className="size-3 shrink-0" />
        <span>No Contact Found</span>
      </span>
      {!compact && (
        <Link
          href={outreachHref}
          className="text-[11px] font-medium text-neutral-600 underline hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
        >
          View Contacts
        </Link>
      )}
    </div>
  );
}
