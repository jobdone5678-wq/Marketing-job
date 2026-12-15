'use client';

import { RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { DiscoveryQueueItem } from '@/lib/recruiter-outreach/types';
import { QueueStatusBadge } from './OutreachStatusBadge';

interface DiscoveryQueueProps {
  items: DiscoveryQueueItem[];
  retrying: boolean;
  onRetryAll: () => void;
  onRetrySingle: (jobSlug: string) => void;
}

export function DiscoveryQueue({
  items,
  retrying,
  onRetryAll,
  onRetrySingle,
}: DiscoveryQueueProps) {
  const retryableCount = items.filter(
    (item) => item.status === 'failed' || item.status === 'quota_exhausted' || item.status === 'pending',
  ).length;

  return (
    <div className="border-border/70 bg-card overflow-hidden rounded-[16px] border">
      <div className="border-border/60 flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5">
        <div>
          <h3 className="text-foreground text-[14px] font-medium">Persistent Discovery Queue</h3>
          <p className="text-muted-foreground text-[12px]">
            Jobs registered asynchronously for recruiter contact lookup. Page refreshes do not re-spend credits.
          </p>
        </div>
        {retryableCount > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={retrying}
            onClick={onRetryAll}
            className="h-8 rounded-[10px] px-3 text-[12px]"
          >
            <RefreshCwIcon className={`mr-1.5 size-3.5 ${retrying ? 'animate-spin' : ''}`} />
            Retry Pending / Exhausted ({retryableCount})
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="text-muted-foreground p-8 text-center text-[13px]">
          No discovery tasks queued yet. Browse Current Jobs to automatically register roles for contact discovery.
        </div>
      ) : (
        <div className="divide-border/60 divide-y">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-foreground truncate text-[13px] font-medium">
                    {item.jobTitle}
                  </span>
                  <QueueStatusBadge status={item.status} />
                </div>
                <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[12px]">
                  <span>{item.companyName || 'Unknown company'}</span>
                  {item.companyDomain && <span>· {item.companyDomain}</span>}
                  <span>· Attempts: {item.attempts}/{item.maxAttempts}</span>
                  <span>· Updated {new Date(item.updatedAt).toLocaleString()}</span>
                </div>
                {item.lastError && (
                  <p className="text-destructive text-[12px]">{item.lastError}</p>
                )}
              </div>

              {(item.status === 'failed' || item.status === 'quota_exhausted' || item.status === 'no_contact_found') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={retrying}
                  onClick={() => onRetrySingle(item.jobSlug)}
                  className="h-8 shrink-0 rounded-[10px] px-3 text-[12px]"
                >
                  <RefreshCwIcon className="mr-1.5 size-3" />
                  Retry
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
