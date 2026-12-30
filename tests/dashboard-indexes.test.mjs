import assert from 'node:assert/strict';
import test from 'node:test';

test('dashboard lookup indexes support owner-scoped reads and ordered agreements', async () => {
  const { readFileSync } = await import('node:fs');
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE TABLE candidates (user_id uuid, email text);
      CREATE TABLE rtr_documents (candidate_id uuid, rtr_date date);
      INSERT INTO candidates SELECT null, i || '@test' FROM generate_series(1, 10000) i;
      INSERT INTO rtr_documents SELECT md5(i::text)::uuid, current_date FROM generate_series(1, 10000) i;
      ANALYZE;
    `);
    const sql = readFileSync(new URL('../supabase/migrations/20261230160000_dashboard_candidate_lookups.sql', import.meta.url), 'utf8');
    await pg.exec(sql);
    await pg.exec(sql);
    const plan = async (query) => JSON.stringify((await pg.query('EXPLAIN ' + query)).rows);
    assert.match(await plan("SELECT * FROM candidates WHERE user_id IS NULL AND email = '1@test'"), /candidates_unclaimed_email_idx/);
    assert.match(await plan("SELECT * FROM rtr_documents WHERE candidate_id = md5('1')::uuid ORDER BY rtr_date DESC"), /rtr_documents_candidate_agreement_date_idx/);
  } finally {
    await pg.close();
  }
});
