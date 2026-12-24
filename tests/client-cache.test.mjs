import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cachedFetchJson,
  invalidateClientCache,
  peekClientCache,
  subscribeClientCache,
} from '../src/lib/shared/client-cache.ts';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('fresh hit does not call the fetcher again', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return { calls };
  };

  const first = await cachedFetchJson('fresh:key', fetcher, { freshMs: 50, staleMs: 200 });
  const second = await cachedFetchJson('fresh:key', fetcher, { freshMs: 50, staleMs: 200 });

  assert.equal(calls, 1);
  assert.deepEqual(second, first);
  assert.deepEqual(peekClientCache('fresh:key'), { calls: 1 });
});

test('concurrent misses dedupe to a single fetcher call', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await sleep(10);
    return ['rows'];
  };

  const results = await Promise.all([
    cachedFetchJson('dedupe:key', fetcher, { freshMs: 50, staleMs: 200 }),
    cachedFetchJson('dedupe:key', fetcher, { freshMs: 50, staleMs: 200 }),
    cachedFetchJson('dedupe:key', fetcher, { freshMs: 50, staleMs: 200 }),
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(results, [['rows'], ['rows'], ['rows']]);
});

test('stale hit returns the stale value and revalidates once in the background', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    const current = calls;
    await sleep(15);
    return `value-${current}`;
  };

  const first = await cachedFetchJson('stale:key', fetcher, { freshMs: 5, staleMs: 200 });
  assert.equal(first, 'value-1');

  const notifications = [];
  const unsubscribe = subscribeClientCache('stale:key', () => notifications.push(calls));

  await sleep(15);

  const stale = await cachedFetchJson('stale:key', fetcher, { freshMs: 5, staleMs: 200 });
  assert.equal(stale, 'value-1');
  // A second stale read during revalidation must not start another fetch.
  const staleAgain = await cachedFetchJson('stale:key', fetcher, { freshMs: 5, staleMs: 200 });
  assert.equal(staleAgain, 'value-1');

  await sleep(30);

  assert.equal(calls, 2);
  assert.equal(peekClientCache('stale:key'), 'value-2');
  assert.deepEqual(notifications, [2]);
  unsubscribe();
});

test('invalidation clears fresh and stale entries by prefix', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return calls;
  };

  await cachedFetchJson('test-inv:a', fetcher, { freshMs: 500, staleMs: 1000 });
  await cachedFetchJson('test-inv:b', fetcher, { freshMs: 5, staleMs: 500 });
  await cachedFetchJson('test-keep:c', fetcher, { freshMs: 500, staleMs: 1000 });
  await sleep(15);
  assert.equal(peekClientCache('test-inv:a'), 1);
  assert.equal(peekClientCache('test-inv:b'), 2);
  assert.equal(peekClientCache('test-keep:c'), 3);

  invalidateClientCache('test-inv:');

  assert.equal(peekClientCache('test-inv:a'), undefined);
  assert.equal(peekClientCache('test-inv:b'), undefined);
  assert.equal(peekClientCache('test-keep:c'), 3);

  // The next read after invalidation must refetch.
  const refetched = await cachedFetchJson('test-inv:a', fetcher, { freshMs: 500, staleMs: 1000 });
  assert.equal(refetched, 4);

  invalidateClientCache();
  assert.equal(peekClientCache('test-inv:a'), undefined);
  assert.equal(peekClientCache('test-keep:c'), undefined);
});

test('failures are not cached and propagate to callers', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    return 'ok';
  };

  await assert.rejects(
    () => cachedFetchJson('fail:key', fetcher, { freshMs: 500, staleMs: 1000 }),
    /boom/
  );
  assert.equal(peekClientCache('fail:key'), undefined);

  const second = await cachedFetchJson('fail:key', fetcher, { freshMs: 500, staleMs: 1000 });
  assert.equal(second, 'ok');
  assert.equal(calls, 2);
});

test('null and undefined results are not cached', async () => {
  let nullCalls = 0;
  const nullFetcher = async () => {
    nullCalls += 1;
    return null;
  };

  assert.equal(await cachedFetchJson('empty:null', nullFetcher, { freshMs: 500, staleMs: 1000 }), null);
  assert.equal(await cachedFetchJson('empty:null', nullFetcher, { freshMs: 500, staleMs: 1000 }), null);
  assert.equal(nullCalls, 2);
  assert.equal(peekClientCache('empty:null'), undefined);

  let undefinedCalls = 0;
  const undefinedFetcher = async () => {
    undefinedCalls += 1;
    return undefined;
  };

  assert.equal(
    await cachedFetchJson('empty:undefined', undefinedFetcher, { freshMs: 500, staleMs: 1000 }),
    undefined
  );
  assert.equal(
    await cachedFetchJson('empty:undefined', undefinedFetcher, { freshMs: 500, staleMs: 1000 }),
    undefined
  );
  assert.equal(undefinedCalls, 2);
  assert.equal(peekClientCache('empty:undefined'), undefined);
});

test('unsubscribe stops cache notifications', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return calls;
  };

  await cachedFetchJson('unsub:key', fetcher, { freshMs: 5, staleMs: 200 });
  const notifications = [];
  const unsubscribe = subscribeClientCache('unsub:key', () => notifications.push(1));
  unsubscribe();

  await sleep(15);
  await cachedFetchJson('unsub:key', fetcher, { freshMs: 5, staleMs: 200 });
  await sleep(20);

  assert.equal(calls, 2);
  assert.deepEqual(notifications, []);
});
