import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import type {
  DiscoverySource,
  LicensePolicy,
  OutreachAccessContext,
  WorkspaceAccessTier,
} from './types';

export class OutreachAuthorizationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 403, code = 'FORBIDDEN') {
    super(message);
    this.name = 'OutreachAuthorizationError';
    this.status = status;
    this.code = code;
  }
}

export interface WorkspaceAccessDb {
  from: (table: string) => {
    select: (cols?: string) => {
      eq: (col: string, val: unknown) => {
        maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      };
    };
  };
}

interface WorkspaceAccessRow {
  user_id?: string;
  access_tier?: string;
  prospeo_licensed?: boolean;
}

async function getDb(injectedDb?: WorkspaceAccessDb): Promise<WorkspaceAccessDb> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as WorkspaceAccessDb;
}

export function deriveLicensePolicy(source: DiscoverySource): LicensePolicy {
  if (source === 'prospeo') return 'prospeo_restricted';
  if (source === 'manual') return 'user_entered';
  return 'public_posting';
}

export function resolveOutreachAccessFromInputs(input: {
  userId: string;
  email?: string | null;
  dbRow?: WorkspaceAccessRow | null;
  config?: RecruiterOutreachConfig;
}): OutreachAccessContext {
  const cfg = input.config ?? getRecruiterOutreachConfig();
  const normalizedEmail = (input.email || '').trim().toLowerCase();
  const emailDomain = normalizedEmail.includes('@')
    ? normalizedEmail.split('@').pop() || ''
    : '';

  const dbTier = input.dbRow?.access_tier;
  const isEnvAdmin =
    cfg.adminUserIds.has(input.userId) ||
    (normalizedEmail !== '' && cfg.adminEmails.has(normalizedEmail));
  const isAdmin = isEnvAdmin || dbTier === 'admin';

  const isEnvInternal =
    isAdmin ||
    cfg.internalUserIds.has(input.userId) ||
    (emailDomain !== '' && cfg.internalUserDomains.has(emailDomain));

  const isDbLicensed =
    (dbTier === 'admin' || dbTier === 'internal' || dbTier === 'contractor') &&
    Boolean(input.dbRow?.prospeo_licensed);

  let tier: WorkspaceAccessTier = 'external';
  if (isAdmin) {
    tier = 'admin';
  } else if (dbTier === 'internal' || dbTier === 'contractor') {
    tier = dbTier;
  } else if (isEnvInternal) {
    tier = 'internal';
  }

  // Prospeo terms prohibit redistributing provider-derived contacts to external third parties
  // unless an explicit license / approved feature flag has been enabled.
  const canAccessProspeo = isAdmin || isEnvInternal || isDbLicensed || cfg.externalUserAccess;

  return {
    userId: input.userId,
    email: normalizedEmail,
    tier,
    isAdmin,
    canAccessProspeo,
    externalAccessFlagEnabled: cfg.externalUserAccess,
  };
}

export async function resolveOutreachAccessContext(
  user: { id: string; email?: string | null },
  options?: { db?: WorkspaceAccessDb; config?: RecruiterOutreachConfig },
): Promise<OutreachAccessContext> {
  let dbRow: WorkspaceAccessRow | null = null;
  let resolvedEmail = user.email ?? null;
  try {
    const db = await getDb(options?.db);
    const { data } = await db
      .from('workspace_access')
      .select('user_id, access_tier, prospeo_licensed')
      .eq('user_id', user.id)
      .maybeSingle();
    dbRow = (data as WorkspaceAccessRow | null) ?? null;

    if (!resolvedEmail) {
      const { data: profileRow } = await db
        .from('profiles')
        .select('email')
        .eq('id', user.id)
        .maybeSingle();
      if (profileRow && typeof profileRow.email === 'string' && profileRow.email.trim()) {
        resolvedEmail = profileRow.email.trim();
      }
    }
  } catch {
    dbRow = null;
  }

  return resolveOutreachAccessFromInputs({
    userId: user.id,
    email: resolvedEmail,
    dbRow,
    config: options?.config,
  });
}

export function assertAdminAccess(ctx: OutreachAccessContext): void {
  if (!ctx.isAdmin) {
    throw new OutreachAuthorizationError(
      'Administrator access is required to view or manage Prospeo provider settings.',
      403,
      'ADMIN_REQUIRED',
    );
  }
}

export function canAccessContactByPolicy(
  ctx: OutreachAccessContext,
  contact: {
    licensePolicy?: LicensePolicy | null;
    discoverySource?: DiscoverySource | null;
  },
): boolean {
  const isProspeo =
    contact.licensePolicy === 'prospeo_restricted' || contact.discoverySource === 'prospeo';
  if (!isProspeo) {
    return true;
  }
  return ctx.canAccessProspeo;
}

export function assertCanAccessContact(
  ctx: OutreachAccessContext,
  contact: {
    licensePolicy?: LicensePolicy | null;
    discoverySource?: DiscoverySource | null;
  },
): void {
  if (!canAccessContactByPolicy(ctx, contact)) {
    throw new OutreachAuthorizationError(
      'Prospeo-derived contacts are restricted to authorized internal workspace personnel.',
      403,
      'PROSPEO_LICENSE_RESTRICTED',
    );
  }
}

export function filterAuthorizedRecords<
  T extends { licensePolicy?: LicensePolicy | null; discoverySource?: DiscoverySource | null },
>(ctx: OutreachAccessContext, records: T[]): T[] {
  return records.filter((item) => canAccessContactByPolicy(ctx, item));
}
