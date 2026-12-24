import type { CacheStats } from './cache-stats';

// Optional so VM-based unit loaders with a fixed dependency map (which do not
// provide `node:async_hooks`) can still load this module. When the stats module
// is unavailable, cache hits/misses simply are not counted for that request.
function statsModule(): { recordCacheStat: (name: keyof CacheStats) => void } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./cache-stats') as
      | { recordCacheStat?: (name: keyof CacheStats) => void }
      | undefined;
    return mod && typeof mod.recordCacheStat === 'function'
      ? (mod as { recordCacheStat: (name: keyof CacheStats) => void })
      : null;
  } catch {
    return null;
  }
}

function recordCacheStat(name: keyof CacheStats): void {
  const mod = statsModule();
  if (mod) mod.recordCacheStat(name);
}

/**
 * Two-tier request cache. This is the Redis equivalent for a Supabase stack:
 *
 *   L1  in-process Map, LRU, 5s fresh + up to 30s stale (SWR)
 *   L2  app_private.request_cache -> shared across instances, survives cold start
 *
 * Design rules:
 * - Fail open. A cache outage must never fail a request; the loader is the truth.
 * - Single-flight. Concurrent misses for one key share a single loader call.
 * - True LRU in L1: a hit re-inserts the key as the newest entry, and the oldest
 *   insertion order key is evicted once L1_MAX_ENTRIES is reached.
 * - Stale-while-revalidate in L1: each entry carries `freshUntil` and `staleUntil`.
 *   A fresh hit returns immediately; a stale hit returns the stale value and
 *   triggers exactly one background refresh (single-flight), scheduled through
 *   Next's `after()` when a request scope exists, otherwise fire-and-forget.
 * - Probabilistic early refresh (xFetch style) on fresh entries in their last
 *   10% of freshness keeps popular keys from expiring in lockstep.
 * - Per-request hit/miss counters are recorded through `recordCacheStat` so
 *   routes can report them in Server-Timing.
 * - Bypassed entirely when a caller injects a `db` (unit tests, PGlite replays),
 *   so tests stay deterministic and never depend on cache state.
 * - Never cache null/undefined: a missing row is a miss, not a value.
 * - The DB client is resolved lazily so VM-based unit loaders that only provide
 *   a fixed dependency map can still load this module.
 */

type CacheEntry = {
  value: unknown;
  freshUntil: number;
  staleUntil: number;
  /** Fresh window length at write time, used by the early-refresh heuristic. */
  freshFor: number;
};

const L1_FRESH_MS = 5_000;
const L1_STALE_MS = 30_000;
const L1_MAX_ENTRIES = 2_000;

let freshWindowMs = L1_FRESH_MS;
let staleWindowMs = L1_STALE_MS;

const l1 = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

let l2Available = true;
let l2CheckedAt = 0;
const L2_RETRY_MS = 30_000;

/**
 * Read an L1 entry, dropping it once fully stale. Every hit re-inserts the key
 * so the Map stays ordered from least to most recently used.
 */
function l1Read(key: string): CacheEntry | undefined {
  const hit = l1.get(key);
  if (!hit) return undefined;
  if (hit.staleUntil <= Date.now()) {
    l1.delete(key);
    return undefined;
  }
  l1.delete(key);
  l1.set(key, hit);
  return hit;
}

function l1Set(key: string, value: unknown, ttlSeconds: number) {
  if (l1.has(key)) {
    l1.delete(key);
  } else if (l1.size >= L1_MAX_ENTRIES) {
    const oldest = l1.keys().next().value;
    if (oldest !== undefined) l1.delete(oldest);
  }
  const now = Date.now();
  const ttlMs = Math.max(1, ttlSeconds) * 1000;
  const freshFor = Math.min(freshWindowMs, ttlMs);
  const freshUntil = now + freshFor;
  // Stale tail never outlives the key TTL nor the 30s cap from the original write.
  const staleTailMs = Math.max(0, staleWindowMs - freshWindowMs);
  const staleUntil = Math.max(
    freshUntil,
    Math.min(freshUntil + staleTailMs, now + staleWindowMs, now + ttlMs)
  );
  l1.set(key, { value, freshUntil, staleUntil, freshFor });
}

/** Test hook: shrink the L1 fresh/stale windows. `null` restores the defaults. */
export function setL1TimingsForTests(timings: { freshMs?: number; staleMs?: number } | null) {
  const freshMs = timings?.freshMs;
  const staleMs = timings?.staleMs;
  freshWindowMs = typeof freshMs === 'number' && freshMs > 0 ? freshMs : L1_FRESH_MS;
  staleWindowMs = typeof staleMs === 'number' && staleMs > 0 ? staleMs : L1_STALE_MS;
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

/**
 * Run a task without blocking the response: Next.js `after()` inside a request
 * scope so serverless lambdas flush it, fire-and-forget otherwise.
 */
function scheduleBackground(task: () => Promise<unknown>) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nextServer = require('next/server') as { after?: (fn: () => void | Promise<void>) => void } | undefined;
    if (typeof nextServer?.after === 'function') {
      nextServer.after(() => task().then(() => undefined));
      return;
    }
  } catch {
    // Outside Next.js request scope (unit tests, scripts); fire-and-forget below.
  }
  void task().catch(() => {});
}

/**
 * Revalidate one key in the background through the shared single-flight map.
 * Failures are swallowed (fail open) and the stale entry stays in place.
 */
