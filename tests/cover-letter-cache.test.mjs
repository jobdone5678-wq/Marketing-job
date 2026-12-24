import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cached,
  cacheGet,
  cacheGetMany,
  cacheSet,
  CACHE_KEYS,
  invalidateCacheKeys,
  invalidateUserCache,
  resetRequestCache,
  setL1TimingsForTests,
  userCacheKeys,
} from '../src/lib/db/cache.ts';
import { cacheStats, runWithCacheStats } from '../src/lib/db/cache-stats.ts';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 500) {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await delay(5);
  }
}

test('cache layer: single-flight dedup, L1 hit, L2 read-through, and user invalidation', async () => {
  resetRequestCache();

  let loads = 0;
  const load = async () => {
    loads += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { ok: true, count: loads };
  };

  // Concurrent misses share one loader execution (single-flight)
  const [a, b] = await Promise.all([
    cached('test:key:1', load, { ttlSeconds: 30 }),
    cached('test:key:1', load, { ttlSeconds: 30 }),
  ]);
  assert.equal(loads, 1);
  assert.deepEqual(a, { ok: true, count: 1 });
  assert.deepEqual(b, { ok: true, count: 1 });

  // Subsequent call hits L1 without calling load
  const c = await cached('test:key:1', load, { ttlSeconds: 30 });
  assert.equal(loads, 1);
  assert.deepEqual(c, { ok: true, count: 1 });

  // Direct cacheSet / cacheGet round-trip through mock L2
  const store = new Map();
  const deletedPrefixes = [];
  const mockDb = {
    async rpc(fn, params) {
      if (fn === 'cache_get') return { data: store.get(params.p_key) ?? null, error: null };
      if (fn === 'cache_set') {
        store.set(params.p_key, params.p_value);
        return { data: null, error: null };
      }
      if (fn === 'cache_delete') {
        store.delete(params.p_key);
        return { data: null, error: null };
      }
      if (fn === 'cache_delete_prefix') {
        deletedPrefixes.push(params.p_prefix);
        for (const k of [...store.keys()]) {
          if (k.startsWith(params.p_prefix)) store.delete(k);
        }
        return { data: 1, error: null };
      }
      return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
    },
  };

  cacheSet('test:direct', { hello: 'world' }, 60, mockDb);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(store.get('test:direct'), { hello: 'world' });

  // Clear L1 only -> cacheGet reads back from L2 mockDb
  resetRequestCache();
  const fromL2 = await cacheGet('test:direct', mockDb);
  assert.deepEqual(fromL2, { hello: 'world' });

  // invalidateUserCache deletes user keys and coverletter prefixes
  store.set(CACHE_KEYS.coverLetterTruth('u1'), { candidateName: 'Jane' });
  store.set(CACHE_KEYS.coverLetterReadiness('u1', 'slug-1'), { ready: true });
  store.set(CACHE_KEYS.coverLetterGenerated('u1', 'hash-1'), { subject: 'Hi' });

  await invalidateUserCache('u1', mockDb);
  assert.equal(store.has(CACHE_KEYS.coverLetterTruth('u1')), false);
  assert.equal(store.has(CACHE_KEYS.coverLetterReadiness('u1', 'slug-1')), false);
  assert.equal(store.has(CACHE_KEYS.coverLetterGenerated('u1', 'hash-1')), false);
  assert.ok(deletedPrefixes.includes('coverletter:readiness:u1:'));
  assert.ok(deletedPrefixes.includes('coverletter:gen:u1:'));
});

test('cache layer: LRU eviction keeps recently read keys', async () => {
  resetRequestCache();
  setL1TimingsForTests({ freshMs: 60_000, staleMs: 120_000 });

  const entryCount = 2_000;
  for (let index = 0; index < entryCount; index += 1) {
    cacheSet(`lru:${index}`, { index }, 60);
  }

  // Touch the oldest entry so it becomes the most recently used one.
  assert.deepEqual(await cacheGet('lru:0'), { index: 0 });

  // One more insert overflows L1 and must evict the least recently used entry.
  cacheSet('lru:overflow', { index: 'overflow' }, 60);
  assert.deepEqual(await cacheGet('lru:0'), { index: 0 });
  assert.equal(await cacheGet('lru:1'), undefined);
  assert.deepEqual(await cacheGet('lru:overflow'), { index: 'overflow' });
  assert.deepEqual(await cacheGet('lru:1999'), { index: 1_999 });

  resetRequestCache();
});

test('cache layer: stale hit returns stale value and refreshes once in background', async () => {
  resetRequestCache();
  setL1TimingsForTests({ freshMs: 15, staleMs: 400 });

  let loads = 0;
  const load = async () => {
    loads += 1;
    // Only the background refresh is slow, so an immediate stale return is visible.
    if (loads > 1) await delay(30);
    return { version: loads };
  };

  const first = await cached('swr:key', load, { ttlSeconds: 30 });
  assert.deepEqual(first, { version: 1 });
  assert.equal(loads, 1);

  // Past the 15ms fresh window, still inside the 400ms stale window.
  await delay(25);

  const started = Date.now();
  const [staleA, staleB] = await Promise.all([
    cached('swr:key', load, { ttlSeconds: 30 }),
    cached('swr:key', load, { ttlSeconds: 30 }),
  ]);
  assert.deepEqual(staleA, { version: 1 });
  assert.deepEqual(staleB, { version: 1 });
  assert.ok(Date.now() - started < 25, 'stale hits must not wait on the background loader');

  // Exactly one background refresh runs for both stale hits (single-flight).
  await waitFor(async () => (await cacheGet('swr:key'))?.version === 2);
  assert.equal(loads, 2);

  const refreshed = await cached('swr:key', load, { ttlSeconds: 30 });
  assert.deepEqual(refreshed, { version: 2 });

  // Defaults are restored by resetRequestCache().
  resetRequestCache();
});

