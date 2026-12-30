export interface RecruiterOutreachConfig {
  prospeoApiKey: string | null;
  prospeoEnabled: boolean;
  prospeoBaseUrl: string;
  prospeoFreeOnly: boolean;
  monthlyCreditLimit: number;
  dailySearchLimit: number;
  dailyEnrichLimit: number;
  requestsPerMinute: number;
  requestsPerSecond: number;
  onlyVerifiedEmail: boolean;
  enrichMobile: boolean;
  maxContactsPerJob: number;
  externalUserAccess: boolean;
  autoDiscoveryEnabled: boolean;
  paidFallbackEnabled: boolean;
  freehireLookupEnabled: boolean;
  outreachEnabled: boolean;
  autoSendEmails: boolean;
  prospeoTimeoutMs: number;
  retentionDays: number;
  accountCacheTtlSeconds: number;
  adminEmails: Set<string>;
  adminUserIds: Set<string>;
  internalUserDomains: Set<string>;
  internalUserIds: Set<string>;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min = 0,
  max = 100_000,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseCsvSet(raw: string | undefined, lowercase = true): Set<string> {
  if (!raw || !raw.trim()) return new Set();
  return new Set(
    raw
      .split(',')
      .map((item) => (lowercase ? item.trim().toLowerCase() : item.trim()))
      .filter(Boolean),
  );
}

export function normalizeProspeoBaseUrl(raw: string | undefined): string {
  const candidate = (raw || 'https://api.prospeo.io').trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return 'https://api.prospeo.io';
    }
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return 'https://api.prospeo.io';
  }
}

export function getRecruiterOutreachConfig(
  env: NodeJS.ProcessEnv = process.env,
): RecruiterOutreachConfig {
  const apiKey = env.PROSPEO_API_KEY?.trim() || null;

  return {
    prospeoApiKey: apiKey,
    prospeoEnabled: parseBool(env.PROSPEO_ENABLED, true),
    prospeoBaseUrl: normalizeProspeoBaseUrl(env.PROSPEO_BASE_URL),
    prospeoFreeOnly: parseBool(env.PROSPEO_FREE_ONLY, true),
    monthlyCreditLimit: parsePositiveInt(env.PROSPEO_MONTHLY_CREDIT_LIMIT, 100, 0, 100_000),
    dailySearchLimit: parsePositiveInt(env.PROSPEO_DAILY_SEARCH_LIMIT, 50, 0, 50_000),
    dailyEnrichLimit: parsePositiveInt(env.PROSPEO_DAILY_ENRICH_LIMIT, 50, 0, 50_000),
    requestsPerMinute: parsePositiveInt(env.PROSPEO_REQUESTS_PER_MINUTE, 20, 1, 600),
    requestsPerSecond: parsePositiveInt(env.PROSPEO_REQUESTS_PER_SECOND, 1, 1, 50),
    onlyVerifiedEmail: parseBool(env.PROSPEO_ONLY_VERIFIED_EMAIL, true),
    // Never enable mobile enrichment by default (mobile enrichment consumes 10 credits)
    enrichMobile: parseBool(env.PROSPEO_ENRICH_MOBILE, false),
    maxContactsPerJob: parsePositiveInt(env.PROSPEO_MAX_CONTACTS_PER_JOB, 2, 1, 10),
    externalUserAccess: parseBool(env.PROSPEO_EXTERNAL_USER_ACCESS, false),
    autoDiscoveryEnabled: parseBool(env.CONTACT_DISCOVERY_AUTO_ENABLED, true),
    paidFallbackEnabled: parseBool(env.CONTACT_DISCOVERY_PAID_FALLBACK, false),
    freehireLookupEnabled: parseBool(env.FREEHIRE_RECRUITER_LOOKUP_ENABLED, false),
    outreachEnabled: parseBool(env.RECRUITER_OUTREACH_ENABLED, true),
    // Safety rule: never auto-send emails in bulk or without explicit user confirmation
    autoSendEmails: parseBool(env.AUTO_SEND_EMAILS, false) && false,
    prospeoTimeoutMs: parsePositiveInt(env.PROSPEO_TIMEOUT_MS, 10_000, 1_000, 60_000),
    retentionDays: parsePositiveInt(env.PROSPEO_RETENTION_DAYS, 30, 1, 90),
    accountCacheTtlSeconds: parsePositiveInt(env.PROSPEO_ACCOUNT_CACHE_TTL_SECONDS, 300, 30, 3600),
    adminEmails: parseCsvSet(env.PROSPEO_ADMIN_EMAILS, true),
    adminUserIds: parseCsvSet(env.PROSPEO_ADMIN_USER_IDS, false),
    internalUserDomains: parseCsvSet(env.PROSPEO_INTERNAL_USER_DOMAINS, true),
    internalUserIds: parseCsvSet(env.PROSPEO_INTERNAL_USER_IDS, false),
  };
}
