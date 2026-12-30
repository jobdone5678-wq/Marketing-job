import { assertAdminAccess } from './access-policy';
import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import type { OutreachDbClient } from './contact-repository';
import { CreditManager } from './credit-manager';
import { ProspeoClient, ProspeoClientError } from './providers/prospeo';
import type { OutreachAccessContext, ProspeoAccountInfo, ProspeoAdminStatus } from './types';

async function getDb(injectedDb?: OutreachDbClient): Promise<OutreachDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as OutreachDbClient;
}

export async function getProspeoAdminStatus(
  ctx: OutreachAccessContext,
  options?: {
    forceRefresh?: boolean;
    db?: OutreachDbClient;
    prospeoClient?: ProspeoClient;
    config?: RecruiterOutreachConfig;
  },
): Promise<ProspeoAdminStatus> {
  assertAdminAccess(ctx);

  const cfg = options?.config ?? getRecruiterOutreachConfig();
  const prospeo = options?.prospeoClient ?? new ProspeoClient({ enabled: cfg.prospeoEnabled });
  const db = await getDb(options?.db);
  const creditManager = new CreditManager({
    db: db as unknown as NonNullable<ConstructorParameters<typeof CreditManager>[0]>['db'],
    prospeoClient: prospeo,
    config: cfg,
  });

  let account: ProspeoAccountInfo | null = null;
  let connectionStatus: ProspeoAdminStatus['connectionStatus'] = 'unconfigured';
  let connectionError: string | null = null;

  if (prospeo.isConfigured()) {
    try {
      account = await creditManager.getAccountInfo({ forceRefresh: options?.forceRefresh });
      connectionStatus = account ? 'connected' : 'unconfigured';
    } catch (err) {
      connectionStatus = 'error';
      connectionError =
        err instanceof ProspeoClientError
          ? err.message
          : 'Unable to reach Prospeo account-information endpoint.';
    }
  } else if (!cfg.prospeoEnabled) {
    connectionStatus = 'unconfigured';
    connectionError = 'Prospeo integration is disabled (PROSPEO_ENABLED=false).';
  }

  const [usageStats, queueRowsRes] = await Promise.all([
    creditManager.getUsageStats(),
    db
      .from('contact_discovery_queue')
      .select('status')
      .in('status', ['pending', 'processing', 'quota_exhausted', 'failed']),
  ]);

  const queueRows = Array.isArray(queueRowsRes?.data)
    ? (queueRowsRes.data as Array<{ status?: string }>)
    : [];

  let pendingQueueCount = 0;
  let failedLookupCount = 0;
  let quotaExhaustedCount = 0;

  for (const row of queueRows) {
    if (row.status === 'pending' || row.status === 'processing') pendingQueueCount++;
    if (row.status === 'failed') failedLookupCount++;
    if (row.status === 'quota_exhausted') quotaExhaustedCount++;
  }

  return {
    enabled: cfg.prospeoEnabled,
    configured: prospeo.isConfigured(),
    freeOnly: cfg.prospeoFreeOnly,
    externalUserAccess: cfg.externalUserAccess,
    autoDiscoveryEnabled: cfg.autoDiscoveryEnabled,
    outreachEnabled: cfg.outreachEnabled,
    autoSendEmails: cfg.autoSendEmails,
    connectionStatus,
    connectionError,
    account,
    limits: {
      monthlyCreditLimit: cfg.monthlyCreditLimit,
      dailySearchLimit: cfg.dailySearchLimit,
      dailyEnrichLimit: cfg.dailyEnrichLimit,
      requestsPerMinute: cfg.requestsPerMinute,
      requestsPerSecond: cfg.requestsPerSecond,
      maxContactsPerJob: cfg.maxContactsPerJob,
    },
    usage: {
      monthlyCreditsReservedOrUsed: usageStats.monthlyCreditsReservedOrUsed,
      dailySearchCount: usageStats.dailySearchCount,
      dailyEnrichCount: usageStats.dailyEnrichCount,
      pendingQueueCount,
      failedLookupCount,
      quotaExhaustedCount,
    },
  };
}
