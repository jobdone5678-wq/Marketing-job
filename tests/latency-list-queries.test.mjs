import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRouteModule } from './helpers/module-loader.mjs';
import { parseRtrMetadata } from '../src/lib/submissions/rtr-metadata.ts';

const actorId = '11111111-1111-4111-8111-111111111111';
const candidateId = '22222222-2222-4222-8222-222222222222';
const actor = { id: actorId, email: 'actor@example.test' };

function checkDb(error) {
  if (error) throw new Error(error.message || String(error));
}

// Values crossing the VM boundary have a different Object prototype, so
// normalize them before strict deep comparisons.
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeQuery(result) {
  const query = {
    select() { return query; },
    order() { return query; },
    eq() { return query; },
    in() { return query; },
    or() { return query; },
    limit() { return query; },
    maybeSingle() { return Promise.resolve(result); },
    single() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return query;
}

function loadListQueries(db) {
  return loadRouteModule('src/lib/db/list-queries', {
    '@/lib/db/admin': { database: () => db, checkDb },
    '@/lib/submissions/rtr-metadata': { parseRtrMetadata },
  });
}

test('listSubmissionFeed returns RPC items, enriches rtr_document, and skips from()', async () => {
  const rpcCalls = [];
  const db = {
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      return {
        data: {
          items: [
            {
              id: 'submission-1',
              submission_date: '2026-01-05',
              created_at: '2026-01-05T10:00:00.000Z',
              notes: 'Applied via portal <!-- RTR_METADATA: {"rate":"70"} -->',
              rtr_document: null,
            },
          ],
          hasMore: true,
        },
        error: null,
      };
    },
    from() {
      throw new Error('from() must not be called when the RPC succeeds');
    },
  };
  const { listSubmissionFeed } = loadListQueries(db);
  const result = await listSubmissionFeed(actor, { limit: 50 });

  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'list_candidate_submissions');
  assert.deepEqual(plain(rpcCalls[0].args), {
    p_actor: actorId,
    p_candidate_id: null,
    p_limit: 50,
    p_cursor_date: null,
    p_cursor_created_at: null,
    p_cursor_id: null,
  });
  assert.equal(result.hasMore, true);
  assert.deepEqual(plain(result.items[0].rtr_document), { rate: '70' });
});

test('listSubmissionFeed falls back to from() queries and merges/sorts when the RPC errors', async () => {
  const fromCalls = [];
  const tables = {
    candidates: {
      data: [{ id: candidateId, full_name: 'Jane Doe', email: actor.email }],
      error: null,
    },
    job_submissions: {
      data: [
        {
          id: 'portal-1',
          candidate_id: candidateId,
          submission_date: '2026-01-01',
          created_at: '2026-01-01T08:00:00.000Z',
          company_name: 'Portal Co',
          job_title: 'Engineer',
          notes: '<!-- RTR_METADATA: {"rate":"65"} -->',
          rtr_document: null,
        },
      ],
      error: null,
    },
    outside_jobs: {
      data: [
        {
          id: 'outside-dup',
          candidate_id: candidateId,
          submission_id: 'portal-1',
          company: 'Duplicate Co',
          title: 'Duplicate',
          job_url: 'https://example.test/dup',
          status: 'Applied',
          applied_at: '2026-01-04T12:00:00.000Z',
          created_at: '2026-01-04T12:00:00.000Z',
          updated_at: '2026-01-04T12:00:00.000Z',
        },
        {
          id: 'outside-new',
          candidate_id: candidateId,
          submission_id: null,
          company: 'Extension Co',
          title: 'Senior Engineer',
          job_url: 'https://example.test/new',
          portal_source: 'linkedin',
          location: 'Remote',
          status: 'Applied',
          applied_at: '2026-01-03T12:00:00.000Z',
          employment_type: null,
          applied_resume: { filename: 'resume.pdf' },
          created_at: '2026-01-03T12:00:00.000Z',
          updated_at: '2026-01-03T12:00:00.000Z',
        },
      ],
      error: null,
    },
  };
  const db = {
    async rpc() {
      return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
    },
    from(table) {
      fromCalls.push(table);
      return makeQuery(tables[table]);
    },
  };
  const { listSubmissionFeed } = loadListQueries(db);
  const result = await listSubmissionFeed(actor, { limit: 25 });

  assert.deepEqual(fromCalls, ['candidates', 'job_submissions', 'outside_jobs']);
  assert.equal(result.hasMore, false);
  assert.deepEqual(plain(result.items.map((item) => item.id)), ['outside-new', 'portal-1']);
  assert.equal(result.items[0].company_name, 'Extension Co');
  assert.equal(result.items[0].employment_type, 'Full-time');
  assert.equal(result.items[0].source_type, 'extension');
  assert.deepEqual(plain(result.items[0].candidate), tables.candidates.data[0]);
  assert.deepEqual(plain(result.items[1].rtr_document), { rate: '65' });
});

