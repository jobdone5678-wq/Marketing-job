import { randomUUID } from 'node:crypto';
import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import { ProspeoClient, ProspeoClientError } from './providers/prospeo';
import type { OutreachDbQuery } from './contact-repository';
import type { ProspeoAccountInfo } from './types';

export type CreditOperation = 'search' | 'enrich';

export interface CreditReservation {
  allowed: boolean;
  reservationId: string | null;
  reason:
    | 'reserved'
    | 'idempotent_replay'
    | 'daily_limit_reached'
    | 'quota_exhausted'
    | 'disabled'
    | 'unconfigured'
    | 'invalid_parameters';
  monthlyUsed: number;
  dailyCount: number;
  effectiveRemaining: number;
  accountInfo: ProspeoAccountInfo | null;
}

export interface CreditLedgerDb {
  rpc?: (
    fn: string,
    params?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>;
  from?: (table: string) => OutreachDbQuery;
}

export interface CreditManagerOptions {
  db?: CreditLedgerDb;
  prospeoClient?: ProspeoClient;
  config?: RecruiterOutreachConfig;
  nowMs?: () => number;
}

interface MemoryReservationRow {
  id: string;
  operation: CreditOperation;
  creditsReserved: number;
  creditsCharged: number;
  status: 'reserved' | 'committed' | 'released' | 'failed';
  idempotencyKey: string | null;
  createdAtMs: number;
}

export class CreditManager {
  private readonly injectedDb?: CreditLedgerDb;
  private readonly prospeo: ProspeoClient;
  private readonly config: RecruiterOutreachConfig;
  private readonly nowMs: () => number;

  // Fallback atomic in-process state for injected test doubles without Postgres RPCs
  private memoryAccountCache: { info: ProspeoAccountInfo; fetchedAtMs: number } | null = null;
  private memoryReservations = new Map<string, MemoryReservationRow>();
  private memoryIdemIndex = new Map<string, string>();
  private memoryLock: Promise<void> = Promise.resolve();

  constructor(options: CreditManagerOptions = {}) {
    this.injectedDb = options.db;
    this.config = options.config ?? getRecruiterOutreachConfig();
    this.prospeo = options.prospeoClient ?? new ProspeoClient({ enabled: this.config.prospeoEnabled });
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private async getDb(): Promise<CreditLedgerDb> {
    if (this.injectedDb) return this.injectedDb;
    const admin = await import('@/lib/db/admin');
    return admin.database() as unknown as CreditLedgerDb;
  }

  private async withMemoryLock<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.memoryLock;
    this.memoryLock = next;
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  }

  /**
   * Fetches Prospeo account information with DB/memory caching.
   * Uses the free GET /account-information endpoint (0 credits).
   */
  async getAccountInfo(options?: { forceRefresh?: boolean }): Promise<ProspeoAccountInfo | null> {
    if (!this.prospeo.isConfigured()) {
      return null;
    }

    const now = this.nowMs();
    const ttlMs = this.config.accountCacheTtlSeconds * 1000;

    if (!options?.forceRefresh) {
      if (this.memoryAccountCache && now - this.memoryAccountCache.fetchedAtMs < ttlMs) {
        return this.memoryAccountCache.info;
      }

      if (!this.injectedDb) {
        try {
          const db = await this.getDb();
          if (typeof db.rpc === 'function') {
            const { data, error } = await db.rpc('get_prospeo_account_state');
            const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
            if (!error && row && typeof row === 'object') {
              const checkedMs = Date.parse(String(row.checked_at || ''));
              if (Number.isFinite(checkedMs) && now - checkedMs < ttlMs) {
                const cachedInfo: ProspeoAccountInfo = {
                  currentPlan: String(row.current_plan || 'UNKNOWN'),
                  currentTeamMembers: Number(row.current_team_members) || 1,
                  remainingCredits: Number(row.remaining_credits) || 0,
                  usedCredits: Number(row.used_credits) || 0,
                  nextQuotaRenewalDays:
                    row.next_quota_renewal_days != null
                      ? Number(row.next_quota_renewal_days)
                      : null,
                  nextQuotaRenewalDate: row.next_quota_renewal_date
                    ? String(row.next_quota_renewal_date)
                    : null,
                  checkedAt: new Date(checkedMs).toISOString(),
                };
                this.memoryAccountCache = { info: cachedInfo, fetchedAtMs: checkedMs };
                return cachedInfo;
              }
            }
          }
        } catch {
          // Fall through to live Prospeo fetch
        }
      }
    }

    const liveInfo = await this.prospeo.getAccountInformation();
    this.memoryAccountCache = { info: liveInfo, fetchedAtMs: now };

    if (!this.injectedDb) {
      try {
        const db = await this.getDb();
        if (typeof db.rpc === 'function') {
          await db.rpc('upsert_prospeo_account_state', {
            p_plan: liveInfo.currentPlan,
            p_team_members: liveInfo.currentTeamMembers,
            p_remaining_credits: liveInfo.remainingCredits,
            p_used_credits: liveInfo.usedCredits,
            p_renewal_days: liveInfo.nextQuotaRenewalDays,
            p_renewal_date: liveInfo.nextQuotaRenewalDate,
            p_checked_at: liveInfo.checkedAt,
          });
        }
      } catch {
        // Non-fatal persistence failure
      }
    }

    return liveInfo;
  }

