'use client';

import * as React from 'react';
import { ActivityIcon, RefreshCwIcon, ShieldCheckIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { ProspeoAdminStatus } from '@/lib/recruiter-outreach/types';

export function ProspeoAdminPanel() {
  const [status, setStatus] = React.useState<ProspeoAdminStatus | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadStatus = React.useCallback(async (forceTest = false) => {
    if (forceTest) setTesting(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/recruiter-outreach/admin', {
        method: forceTest ? 'POST' : 'GET',
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not load Prospeo provider status.');
        return;
      }
      setStatus(data as ProspeoAdminStatus);
    } catch {
      setError('Failed to reach Prospeo admin status endpoint.');
    } finally {
      setLoading(false);
      setTesting(false);
    }
  }, []);

  React.useEffect(() => {
    void Promise.resolve().then(() => loadStatus(false));
  }, [loadStatus]);

  return (
    <section
      aria-label="Provider administration"
      className="border-border/70 bg-card space-y-4 rounded-[16px] border p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="bg-primary/10 text-primary flex size-9 items-center justify-center rounded-[10px]">
            <ShieldCheckIcon className="size-4.5" />
          </div>
          <div>
            <h2 className="text-foreground text-[15px] font-medium">
              Provider Administration · Prospeo
            </h2>
            <p className="text-muted-foreground text-[12px]">
              Server-side integration status, free-tier credit guardrails, and queue health. API keys are never exposed.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || testing}
          onClick={() => void loadStatus(true)}
          className="h-8 rounded-[10px] px-3 text-[12px]"
        >
          <RefreshCwIcon className={`mr-1.5 size-3.5 ${testing ? 'animate-spin' : ''}`} />
          Test Connection
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-[12px]">
          {error}
        </p>
      )}

      {loading && !status ? (
        <div className="text-muted-foreground flex items-center gap-2 text-[12px]">
          <ActivityIcon className="size-3.5 animate-pulse" />
          <span>Checking Prospeo provider status...</span>
        </div>
      ) : status ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="border-border/60 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
            <div className="text-muted-foreground">Connection &amp; Plan</div>
            <div className="mt-1 flex items-center gap-2">
              <Badge
                variant="outline"
                className={
                  status.connectionStatus === 'connected'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : status.connectionStatus === 'error'
                      ? 'border-destructive/30 bg-destructive/10 text-destructive'
                      : 'border-border bg-muted text-muted-foreground'
                }
              >
                {status.connectionStatus}
              </Badge>
              <span className="font-medium text-foreground">
                {status.account?.currentPlan || (status.configured ? 'Configured' : 'Not configured')}
              </span>
            </div>
            {status.connectionError && (
              <p className="text-destructive mt-1 text-[11px]">{status.connectionError}</p>
            )}
          </div>

          <div className="border-border/60 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
            <div className="text-muted-foreground">Prospeo Credits</div>
            <div className="mt-1 font-medium text-foreground">
              {status.account
                ? `${status.account.remainingCredits} available · ${status.account.usedCredits} used`
                : `Local cap: ${status.limits.monthlyCreditLimit}/mo`}
            </div>
            <div className="text-muted-foreground mt-0.5 text-[11px]">
              Next renewal:{' '}
              {status.account?.nextQuotaRenewalDate
                ? new Date(status.account.nextQuotaRenewalDate).toLocaleDateString()
                : 'N/A'}
            </div>
          </div>

          <div className="border-border/60 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
            <div className="text-muted-foreground">Daily Request Usage</div>
            <div className="mt-1 font-medium text-foreground">
              Search: {status.usage.dailySearchCount} / {status.limits.dailySearchLimit}
            </div>
            <div className="text-muted-foreground mt-0.5 text-[11px]">
              Enrich: {status.usage.dailyEnrichCount} / {status.limits.dailyEnrichLimit} · Monthly tracked:{' '}
              {status.usage.monthlyCreditsReservedOrUsed}/{status.limits.monthlyCreditLimit}
            </div>
          </div>

          <div className="border-border/60 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
            <div className="text-muted-foreground">Discovery Queue</div>
            <div className="mt-1 font-medium text-foreground">
              Pending: {status.usage.pendingQueueCount} · Failed: {status.usage.failedLookupCount}
            </div>
            <div className="text-muted-foreground mt-0.5 text-[11px]">
              Quota exhausted: {status.usage.quotaExhaustedCount} · Free-only:{' '}
              {status.freeOnly ? 'Yes' : 'No'}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