test('listOutsideJobsFeed forwards RPC arguments and falls back on a thrown RPC error', async () => {
  const rpcCalls = [];
  const rpcDb = {
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      return {
        data: { items: [{ id: 'outside-1', job_url: 'https://example.test/1' }], hasMore: false },
        error: null,
      };
    },
    from() {
      throw new Error('from() must not be called when the RPC succeeds');
    },
  };
  const cursor = { createdAt: '2026-01-04T12:00:00.000Z', id: '33333333-3333-4333-8333-333333333333' };
  const { listOutsideJobsFeed } = loadListQueries(rpcDb);
  const result = await listOutsideJobsFeed(actor, { search: 'engineer', cursor, limit: 20 });

  assert.equal(rpcCalls[0].name, 'list_outside_jobs');
  assert.deepEqual(plain(rpcCalls[0].args), {
    p_actor: actorId,
    p_candidate_id: null,
    p_search: 'engineer',
    p_limit: 20,
    p_cursor_created_at: cursor.createdAt,
    p_cursor_id: cursor.id,
  });
  assert.deepEqual(plain(result), {
    items: [{ id: 'outside-1', job_url: 'https://example.test/1' }],
    hasMore: false,
  });

  const fallbackTables = {
    candidates: { data: { id: candidateId }, error: null },
    outside_jobs: {
      data: [
        {
          id: 'outside-fallback',
          candidate_id: candidateId,
          company: 'Extension Co',
          title: 'Engineer',
          job_url: 'https://example.test/fallback',
          status: 'Applied',
          created_at: '2026-01-02T00:00:00.000Z',
        },
      ],
      error: null,
    },
  };
  const fallbackDb = {
    async rpc() {
      throw new Error('network down');
    },
    from(table) {
      return makeQuery(fallbackTables[table]);
    },
  };
  const fallback = await loadListQueries(fallbackDb).listOutsideJobsFeed(actor, {
    search: 'engineer',
    limit: 10,
  });
  assert.equal(fallback.hasMore, false);
  assert.deepEqual(plain(fallback.items), fallbackTables.outside_jobs.data);
});

test('cursor helpers round-trip and reject malformed values', () => {
  const { encodeCursor, parseCursor, encodeOutsideJobsCursor, parseOutsideJobsCursor } =
    loadListQueries({});

  const feedCursor = {
    date: '2026-01-05',
    createdAt: '2026-01-05T10:00:00.000Z',
    id: '44444444-4444-4444-8444-444444444444',
  };
  const encodedFeed = encodeCursor(feedCursor);
  assert.equal(typeof encodedFeed, 'string');
  assert.deepEqual(plain(parseCursor(encodedFeed)), feedCursor);

  const outsideCursor = {
    createdAt: '2026-01-05T10:00:00.000Z',
    id: '55555555-5555-4555-8555-555555555555',
  };
  const encodedOutside = encodeOutsideJobsCursor(outsideCursor);
  assert.equal(typeof encodedOutside, 'string');
  assert.deepEqual(plain(parseOutsideJobsCursor(encodedOutside)), outsideCursor);

  const encodeJson = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const malformed = [
    null,
    undefined,
    '',
    'not-base64-json',
    encodeJson([]),
    encodeJson({ date: '2026-01-05', createdAt: feedCursor.createdAt, id: 'not-a-uuid' }),
    encodeJson({ date: '2026/01/05', createdAt: feedCursor.createdAt, id: feedCursor.id }),
    encodeJson({ date: '2026-01-05', createdAt: 'not-a-date', id: feedCursor.id }),
    encodeJson({ createdAt: feedCursor.createdAt }),
  ];
  for (const value of malformed) {
    assert.equal(parseCursor(value), null, `parseCursor(${String(value)})`);
  }
  assert.equal(parseOutsideJobsCursor(encodeJson({ createdAt: 'bad', id: outsideCursor.id })), null);
  assert.equal(parseOutsideJobsCursor(encodeJson({ createdAt: outsideCursor.createdAt, id: '' })), null);
  assert.equal(parseOutsideJobsCursor('not-base64-json'), null);
});