  /**
   * Atomically reserve credits before issuing a search or enrich request.
   * Enforces the lower applicable limit between local caps and Prospeo's actual remaining credits.
   */
  async reserveCredit(params: {
    operation: CreditOperation;
    amount?: number;
    workspaceOwnerId: string;
    jobSlug: string;
    idempotencyKey: string;
    fingerprint?: string;
  }): Promise<CreditReservation> {
    const amount = params.amount ?? 1;
    if (!this.config.prospeoEnabled) {
      return {
        allowed: false,
        reservationId: null,
        reason: 'disabled',
        monthlyUsed: 0,
        dailyCount: 0,
        effectiveRemaining: 0,
        accountInfo: null,
      };
    }

    if (!this.prospeo.isConfigured()) {
      return {
        allowed: false,
        reservationId: null,
        reason: 'unconfigured',
        monthlyUsed: 0,
        dailyCount: 0,
        effectiveRemaining: 0,
        accountInfo: null,
      };
    }

    let accountInfo: ProspeoAccountInfo | null = null;
    try {
      accountInfo = await this.getAccountInfo();
    } catch (err) {
      if (err instanceof ProspeoClientError && err.code === 'INVALID_API_KEY') {
        throw err;
      }
      accountInfo = this.memoryAccountCache?.info ?? null;
    }

    const dailyLimit =
      params.operation === 'search' ? this.config.dailySearchLimit : this.config.dailyEnrichLimit;
    const providerRemaining = accountInfo ? accountInfo.remainingCredits : null;

    // Never allow paid fallback when PROSPEO_FREE_ONLY is true and paid fallback is disabled
    if (
      this.config.prospeoFreeOnly &&
      !this.config.paidFallbackEnabled &&
      providerRemaining !== null &&
      providerRemaining < amount
    ) {
      return {
        allowed: false,
        reservationId: null,
        reason: 'quota_exhausted',
        monthlyUsed: accountInfo?.usedCredits ?? 0,
        dailyCount: 0,
        effectiveRemaining: providerRemaining,
        accountInfo,
      };
    }

    const db = await this.getDb();
    if (typeof db.rpc === 'function') {
      const attemptReserve = async (idempotencyKey: string): Promise<CreditReservation> => {
        const { data, error } = await db.rpc!('reserve_prospeo_credits', {
          p_operation: params.operation,
          p_amount: amount,
          p_monthly_limit: this.config.monthlyCreditLimit,
          p_daily_limit: dailyLimit,
          p_provider_remaining: providerRemaining,
          p_workspace_owner_id: params.workspaceOwnerId,
          p_job_slug: params.jobSlug,
          p_idempotency_key: idempotencyKey,
          p_fingerprint: params.fingerprint ?? null,
          p_provider_checked_at: accountInfo?.checkedAt ?? null,
        });
        if (error) {
          throw new Error('Failed to reserve Prospeo credits atomically.');
        }
        const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
        if (!row) {
          throw new Error('Credit reservation returned no status row.');
        }
        const allowed = Boolean(row.allowed);
        const reason = String(
          row.reason || (allowed ? 'reserved' : 'quota_exhausted'),
        ) as CreditReservation['reason'];
        return {
          allowed,
          reservationId: row.reservation_id ? String(row.reservation_id) : null,
          reason,
          monthlyUsed: Number(row.monthly_used) || 0,
          dailyCount: Number(row.daily_count) || 0,
          effectiveRemaining: Number(row.effective_remaining) || 0,
          accountInfo,
        };
      };

      const first = await attemptReserve(params.idempotencyKey);
      // A released/failed prior attempt returns allowed=false + reason='idempotent_replay';
      // re-reserve once with a retry-scoped key so failed searches can be retried cleanly.
      if (!first.allowed && first.reason === 'idempotent_replay') {
        return attemptReserve(`${params.idempotencyKey}:retry:${Date.now()}`);
      }
      return first;
    }

    return this.reserveInMemory({
      operation: params.operation,
      amount,
      dailyLimit,
      providerRemaining,
      idempotencyKey: params.idempotencyKey,
      accountInfo,
    });
  }