test('cache layer: user invalidation batches into one cache_delete_many call', async () => {
  resetRequestCache();

  const store = new Map();
  const calls = [];
  const db = {
    async rpc(fn, params) {
      calls.push({ fn, params });
      if (fn === 'cache_delete_many') {
        for (const key of params.p_keys) store.delete(key);
        return { data: params.p_keys.length, error: null };
      }
      if (fn === 'cache_delete') {
        store.delete(params.p_key);
        return { data: null, error: null };
      }
      if (fn === 'cache_delete_prefix') {
        for (const key of [...store.keys()]) {
          if (key.startsWith(params.p_prefix)) store.delete(key);
        }
        return { data: 1, error: null };
      }
      return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
    },
  };

  for (const key of userCacheKeys('u2')) store.set(key, { cached: true });
  store.set(CACHE_KEYS.coverLetterReadiness('u2', 'slug-2'), { ready: true });

  await invalidateUserCache('u2', db);

  const batchCalls = calls.filter((call) => call.fn === 'cache_delete_many');
  assert.equal(batchCalls.length, 1);
  assert.deepEqual(batchCalls[0].params.p_keys, userCacheKeys('u2'));
  assert.equal(calls.filter((call) => call.fn === 'cache_delete').length, 0);
  for (const key of userCacheKeys('u2')) assert.equal(store.has(key), false);
  assert.equal(store.has(CACHE_KEYS.coverLetterReadiness('u2', 'slug-2')), false);
  assert.ok(
    calls.some(
      (call) => call.fn === 'cache_delete_prefix' && call.params.p_prefix === 'coverletter:readiness:u2:'
    )
  );
  assert.ok(
    calls.some((call) => call.fn === 'cache_delete_prefix' && call.params.p_prefix === 'coverletter:gen:u2:')
  );
});

test('cache layer: batch invalidation falls back to per-key deletes when the RPC errors', async () => {
  resetRequestCache();

  const keys = userCacheKeys('u3');
  const store = new Map(keys.map((key) => [key, { cached: true }]));
  const calls = [];
  const db = {
    async rpc(fn, params) {
      calls.push(fn);
      if (fn === 'cache_delete_many') return { data: null, error: new Error('unsupported') };
      if (fn === 'cache_delete') {
        store.delete(params.p_key);
        return { data: null, error: null };
      }
      return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
    },
  };

  await invalidateCacheKeys(keys, db);

  assert.equal(calls.filter((fn) => fn === 'cache_delete_many').length, 1);
  assert.equal(calls.filter((fn) => fn === 'cache_delete').length, keys.length);
  for (const key of keys) assert.equal(store.has(key), false);
});

test('cache layer: cacheGetMany reads L1 first and batches L2 misses into one RPC', async () => {
  resetRequestCache();

  const calls = [];
  const db = {
    async rpc(fn, params) {
      calls.push({ fn, params });
      if (fn === 'cache_get_many') {
        return {
          data: [
            { cache_key: 'bundle:a', value: { a: 1 } },
            { cache_key: 'bundle:b', value: { b: 2 } },
          ],
          error: null,
        };
      }
      if (fn === 'cache_get') return { data: null, error: null };
      return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
    },
  };

  cacheSet('bundle:c', { c: 3 }, 30);

  const values = await cacheGetMany(['bundle:a', 'bundle:b', 'bundle:c', 'bundle:d'], db);
  assert.deepEqual(values, [{ a: 1 }, { b: 2 }, { c: 3 }, undefined]);

  const manyCalls = calls.filter((call) => call.fn === 'cache_get_many');
  assert.equal(manyCalls.length, 1);
  assert.deepEqual(manyCalls[0].params.p_keys, ['bundle:a', 'bundle:b', 'bundle:d']);
  assert.equal(calls.filter((call) => call.fn === 'cache_get').length, 0);

  // Values found in L2 are populated into L1, so a repeat read hits no RPC.
  calls.length = 0;
  const again = await cacheGetMany(['bundle:a', 'bundle:b'], db);
  assert.deepEqual(again, [{ a: 1 }, { b: 2 }]);
  assert.equal(calls.length, 0);

  resetRequestCache();
});

test('cache stats: per-request counters and no-op outside a request scope', async () => {
  resetRequestCache();

  const stats = await runWithCacheStats(async () => {
    await cached('stats:key', async () => ({ v: 1 }), { ttlSeconds: 30 });
    await cached('stats:key', async () => ({ v: 2 }), { ttlSeconds: 30 });
    return cacheStats();
  });

  assert.deepEqual(stats, { l1Hits: 1, l1Stale: 0, l2Hits: 0, l2Misses: 0, misses: 1 });
  assert.equal(cacheStats(), undefined);

  // Outside a stats store the cache still works and recording never throws.
  assert.deepEqual(await cached('stats:outside', async () => ({ v: 3 }), { ttlSeconds: 30 }), { v: 3 });

  resetRequestCache();
});
