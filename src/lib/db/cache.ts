/**
 * Two-tier request cache. This is the Redis equivalent for a Supabase stack:
 *
 *   L1  in-process Map, ~5s TTL   -> absorbs bursts inside one warm instance
 *   L2  app_private.request_cache -> shared across instances, survives cold start
 *
 * Design rules:
 * - Fail open. A cache outage must never fail a request; the loader is the truth.
 * - Single-flight. Concurrent misses for one key share a single loader call.
 * - Bypassed entirely when a caller injects a `db` (unit tests, PGlite replays),
 *   so tests stay deterministic and never depend on cache state.
 * - Never cache null/undefined: a missing row is a miss, not a value.
 * - The DB client is resolved lazily so VM-based unit loaders that only provide
 *   a fixed dependency map can still load this module.
 */

type CacheEntry = { value: unknown; expiresAt: number };

const L1_TTL_MS = 5_000;
const L1_MAX_ENTRIES = 2_000;

const l1 = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

let l2Available = true;
let l2CheckedAt = 0;
const L2_RETRY_MS = 30_000;

function l1Get(key: string): unknown {
  const hit = l1.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    l1.delete(key);
    return undefined;
  }
  return hit.value;
}

function l1Set(key: string, value: unknown, ttlSeconds: number) {
  if (l1.size >= L1_MAX_ENTRIES) {
    const oldest = l1.keys().next().value;
    if (oldest !== undefined) l1.delete(oldest);
  }
  l1.set(key, {
    value,
    expiresAt: Date.now() + Math.min(L1_TTL_MS, Math.max(1, ttlSeconds) * 1000),
  });
}

export function invalidateLocalCache(keyOrPrefix: string, { prefix = false } = {}) {
  if (!prefix) {
    l1.delete(keyOrPrefix);
    return;
  }
  for (const key of l1.keys()) {
    if (key.startsWith(keyOrPrefix)) l1.delete(key);
  }
}

/** Resolve the service-role client without a static import (VM-loader safe). */
function resolveDb(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const admin = require('./admin') as { database?: () => any } | undefined;
    return typeof admin?.database === 'function' ? admin.database() : null;
  } catch {
    return null;
  }
}

async function l2Get(db: any, key: string): Promise<unknown> {
  if (!l2Available) {
    if (Date.now() - l2CheckedAt < L2_RETRY_MS) return undefined;
    l2Available = true;
  }
  try {
    const { data, error } = await db.rpc('cache_get', { p_key: key });
    if (error) throw error;
    l2CheckedAt = Date.now();
    return data ?? undefined;
  } catch {
    // Migration not applied yet, or the cache is unreachable. Degrade to L1 only.
    l2Available = false;
    l2CheckedAt = Date.now();
    return undefined;
  }
}

async function l2Set(db: any, key: string, value: unknown, ttlSeconds: number) {
  if (!l2Available) return;
  try {
    const { error } = await db.rpc('cache_set', {
      p_key: key,
      p_value: value,
      p_ttl_seconds: Math.max(1, Math.round(ttlSeconds)),
    });
    if (error) throw error;
  } catch {
    l2Available = false;
    l2CheckedAt = Date.now();
  }
}

/**
 * Populate L2 asynchronously (write-behind) so cold cache misses do not add
 * an extra ~400ms DB write round-trip onto the user-facing response path.
 * Uses Next.js `after()` inside request scopes so serverless lambdas flush it.
 */
function scheduleL2Set(db: any, key: string, value: unknown, ttlSeconds: number) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nextServer = require('next/server') as { after?: (fn: () => void | Promise<void>) => void } | undefined;
    if (typeof nextServer?.after === 'function') {
      nextServer.after(() => l2Set(db, key, value, ttlSeconds));
      return;
    }
  } catch {
    // Outside Next.js request scope (unit tests, scripts); fire-and-forget below.
  }
  void l2Set(db, key, value, ttlSeconds);
}

export type CacheOptions = {
  /** Seconds the value stays fresh in L2. L1 is always capped at 5s. */
  ttlSeconds: number;
  /** Injected db (tests). When present the cache is bypassed entirely. */
  db?: unknown;
  /** Skip the cache for this call but still populate it. */
  refresh?: boolean;
};

/**
 * Read-through cache. `load` is the source of truth and runs on a miss.
 */
export async function cached<T>(
  key: string,
  load: () => Promise<T>,
  options: CacheOptions
): Promise<T> {
  // Test/injected clients bypass the cache so fixtures stay authoritative.
  if (options.db) return load();

  if (!options.refresh) {
    const hit = l1Get(key);
    if (hit !== undefined) return hit as T;
  }

  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const run = (async () => {
    const db = resolveDb();

    if (db && !options.refresh) {
      const shared = await l2Get(db, key);
      if (shared !== undefined) {
        l1Set(key, shared, options.ttlSeconds);
        return shared as T;
      }
    }

    const value = await load();
    if (value !== null && value !== undefined) {
      l1Set(key, value, options.ttlSeconds);
      if (db) scheduleL2Set(db, key, value, options.ttlSeconds);
    }
    return value;
  })();

  inflight.set(key, run);
  try {
    return await run;
  } finally {
    inflight.delete(key);
  }
}

