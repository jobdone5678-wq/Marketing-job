import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const migrationName = '20261223090000_latency_cache_v2.sql';
const migration = readFileSync(resolve(repoRoot, 'supabase/migrations', migrationName), 'utf8');

/** Headers (everything before the `AS $$` body marker) of every function created in the file. */
function functionHeaders(sql) {
  const headers = [];
  const parts = sql.split('CREATE OR REPLACE FUNCTION').slice(1);
  for (const part of parts) {
    const bodyStart = part.indexOf('AS $$');
    const header = bodyStart === -1 ? part : part.slice(0, bodyStart);
    const name = header.trim().split(/[\s(]/)[0];
    headers.push({ name, header });
  }
  return headers;
}

test('latency migration sorts after the previous newest migration', () => {
  assert.ok(migrationName.endsWith('.sql'));
  assert.ok(migrationName > '20261222090000_ai_provider_registry.sql');
});

test('latency migration makes request_cache prefix invalidation an index scan', () => {
  assert.match(
    migration,
    /CREATE INDEX IF NOT EXISTS request_cache_key_pattern_idx\s+ON app_private\.request_cache \(cache_key text_pattern_ops\)/i,
  );
});

test('latency migration collapses the cache_get miss path into one statement', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION app_private\.cache_get\(p_key text\)\s+RETURNS jsonb/i);
  assert.match(migration, /WITH expired AS \(\s*DELETE FROM app_private\.request_cache/i);
  assert.match(migration, /DELETE FROM app_private\.request_cache[\s\S]*?RETURNING 1/i);
  assert.match(migration, /WHERE c\.cache_key = p_key\s+AND c\.expires_at > now\(\)/i);
});

