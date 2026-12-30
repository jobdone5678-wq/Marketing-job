import assert from 'node:assert/strict';
import test from 'node:test';
import { buildServerTiming } from '../src/lib/http/server-timing.ts';
import { runWithCacheStats, cacheStats } from '../src/lib/db/cache-stats.ts';
import { cached, resetRequestCache } from '../src/lib/db/cache.ts';

test('Server-Timing header carries auth, work, total, db, db_calls and cache fields', () => {
  const header = buildServerTiming(10, 14, { calls: 3, ms: 8.5 }, {
    l1Hits: 2,
    l1Stale: 1,
    l2Hits: 1,
    l2Misses: 0,
    misses: 1,
  });
  assert.match(header, /^auth;dur=4\.0, work;dur=/);
  assert.match(header, /total;dur=/);
  assert.match(header, /db;dur=8\.5/);
  assert.match(header, /db_calls;desc="3"/);
  assert.match(header, /cache;desc="l1=2,stale=1,l2=1,miss=1"/);

  // Without a cache scope the cache field is omitted, never zero-filled.
  const noCache = buildServerTiming(0, 1, { calls: 0, ms: 0 });
  assert.doesNotMatch(noCache, /cache;/);
});

test('a warm cache read records one miss and one L1 hit with no extra loader call', async () => {
  resetRequestCache();
  let loads = 0;
  const load = async () => {
    loads += 1;
    return { ok: true };
  };

  const stats = await runWithCacheStats(async () => {
    await cached('latency:contract:key', load, { ttlSeconds: 5 });
    await cached('latency:contract:key', load, { ttlSeconds: 5 });
    await cached('latency:contract:key', load, { ttlSeconds: 5 });
    return cacheStats();
  });

  assert.equal(loads, 1, 'warm L1 hits must not re-run the loader');
  assert.deepEqual(stats, { l1Hits: 2, l1Stale: 0, l2Hits: 0, l2Misses: 0, misses: 1 });
});

test('cache stats are absent outside a request scope', () => {
  assert.equal(cacheStats(), undefined);
});