function startBackgroundRefresh(
  key: string,
  load: () => Promise<unknown>,
  ttlSeconds: number
): Promise<unknown> {
  const existing = inflight.get(key);
  if (existing) return existing;

  const run = (async () => {
    try {
      const value = await load();
      if (value !== null && value !== undefined) {
        l1Set(key, value, ttlSeconds);
        const db = resolveDb();
        if (db) scheduleL2Set(db, key, value, ttlSeconds);
      }
      return value;
    } catch {
      // Fail open: keep serving whatever is already cached.
      return undefined;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, run);
  return run;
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
 * L1 hits serve fresh values immediately, stale values immediately plus one
 * background refresh, and misses fall through to L2 before the loader.
 */
export async function cached<T>(
  key: string,
  load: () => Promise<T>,
  options: CacheOptions
): Promise<T> {
  // Test/injected clients bypass the cache so fixtures stay authoritative.
  if (options.db) return load();

  if (!options.refresh) {
    const hit = l1Read(key);
    if (hit) {
      const now = Date.now();
      if (hit.freshUntil > now) {
        recordCacheStat('l1Hits');
        // xFetch-style probabilistic early refresh: one cheap compare gates the
        // random roll, so only entries in the last 10% of their fresh window pay
        // for it and only ~10% of those callers trigger a background refresh.
        if (hit.freshUntil - now <= hit.freshFor * 0.1 && Math.random() < 0.1) {
          scheduleBackground(() => startBackgroundRefresh(key, load, options.ttlSeconds));
        }
        return hit.value as T;
      }
      recordCacheStat('l1Stale');
      scheduleBackground(() => startBackgroundRefresh(key, load, options.ttlSeconds));
      return hit.value as T;
    }
  }

  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const run = (async () => {
    const db = resolveDb();

    if (db && !options.refresh) {
      const shared = await l2Get(db, key);
      if (shared !== undefined) {
        recordCacheStat('l2Hits');
        l1Set(key, shared, options.ttlSeconds);
        return shared as T;
      }
      recordCacheStat('l2Misses');
    }

    recordCacheStat('misses');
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
    if (inflight.get(key) === run) inflight.delete(key);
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

/** Invalidate a batch of keys in both tiers with one RPC when available. */
export async function invalidateCacheKeys(keys: string[], db?: any) {
  if (keys.length === 0) return;
  for (const key of keys) invalidateLocalCache(key);
  const client = db ?? resolveDb();
  if (!client) return;
  try {
    const { error } = await client.rpc('cache_delete_many', { p_keys: keys });
    if (!error) return;
  } catch {
    // RPC missing or unreachable; fall back to per-key deletes below.
  }
  await Promise.all(
    keys.map(async (key) => {
      try {
        await client.rpc('cache_delete', { p_key: key });
      } catch {
        // Best effort.
      }
    })
  );
}

const L1_POPULATE_TTL_SECONDS = 5;

/** Direct read from L1 -> L2 without a loader (returns undefined on miss). */
export async function cacheGet<T>(key: string, db?: any): Promise<T | undefined> {
  const hit = l1Read(key);
  if (hit) {
    recordCacheStat(hit.freshUntil > Date.now() ? 'l1Hits' : 'l1Stale');
    return hit.value as T;
  }
  const client = db ?? resolveDb();
  if (!client) return undefined;
  const shared = await l2Get(client, key);
  if (shared !== undefined) {
    recordCacheStat('l2Hits');
    l1Set(key, shared, L1_POPULATE_TTL_SECONDS);
    return shared as T;
  }
  recordCacheStat('l2Misses');
  return undefined;
}

/** Parse `cache_get_many` rows, tolerating an array, a single object or null. */
function parseCacheRows(data: unknown): Map<string, unknown> {
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  const found = new Map<string, unknown>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const key = typeof record.cache_key === 'string' ? record.cache_key : undefined;
    const value = record.value;
    if (key !== undefined && value !== null && value !== undefined) found.set(key, value);
  }
  return found;
}

/**
 * Batch read of independent keys: L1 first, then one `cache_get_many` RPC for
 * the misses, falling back to per-key L2 reads when the RPC is unavailable.
 * Never throws; unresolved keys come back as undefined.
 */
export async function cacheGetMany(keys: string[], db?: any): Promise<Array<unknown | undefined>> {
  if (keys.length === 0) return [];
  const results: Array<unknown | undefined> = keys.map((key) => {
    const hit = l1Read(key);
    if (!hit) return undefined;
    recordCacheStat(hit.freshUntil > Date.now() ? 'l1Hits' : 'l1Stale');
    return hit.value;
  });

  const missing = keys.filter((_, index) => results[index] === undefined);
  if (missing.length === 0) return results;
  const client = db ?? resolveDb();
  if (!client) return results;

  let found: Map<string, unknown> | undefined = undefined;
  try {
    const { data, error } = await client.rpc('cache_get_many', { p_keys: missing });
    if (!error) found = parseCacheRows(data);
  } catch {
    found = undefined;
  }

  for (let index = 0; index < keys.length; index++) {
    if (results[index] !== undefined) continue;
    const key = keys[index];
    const value = found ? found.get(key) : await l2Get(client, key);
    if (value === undefined) {
      recordCacheStat('l2Misses');
      continue;
    }
    recordCacheStat('l2Hits');
    l1Set(key, value, L1_POPULATE_TTL_SECONDS);
    results[index] = value;
  }
  return results;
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
  await Promise.all([
    invalidateCacheKeys(keys, db),
    invalidateCachePrefix(`coverletter:readiness:${userId}:`, db),
    invalidateCachePrefix(`coverletter:gen:${userId}:`, db),
  ]);
}

/** Test hook: drop all L1 state and restore default L1 fresh/stale windows. */
export function resetRequestCache() {
  l1.clear();
  inflight.clear();
  l2Available = true;
  l2CheckedAt = 0;
  setL1TimingsForTests(null);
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
  autofillProfile: (userId: string) => `autofill:${userId}`,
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
    CACHE_KEYS.autofillProfile(userId),
  ];
}