test('latency migration adds batched cache primitives with service-role-only wrappers', () => {
  for (const fn of ['cache_get_many', 'cache_delete_many']) {
    assert.match(
      migration,
      new RegExp(`CREATE OR REPLACE FUNCTION app_private\\.${fn}\\(p_keys text\\[\\]\\)`, 'i'),
      `app_private.${fn}`,
    );
    assert.match(
      migration,
      new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(p_keys text\\[\\]\\)`, 'i'),
      `public.${fn}`,
    );
    assert.match(
      migration,
      new RegExp(
        `REVOKE ALL ON FUNCTION public\\.${fn}\\(text\\[\\]\\)\\s+FROM PUBLIC, anon, authenticated;`,
        'i',
      ),
      `revoke public.${fn}`,
    );
    assert.match(
      migration,
      new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\(text\\[\\]\\) TO service_role;`, 'i'),
      `grant public.${fn}`,
    );
    assert.match(
      migration,
      new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${fn}\\(text\\[\\]\\) FROM PUBLIC, anon, authenticated;`, 'i'),
      `revoke app_private.${fn}`,
    );
  }

  assert.match(migration, /RETURNS TABLE \(cache_key text, value jsonb\)/i);
  assert.match(migration, /AND c\.expires_at > now\(\);/, 'cache_get_many reads live rows only');
  assert.match(migration, /DELETE FROM app_private\.request_cache\s+WHERE cache_key = ANY \(p_keys\);?/i);
  assert.match(migration, /GET DIAGNOSTICS v_count = ROW_COUNT;\s+RETURN v_count;/i);
});

test('every function in the latency migration is SECURITY DEFINER with an explicit search_path', () => {
  const headers = functionHeaders(migration);
  assert.ok(headers.length >= 10, `expected at least 10 functions, found ${headers.length}`);
  for (const { name, header } of headers) {
    assert.match(header, /SECURITY DEFINER/i, `${name} must be SECURITY DEFINER`);
    assert.match(header, /SET search_path\s*=\s*\S/i, `${name} must set an explicit search_path`);
  }
});

test('latency migration versions cache entries with a profiles.cache_version epoch', () => {
  assert.match(
    migration,
    /ALTER TABLE public\.profiles\s+ADD COLUMN IF NOT EXISTS cache_version bigint NOT NULL DEFAULT 0;/i,
  );
  assert.match(migration, /CREATE OR REPLACE FUNCTION app_private\.bump_cache_version\(\)\s+RETURNS trigger/i);
  assert.match(migration, /AFTER INSERT OR UPDATE OR DELETE ON public\.%I FOR EACH ROW EXECUTE FUNCTION app_private\.bump_cache_version\(\)/i);

  // Recursion guard on profiles.
  assert.match(migration, /IF TG_TABLE_NAME = 'profiles' AND TG_OP = 'UPDATE' THEN\s+IF NEW\.cache_version IS DISTINCT FROM OLD\.cache_version THEN\s+RETURN NULL;/i);

  for (const table of [
    'candidates',
    'profiles',
    'screening_answers',
    'screening_answer_bank',
    'experience_atoms',
    'experience_employments',
    'demographic_preferences',
    'user_profiles',
  ]) {
    assert.match(migration, new RegExp(`'${table}'`), `trigger table list includes ${table}`);
  }

  // Explicit bump helper: service-role-only, public wrapper + private implementation.
  assert.match(migration, /CREATE OR REPLACE FUNCTION app_private\.cache_epoch_bump\(p_user_id uuid\)\s+RETURNS bigint/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.cache_epoch_bump\(p_user_id uuid\)\s+RETURNS bigint/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.cache_epoch_bump\(uuid\) FROM PUBLIC, anon, authenticated;/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.cache_epoch_bump\(uuid\) TO service_role;/i);
});

test('latency migration adds both keyset-paginated list RPCs without SELECT *', () => {
  assert.match(
    migration,
    /CREATE OR REPLACE FUNCTION public\.list_candidate_submissions\(\s+p_actor uuid,\s+p_candidate_id uuid DEFAULT NULL,\s+p_limit integer DEFAULT 200,\s+p_cursor_date date DEFAULT NULL,\s+p_cursor_created_at timestamptz DEFAULT NULL,\s+p_cursor_id uuid DEFAULT NULL\s*\)\s+RETURNS jsonb/i,
  );
  assert.match(
    migration,
    /CREATE OR REPLACE FUNCTION public\.list_outside_jobs\(\s+p_actor uuid,\s+p_candidate_id uuid DEFAULT NULL,\s+p_search text DEFAULT NULL,\s+p_limit integer DEFAULT 200,\s+p_cursor_created_at timestamptz DEFAULT NULL,\s+p_cursor_id uuid DEFAULT NULL\s*\)\s+RETURNS jsonb/i,
  );

  for (const fn of ['list_candidate_submissions', 'list_outside_jobs']) {
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\(`, 'i'), `revoke ${fn}`);
    assert.match(migration, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([\\s\\S]*?\\)\\s+TO service_role;`, 'i'), `grant ${fn}`);
  }

  // Keyset pagination with strict tuple comparisons and limit + 1 for hasMore.
  assert.match(migration, /LIMIT v_limit \+ 1/);
  assert.match(migration, /\(submission_date, created_at, id\) < \(p_cursor_date, p_cursor_created_at, p_cursor_id\)/);
  assert.match(migration, /\(oj\.created_at, oj\.id\) < \(p_cursor_created_at, p_cursor_id\)/);
  assert.match(migration, /'hasMore', v_has_more/);
  assert.match(migration, /bool_or\(page_rows\.rn > v_limit\)/);

  // Ownership is enforced inside SQL and ineligible outside_jobs are excluded.
  assert.match(migration, /JOIN actor a ON c\.user_id = a\.user_id/);
  assert.match(migration, /oj\.capture_owner_id = p_actor\s+OR \(oj\.capture_owner_id IS NULL AND oj\.candidate_id IN \(SELECT id FROM owned\)\)/);
  assert.match(migration, /NOT EXISTS \(\s+SELECT 1\s+FROM public\.job_submissions js2\s+WHERE js2\.id = oj\.submission_id\s*\)/);

  // Summaries must not pull heavy blobs.
  assert.doesNotMatch(migration, /\bSELECT\s+\*/i, 'no SELECT * in the migration');
  assert.match(migration, /'notes', js\.notes/, 'list rows keep notes for dashboard search');
  assert.match(migration, /'rtr_document', js\.rtr_document/, 'list rows keep rtr_document for CSV export');
  const submissionsBody = migration.split('FUNCTION public.list_candidate_submissions')[1].split('FUNCTION public.list_outside_jobs')[0];
  assert.match(submissionsBody, /'applied_resume', js\.applied_resume/, 'list rows keep applied_resume');
  assert.match(submissionsBody, /'company_name', oj\.company/);
  assert.match(submissionsBody, /'job_title', oj\.title/);
  assert.match(submissionsBody, /'source_type', 'extension'/);
  assert.match(submissionsBody, /'capture_status', 'submitted'/);
});

test('latency migration adds pg_trgm and four outside_jobs trigram GIN indexes', () => {
  assert.match(migration, /CREATE EXTENSION IF NOT EXISTS pg_trgm;/i);
  assert.match(migration, /USING gin \(%I %I\.gin_trgm_ops\)/i);
  const trigramIndexes = [
    ['outside_jobs_company_trgm_idx', 'company'],
    ['outside_jobs_title_trgm_idx', 'title'],
    ['outside_jobs_portal_source_trgm_idx', 'portal_source'],
    ['outside_jobs_location_trgm_idx', 'location'],
  ];
  for (const [index, column] of trigramIndexes) {
    assert.match(
      migration,
      new RegExp(`\\('${index}', '${column}'\\)`),
      `${index} on ${column}`,
    );
  }
  assert.match(migration, /ILIKE v_pattern/);
});

test('latency migration wraps bare auth.uid() RLS predicates and skips wrapped ones', () => {
  assert.match(migration, /FROM pg_policies p/i);
  assert.match(migration, /p\.schemaname = 'public'/i);
  assert.match(migration, /regexp_replace\(v_qual, '\(\?<!SELECT \)auth\\\.uid\\\(\\\)', '\( SELECT auth\.uid\(\)\)', 'gi'\)/);
  assert.match(migration, /ALTER POLICY %I ON %I\.%I%s%s/i);
  assert.match(migration, /USING \(' \|\| v_qual \|\| '\)'/);
  assert.match(migration, /WITH CHECK \(' \|\| v_check \|\| '\)'/);
  assert.match(migration, /EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING 'RLS auth\.uid\(\) wrapping skipped/i);
});

test('latency migration drops only guarded redundant indexes', () => {
  const guardedDrops = [
    ['idx_rtr_documents_submission', 'idx_rtr_documents_submission_id'],
    ['idx_rtr_submission_id', 'idx_rtr_documents_submission_id'],
    ['idx_rtr_documents_candidate', 'idx_rtr_documents_candidate_id'],
    ['idx_job_submissions_candidate_id', 'idx_job_submissions_candidate_feed'],
    ['idx_job_submissions_candidate_date', 'idx_job_submissions_candidate_feed'],
  ];

  for (const [dropped, covering] of guardedDrops) {
    assert.match(
      migration,
      new RegExp(`DROP INDEX IF EXISTS public\\.${dropped};`),
      `drop ${dropped}`,
    );
    // The covering index must be checked with to_regclass before the drop.
    assert.match(
      migration,
      new RegExp(`to_regclass\\('public\\.${covering}'\\) IS NOT NULL[\\s\\S]{0,200}DROP INDEX IF EXISTS public\\.${dropped};`),
      `${dropped} guarded by ${covering}`,
    );
  }

  // Kept indexes are never dropped.
  for (const kept of [
    'idx_rtr_documents_submission_id',
    'idx_rtr_documents_candidate_id',
    'idx_rtr_candidate_date',
    'idx_job_submissions_candidate_feed',
  ]) {
    assert.doesNotMatch(migration, new RegExp(`DROP INDEX (IF EXISTS )?public\\.${kept}\\b`), `kept ${kept}`);
  }
});
