import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cached,
  cacheGet,
  cacheSet,
  CACHE_KEYS,
  invalidateUserCache,
  resetRequestCache,
} from '../src/lib/db/cache.ts';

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
