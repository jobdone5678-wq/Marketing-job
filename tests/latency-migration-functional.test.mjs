import assert from 'node:assert/strict';
import test from 'node:test';
import { replayLocalMigrations } from '../scripts/testing/apply-all-migrations.mjs';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333';
const C2 = '44444444-4444-4444-8444-444444444444';
const J1 = '55555555-5555-4555-8555-555555555555';
const J2 = '66666666-6666-4666-8666-666666666666';
const O1 = '77777777-7777-4777-8777-777777777777';
const O2 = '88888888-8888-4888-8888-888888888888';

test('latency migration: cache RPCs, epoch trigger and list RPCs behave on a replayed schema', async (t) => {
  const db = await replayLocalMigrations();
  t.after(() => db.close());

  // --- cache primitives -----------------------------------------------------
  await db.query(`SELECT public.cache_set('k1', '{"a":1}'::jsonb, 60)`);
  await db.query(`SELECT public.cache_set('k2', '{"b":2}'::jsonb, 60)`);
  await db.query(`SELECT public.cache_set('kexp', '{"c":3}'::jsonb, 60)`);
  await db.query(
    `UPDATE app_private.request_cache SET expires_at = now() - interval '1 minute' WHERE cache_key = 'kexp'`
  );

  const live = await db.query(`SELECT public.cache_get('k1') AS v`);
  assert.deepEqual(live.rows[0].v, { a: 1 });

  // Expired row reads as a miss and is deleted in the same statement.
  const expired = await db.query(`SELECT public.cache_get('kexp') AS v`);
  assert.equal(expired.rows[0].v, null);
  const expiredLeft = await db.query(
    `SELECT count(*)::int AS n FROM app_private.request_cache WHERE cache_key = 'kexp'`
  );
  assert.equal(expiredLeft.rows[0].n, 0);

  // Batched read returns only live rows.
  const many = await db.query(
    `SELECT cache_key FROM public.cache_get_many(ARRAY['k1','k2','kexp','missing']) ORDER BY cache_key`
  );
  assert.deepEqual(
    many.rows.map((r) => r.cache_key),
    ['k1', 'k2']
  );

  // Batched delete returns the number of removed keys.
  const deleted = await db.query(`SELECT public.cache_delete_many(ARRAY['k1','k2','missing']) AS n`);
  assert.equal(deleted.rows[0].n, 2);
  const afterDelete = await db.query(
    `SELECT count(*)::int AS n FROM app_private.request_cache WHERE cache_key IN ('k1','k2')`
  );
  assert.equal(afterDelete.rows[0].n, 0);

  // --- fixtures -------------------------------------------------------------
  await db.query(
    `INSERT INTO auth.users (id, email) VALUES ($1, 'a@test.dev'), ($2, 'b@test.dev')`,
    [P1, P2]
  );
  // auth.users has an AFTER INSERT trigger (handle_new_user) that creates the
  // candidate profile rows, so profiles already exist here.
  const seeded = await db.query(
    `SELECT count(*)::int AS n FROM public.profiles WHERE id IN ($1, $2)`,
    [P1, P2]
  );
  assert.equal(seeded.rows[0].n, 2);
  await db.query(
    `INSERT INTO public.candidates (id, user_id, full_name, email, is_active_bench, version, provenance_status, confirmed_facts, employment_history, education_history, evidence)
     VALUES ($1, $3, 'Alice', 'a@test.dev', false, 1, 'confirmed', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb),
            ($2, $4, 'Bob', 'b@test.dev', false, 1, 'confirmed', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb)`,
    [C1, C2, P1, P2]
  );

  // --- versioned epoch trigger ---------------------------------------------
  const versionOf = async (id) => {
    const res = await db.query(`SELECT cache_version FROM public.profiles WHERE id = $1`, [id]);
    return Number(res.rows[0].cache_version);
  };

  const beforeScreening = await versionOf(P1);
  const beforeOther = await versionOf(P2);
  await db.query(
    `INSERT INTO public.screening_answers (user_id, authorized_countries, visa_sponsorship_needed) VALUES ($1, ARRAY['us'], false)`,
    [P1]
  );
  assert.equal(
    await versionOf(P1),
    beforeScreening + 1,
    'screening_answers write bumps the owner epoch'
  );
  assert.equal(await versionOf(P2), beforeOther, 'another user epoch is untouched');

  // Explicit bump RPC is atomic and returns the new value.
  const explicit = await db.query(`SELECT public.cache_epoch_bump($1) AS v`, [P1]);
  assert.equal(Number(explicit.rows[0].v), beforeScreening + 2);

  // Updating a candidate bumps its owner.
  const beforeCandidate = await versionOf(P1);
  await db.query(`UPDATE public.candidates SET full_name = 'Alice B' WHERE id = $1`, [C1]);
  assert.equal(await versionOf(P1), beforeCandidate + 1);

  // --- list_candidate_submissions ------------------------------------------
  await db.query(
    `INSERT INTO public.job_submissions (id, candidate_id, submission_date, company_name, job_title, status, duplicate_flag, notes, created_at, updated_at)
     VALUES ($1, $3, '2026-02-01', 'Portal Co', 'Engineer', 'Applied', false, 'first note', '2026-02-01T10:00:00Z', '2026-02-01T10:00:00Z'),
            ($2, $4, '2026-02-02', 'Other Co', 'Designer', 'Applied', false, null, '2026-02-02T10:00:00Z', '2026-02-02T10:00:00Z')`,
    [J1, J2, C1, C2]
  );
  await db.query(
    `INSERT INTO public.outside_jobs (id, candidate_id, capture_owner_id, title, company, job_url, status, applied_at, created_at, updated_at)
     VALUES ($1, $3, $4, 'Outside Role', 'Acme Corp', 'https://acme.test/1', 'Applied', '2026-02-03T09:00:00Z', '2026-02-03T09:00:00Z', '2026-02-03T09:00:00Z'),
            ($2, $5, $6, 'Not Applied', 'Ignored Co', 'https://ignored.test/1', 'Discovered', NULL, '2026-02-04T09:00:00Z', '2026-02-04T09:00:00Z')`,
    [O1, O2, C1, P1, C2, P2]
  );

  const all = await db.query(`SELECT public.list_candidate_submissions($1) AS page`, [P1]);
  const page = all.rows[0].page;
  assert.equal(page.hasMore, false);
  assert.equal(page.items.length, 2, 'only rows owned by p1 come back, and discovered outside jobs are excluded');
  assert.deepEqual(
    page.items.map((row) => row.company_name),
    ['Acme Corp', 'Portal Co'],
    'newest first: outside job 2026-02-03 then portal 2026-02-01'
  );
  assert.equal(page.items[1].notes, 'first note', 'list rows keep notes');
  assert.equal(page.items[1].candidate.id, C1);
  assert.equal(page.items[0].source_type, 'extension');
  assert.equal(page.items[0].capture_status, 'submitted');
  assert.equal(page.items[0].employment_type, 'Full-time');

  // Keyset pagination: page 1 returns the first row and a cursor, page 2 the rest.
  const firstPage = await db.query(
    `SELECT public.list_candidate_submissions($1, NULL, 1) AS page`,
    [P1]
  );
  assert.equal(firstPage.rows[0].page.items.length, 1);
  assert.equal(firstPage.rows[0].page.hasMore, true);

  const nextRow = await db.query(
    `SELECT public.list_candidate_submissions($1, NULL, 1, $2::date, $3::timestamptz, $4::uuid) AS page`,
    [P1, '2026-02-03', '2026-02-03T09:00:00Z', O1]
  );
  assert.equal(nextRow.rows[0].page.items.length, 1);
  assert.equal(nextRow.rows[0].page.items[0].company_name, 'Portal Co');
  assert.equal(nextRow.rows[0].page.hasMore, false);

  // No actor -> empty page, never another user's rows.
  const noActor = await db.query(`SELECT public.list_candidate_submissions(NULL) AS page`);
  assert.deepEqual(noActor.rows[0].page.items, []);
  const otherActor = await db.query(`SELECT public.list_candidate_submissions($1) AS page`, [P2]);
  assert.deepEqual(
    otherActor.rows[0].page.items.map((row) => row.company_name),
    ['Other Co']
  );

  // list_outside_jobs keeps every status the actor owns (the route dedupes and
  // prefers the Applied row), and never leaks another actor's capture.
  const p2Outside = await db.query(`SELECT public.list_outside_jobs($1) AS page`, [P2]);
  assert.equal(p2Outside.rows[0].page.items.length, 1);
  assert.equal(p2Outside.rows[0].page.items[0].company, 'Ignored Co');
  assert.equal(p2Outside.rows[0].page.items[0].status, 'Discovered');

  // --- list_outside_jobs ----------------------------------------------------
  const outside = await db.query(`SELECT public.list_outside_jobs($1) AS page`, [P1]);
  assert.equal(outside.rows[0].page.items.length, 1);
  assert.equal(outside.rows[0].page.items[0].company, 'Acme Corp');
  assert.equal(outside.rows[0].page.items[0].candidate.id, C1);

  const searchHit = await db.query(
    `SELECT public.list_outside_jobs($1, NULL, 'acme') AS page`,
    [P1]
  );
  assert.equal(searchHit.rows[0].page.items.length, 1, 'ILIKE search uses the trigram-indexed columns');
  const searchMiss = await db.query(
    `SELECT public.list_outside_jobs($1, NULL, 'nomatch') AS page`,
    [P1]
  );
  assert.equal(searchMiss.rows[0].page.items.length, 0);

  // Wildcards in the search term are escaped, not treated as patterns.
  const wildcard = await db.query(
    `SELECT public.list_outside_jobs($1, NULL, '%') AS page`,
    [P1]
  );
  assert.equal(wildcard.rows[0].page.items.length, 0, '"%" must not match every row');
});
