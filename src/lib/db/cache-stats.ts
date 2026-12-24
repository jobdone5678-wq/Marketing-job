import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request cache counters, carried through async calls with AsyncLocalStorage.
 * Kept dependency-free (only `node:async_hooks`) so `src/lib/db/cache.ts` can be
 * imported directly by tsx-based unit tests.
 */
export type CacheStats = {
  /** L1 hits served while still fresh. */
  l1Hits: number;
  /** L1 hits served stale (stale-while-revalidate window). */
  l1Stale: number;
  /** Values found in the shared L2 tier. */
  l2Hits: number;
  /** L2 lookups that returned nothing. */
  l2Misses: number;
  /** Loader invocations (true misses). */
  misses: number;
};

const requestStats = new AsyncLocalStorage<CacheStats>();

function zeroedStats(): CacheStats {
  return { l1Hits: 0, l1Stale: 0, l2Hits: 0, l2Misses: 0, misses: 0 };
}

/** Run `work` with a fresh zeroed stats store. Safe to nest inside another store. */
export function runWithCacheStats<T>(work: () => Promise<T>): Promise<T> {
  return requestStats.run(zeroedStats(), work);
}

/** Counters for the current request scope, or undefined outside a request. */
export function cacheStats(): CacheStats | undefined {
  return requestStats.getStore();
}

/** Increment one counter. No-op outside a request scope; never throws. */
export function recordCacheStat(name: keyof CacheStats): void {
  try {
    const stats = requestStats.getStore();
    if (stats) stats[name] += 1;
  } catch {
    // Stats must never break a cache read.
  }
}