  private async reserveInMemory(input: {
    operation: CreditOperation;
    amount: number;
    dailyLimit: number;
    providerRemaining: number | null;
    idempotencyKey: string;
    accountInfo: ProspeoAccountInfo | null;
  }): Promise<CreditReservation> {
    return this.withMemoryLock(async () => {
      const existingId = this.memoryIdemIndex.get(input.idempotencyKey);
      if (existingId) {
        const existing = this.memoryReservations.get(existingId);
        if (existing) {
          return {
            allowed: existing.status === 'reserved' || existing.status === 'committed',
            reservationId: existing.id,
            reason: 'idempotent_replay',
            monthlyUsed: 0,
            dailyCount: 0,
            effectiveRemaining: 0,
            accountInfo: input.accountInfo,
          };
        }
      }

      const now = this.nowMs();
      const nowDate = new Date(now);
      const monthStart = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1);
      const dayStart = Date.UTC(
        nowDate.getUTCFullYear(),
        nowDate.getUTCMonth(),
        nowDate.getUTCDate(),
      );

      let monthlyUsed = 0;
      let dailyCount = 0;
      let inFlightReserved = 0;
      for (const row of this.memoryReservations.values()) {
        if (row.status !== 'reserved' && row.status !== 'committed') continue;
        if (row.status === 'reserved') {
          inFlightReserved += row.creditsReserved;
        }
        if (row.createdAtMs >= monthStart) {
          monthlyUsed += row.status === 'reserved' ? row.creditsReserved : row.creditsCharged;
        }
        if (row.createdAtMs >= dayStart && row.operation === input.operation) {
          dailyCount += 1;
        }
      }

      const cachedRemaining = this.memoryAccountCache?.info.remainingCredits ?? input.providerRemaining;
      let effectiveRemaining = Math.max(this.config.monthlyCreditLimit - monthlyUsed, 0);
      if (cachedRemaining !== null) {
        effectiveRemaining = Math.min(
          effectiveRemaining,
          Math.max(cachedRemaining - inFlightReserved, 0),
        );
      }

      if (dailyCount >= input.dailyLimit) {
        return {
          allowed: false,
          reservationId: null,
          reason: 'daily_limit_reached',
          monthlyUsed,
          dailyCount,
          effectiveRemaining,
          accountInfo: input.accountInfo,
        };
      }

      if (effectiveRemaining < input.amount) {
        return {
          allowed: false,
          reservationId: null,
          reason: 'quota_exhausted',
          monthlyUsed,
          dailyCount,
          effectiveRemaining,
          accountInfo: input.accountInfo,
        };
      }

      const id = randomUUID();
      this.memoryReservations.set(id, {
        id,
        operation: input.operation,
        creditsReserved: input.amount,
        creditsCharged: 0,
        status: 'reserved',
        idempotencyKey: input.idempotencyKey,
        createdAtMs: now,
      });
      this.memoryIdemIndex.set(input.idempotencyKey, id);

      return {
        allowed: true,
        reservationId: id,
        reason: 'reserved',
        monthlyUsed: monthlyUsed + input.amount,
        dailyCount: dailyCount + 1,
        effectiveRemaining: effectiveRemaining - input.amount,
        accountInfo: input.accountInfo,
      };
    });
  }