/** Invalidate one key in both tiers. */
export async function invalidateCacheKey(key: string, db?: any) {
  invalidateLocalCache(key);
  const client = db ?? resolveDb();
  if (!client) return;
  try {
    await client.rpc('cache_delete', { p_key: key });
  } catch {
    // Best effort.
  }
}

/** Invalidate every key under a prefix in both tiers. */
export async function invalidateCachePrefix(prefix: string, db?: any) {
  invalidateLocalCache(prefix, { prefix: true });
  const client = db ?? resolveDb();
  if (!client) return;
  try {
    await client.rpc('cache_delete_prefix', { p_prefix: prefix });
  } catch {
    // Best effort.
  }
}

/** Direct read from L1 -> L2 without a loader (returns undefined on miss). */
export async function cacheGet<T>(key: string, db?: any): Promise<T | undefined> {
  const hit = l1Get(key);
  if (hit !== undefined) return hit as T;
  const client = db ?? resolveDb();
  if (!client) return undefined;
  const shared = await l2Get(client, key);
  if (shared !== undefined) {
    l1Set(key, shared, 5);
    return shared as T;
  }
  return undefined;
}

/** Direct write to L1 and write-behind to L2. */
export function cacheSet(key: string, value: unknown, ttlSeconds: number, db?: any) {
  if (value === null || value === undefined) return;
  l1Set(key, value, ttlSeconds);
  const client = db ?? resolveDb();
  if (client) scheduleL2Set(client, key, value, ttlSeconds);
}

/**
 * Invalidate everything cached for a user after a profile/candidate write.
 * Call this from write paths; it is cheap and keeps reads honest.
 */
export async function invalidateUserCache(userId: string, db?: any) {
  const keys = userCacheKeys(userId);
  for (const key of keys) invalidateLocalCache(key);
  await Promise.all([
    ...keys.map((key) => invalidateCacheKey(key, db)),
    invalidateCachePrefix(`coverletter:readiness:${userId}:`, db),
    invalidateCachePrefix(`coverletter:gen:${userId}:`, db),
  ]);
}

/** Test hook: drop all L1 state. */
export function resetRequestCache() {
  l1.clear();
  inflight.clear();
  l2Available = true;
  l2CheckedAt = 0;
}

export const CACHE_KEYS = {
  extensionCredential: (tokenHash: string) => `extcred:${tokenHash}`,
  profile: (userId: string) => `profile:${userId}`,
  candidate: (userId: string, candidateId: string) => `candidate:${userId}:${candidateId}`,
  candidateList: (userId: string) => `candidates:${userId}`,
  screening: (userId: string) => `screening:${userId}`,
  answerBank: (userId: string) => `answerbank:${userId}`,
  experience: (userId: string) => `experience:${userId}`,
  demographics: (userId: string) => `demographics:${userId}`,
  userProfile: (userId: string) => `userprofile:${userId}`,
  coverLetterTruth: (userId: string) => `coverletter:truth:${userId}`,
  coverLetterResumeMeta: (userId: string) => `coverletter:resume-meta:${userId}`,
  coverLetterReadiness: (userId: string, jobSlug: string) =>
    `coverletter:readiness:${userId}:${jobSlug}`,
  coverLetterGenerated: (userId: string, digest: string) => `coverletter:gen:${userId}:${digest}`,
  recruiterContacts: (jobSlug: string) => `coverletter:contacts:${jobSlug}`,
  companyWebsiteContacts: (companyKey: string) => `coverletter:company-contacts:${companyKey}`,
  userRecruiterContacts: (userId: string, jobSlug: string, jdHash: string) =>
    `coverletter:ucontacts:${userId}:${jobSlug}:${jdHash}`,
  aiProviderMode: (userId: string) => `ai:mode:${userId}`,
  gmailAccessToken: (connectionId: string) => `gmail:token:${connectionId}`,
  coverLetterSaveIdem: (userId: string, jobSlug: string, requestId: string) =>
    `coverletter:save:${userId}:${jobSlug}:${requestId}`,
  coverLetterSendIdem: (userId: string, jobSlug: string, requestId: string) =>
    `coverletter:send:${userId}:${jobSlug}:${requestId}`,
} as const;

/** Every per-user bundle key, for one-shot invalidation after a profile write. */
export function userCacheKeys(userId: string) {
  return [
    CACHE_KEYS.profile(userId),
    CACHE_KEYS.candidateList(userId),
    CACHE_KEYS.screening(userId),
    CACHE_KEYS.answerBank(userId),
    CACHE_KEYS.experience(userId),
    CACHE_KEYS.demographics(userId),
    CACHE_KEYS.userProfile(userId),
    CACHE_KEYS.coverLetterTruth(userId),
    CACHE_KEYS.coverLetterResumeMeta(userId),
    CACHE_KEYS.aiProviderMode(userId),
  ];
}