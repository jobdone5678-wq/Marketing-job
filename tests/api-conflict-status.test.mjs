import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRouteModule } from './helpers/module-loader.mjs';

class CaptureError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function checkDb(error) {
  if (error) throw new CaptureError(error.message, 500);
}

test('creating a second candidate profile reports a conflict', async () => {
  const { POST } = loadRouteModule('src/app/api/candidates/route', {
    '@/lib/http/protected-route': {
      async protectedRoute(_request, handler) {
        try {
          return Response.json(await handler({ id: 'owner' }));
        } catch (error) {
          return Response.json({ error: error.message }, { status: error.status });
        }
      },
    },
    '@/lib/db/admin': {
      database: () => ({
        rpc: async () => ({ error: { message: 'Your profile already exists; edit it instead' } }),
      }),
      checkDb,
      CaptureError,
    },
    '@/lib/candidate/candidate-input': {
      candidateInput: { parse: (value) => value },
      candidatePayload: (value) => value,
    },
    '@/lib/shared/rate-limit': {},
  });
  const response = await POST(new Request('https://example.test/api/candidates', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Jane Doe' }),
  }));
  assert.equal(response.status, 409);
});

test('only an owned mailbox reaches the sync claim, and an unavailable owned mailbox returns 409', async () => {
  const mailbox = { id: 'mailbox', owner_id: 'owner' };
  const claimed = [];
  const { syncEmailConnection } = loadRouteModule('src/lib/email-confirmations/sync', {
    'node:crypto': { randomUUID: () => 'lease' },
    './server': {
      CaptureError,
      checkDb,
      adminClient: () => ({
        from(table) {
          assert.equal(table, 'email_connections');
          const filters = {};
          return {
            select() { return this; },
            eq(key, value) { filters[key] = value; return this; },
            async maybeSingle() {
              return {
                data: filters.id === mailbox.id && filters.owner_id === mailbox.owner_id ? mailbox : null,
                error: null,
              };
            },
          };
        },
        async rpc(name, args) {
          assert.equal(name, 'claim_email_sync');
          claimed.push(args.p_connection);
          return { data: [], error: null };
        },
      }),
    },
  });
  await assert.rejects(syncEmailConnection('owner', 'missing'), { status: 404 });
  await assert.rejects(syncEmailConnection('other', mailbox.id), { status: 404 });
  assert.deepEqual(claimed, []);
  await assert.rejects(syncEmailConnection('owner', mailbox.id), { status: 409 });
  assert.deepEqual(claimed, [mailbox.id]);
});

test('candidate options only read owned dropdown fields and detect another page without a count', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  const db = {
    from(table) { assert.equal(table, 'candidates'); return this; },
    select(columns, options) {
      assert.equal(columns, 'id,full_name,visa_status');
      assert.equal(options.count, undefined);
      return this;
    },
    order() { return this; },
    range(start, end) { assert.equal(start, 0); assert.equal(end, 1); return this; },
    eq(column, value) {
      assert.equal(column, 'user_id');
      assert.equal(value, 'owner');
      return { data: rows, error: null };
    },
  };
  const { GET } = loadRouteModule('src/app/api/candidates/route', {
    '@/lib/http/protected-route': { protectedRoute: (_, handler) => handler({ id: 'owner' }) },
    '@/lib/db/admin': { database: () => db, checkDb, CaptureError },
    '@/lib/candidate/candidate-input': {},
    '@/lib/shared/rate-limit': { checkRateLimit: () => ({ allowed: true }) },
  });
  const page = await GET(new Request('https://example.test/api/candidates?view=options&count=none&limit=1'));
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.candidates, [rows[0]]);
});

test('GET /api/candidates rejects non-integer or non-positive limit with 400', async () => {
  const { GET } = loadRouteModule('src/app/api/candidates/route', {
    '@/lib/http/protected-route': {
      async protectedRoute(_request, handler) {
        try {
          return Response.json(await handler({ id: 'owner', email: 'owner@example.test', role: 'candidate' }));
        } catch (error) {
          return Response.json({ error: error.message }, { status: error.status || 400 });
        }
      },
    },
    '@/lib/db/admin': { database: () => ({}), checkDb, CaptureError },
    '@/lib/candidate/candidate-input': { candidateInput: {}, candidatePayload: (v) => v },
    '@/lib/shared/rate-limit': { checkRateLimit: () => ({ allowed: true }) },
  });

  const badLimit = await GET(new Request('https://example.test/api/candidates?limit=abc'));
  assert.equal(badLimit.status, 400);
  const zeroLimit = await GET(new Request('https://example.test/api/candidates?limit=0'));
  assert.equal(zeroLimit.status, 400);
});

test('claimAndExecuteTask persists completion and transient failure state via RPC', async () => {
  const calls = [];
  let claimRow = [{ id: 'task-1', kind: 'resume_extract', lease_token: 'lease-1' }];
  const fakeDb = {
    async rpc(fn, args) {
      calls.push([fn, args]);
      if (fn === 'claim_specific_task') return { data: claimRow, error: null };
      return { data: null, error: null };
    },
  };
  const { claimAndExecuteTask } = loadRouteModule('src/lib/tasks/run-task', {
    'node:crypto': { randomUUID: () => 'lease-uuid' },
    '@/lib/db/admin': { CaptureError, checkDb, database: () => fakeDb },
    '@/lib/tasks/handlers': { handleTask: async () => ({ ok: true }) },
  });

  const okOutcome = await claimAndExecuteTask(fakeDb, 'task-1', {
    fallbackErrorMessage: 'fallback',
  });
  assert.equal(okOutcome.claimed, true);
  assert.equal(okOutcome.status, 'succeeded');
  assert.equal(calls.at(-1)[0], 'finish_task');
  assert.equal(calls.at(-1)[1].p_error, null);

  calls.length = 0;
  const failOutcome = await claimAndExecuteTask(fakeDb, 'task-1', {
    run: async () => {
      throw new CaptureError('Upstream unavailable', 502);
    },
    fallbackErrorMessage: 'fallback',
    isTransient: (error) => error instanceof CaptureError && error.status === 502,
  });
  assert.equal(failOutcome.claimed, true);
  assert.equal(failOutcome.status, 'failed');
  assert.equal(failOutcome.errorStatus, 502);
  assert.deepEqual(calls.map(([fn]) => fn), ['claim_specific_task', 'record_task_failure', 'finish_task']);
  assert.equal(calls[2][1].p_transient, true);

  claimRow = [];
  const unclaimed = await claimAndExecuteTask(fakeDb, 'task-1', {
    fallbackErrorMessage: 'fallback',
  });
  assert.equal(unclaimed.claimed, false);
});