  /**
   * Reconciles actual credit consumption after a Prospeo response.
   * Passing actualCredits = 0 & status = 'released' frees unused credits (e.g. free: true or NO_MATCH).
   */
  async reconcileCredit(params: {
    reservationId: string;
    actualCredits: number;
    status: 'committed' | 'released' | 'failed';
    errorCode?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (
      params.status === 'committed' &&
      params.actualCredits > 0 &&
      this.memoryAccountCache
    ) {
      this.memoryAccountCache = {
        ...this.memoryAccountCache,
        info: {
          ...this.memoryAccountCache.info,
          remainingCredits: Math.max(
            0,
            this.memoryAccountCache.info.remainingCredits - params.actualCredits,
          ),
          usedCredits: this.memoryAccountCache.info.usedCredits + params.actualCredits,
        },
      };
    }

    const db = await this.getDb();
    if (typeof db.rpc === 'function') {
      await db.rpc('reconcile_prospeo_credits', {
        p_reservation_id: params.reservationId,
        p_actual_amount: Math.max(0, params.actualCredits),
        p_status: params.status,
        p_error_code: params.errorCode ?? null,
        p_metadata: params.metadata ?? {},
      });
      return;
    }

    await this.withMemoryLock(async () => {
      const existing = this.memoryReservations.get(params.reservationId);
      if (existing) {
        existing.creditsCharged = Math.max(0, params.actualCredits);
        existing.status = params.status;
      }
    });
  }

  async getUsageStats(): Promise<{
    monthlyCreditsReservedOrUsed: number;
    dailySearchCount: number;
    dailyEnrichCount: number;
  }> {
    const db = await this.getDb();
    const now = new Date(this.nowMs());
    const monthStartIso = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    ).toISOString();
    const dayStartIso = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    ).toISOString();

    if (typeof db.from === 'function') {
      try {
        const { data } = await db
          .from('contact_provider_usage')
          .select('operation, credits_reserved, credits_charged, status, created_at')
          .eq('provider', 'prospeo')
          .gte('created_at', monthStartIso);

        const rows = Array.isArray(data) ? data : [];
        let monthly = 0;
        let dailySearch = 0;
        let dailyEnrich = 0;
        for (const r of rows) {
          if (r.status !== 'reserved' && r.status !== 'committed') continue;
          monthly +=
            r.status === 'reserved'
              ? Number(r.credits_reserved) || 0
              : Number(r.credits_charged) || 0;
          if (String(r.created_at || '') >= dayStartIso) {
            if (r.operation === 'search') dailySearch++;
            if (r.operation === 'enrich') dailyEnrich++;
          }
        }
        return {
          monthlyCreditsReservedOrUsed: monthly,
          dailySearchCount: dailySearch,
          dailyEnrichCount: dailyEnrich,
        };
      } catch {
        // Fallback below
      }
    }

    let monthly = 0;
    let dailySearch = 0;
    let dailyEnrich = 0;
    const monthStartMs = Date.parse(monthStartIso);
    const dayStartMs = Date.parse(dayStartIso);
    for (const r of this.memoryReservations.values()) {
      if (r.status !== 'reserved' && r.status !== 'committed') continue;
      if (r.createdAtMs >= monthStartMs) {
        monthly += r.status === 'reserved' ? r.creditsReserved : r.creditsCharged;
      }
      if (r.createdAtMs >= dayStartMs) {
        if (r.operation === 'search') dailySearch++;
        if (r.operation === 'enrich') dailyEnrich++;
      }
    }
    return {
      monthlyCreditsReservedOrUsed: monthly,
      dailySearchCount: dailySearch,
      dailyEnrichCount: dailyEnrich,
    };
  }
}
