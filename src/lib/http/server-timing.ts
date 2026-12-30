import type { CacheStats } from '@/lib/db/cache-stats';

type DatabaseTiming = { calls: number; ms: number };

export function buildServerTiming(
  startedAt: number,
  authenticatedAt: number,
  db?: DatabaseTiming,
  cache?: CacheStats
): string {
  const finished = performance.now();
  const parts = [
    `auth;dur=${(authenticatedAt - startedAt).toFixed(1)}`,
    `work;dur=${(finished - authenticatedAt).toFixed(1)}`,
    `total;dur=${(finished - startedAt).toFixed(1)}`,
    `db;dur=${(db?.ms || 0).toFixed(1)}`,
    `db_calls;desc="${db?.calls || 0}"`,
  ];
  if (cache)
    parts.push(
      `cache;desc="l1=${cache.l1Hits},stale=${cache.l1Stale},l2=${cache.l2Hits},miss=${cache.misses}"`
    );
  return parts.join(', ');
}

export function applyServerTiming(
  response: Response,
  startedAt: number,
  authenticatedAt: number,
  db?: DatabaseTiming,
  cache?: CacheStats
): Response {
  try {
    response.headers.set(
      'Server-Timing',
      buildServerTiming(startedAt, authenticatedAt, db, cache)
    );
  } catch {
    // Headers may be immutable (e.g. a proxied fetch Response); timing is best-effort.
  }
  return response;
}
