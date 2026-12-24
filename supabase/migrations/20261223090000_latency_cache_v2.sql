-- API latency phase 2 (see docs/plans/api-latency-plan.md):
--   1. prefix-scan index for app_private.request_cache
--   2. single-statement cache_get miss path
--   3. cache_get_many / cache_delete_many / cache_epoch_bump primitives (+ public wrappers)
--   4. versioned cache epoch on public.profiles with bump triggers
--   5. single-RPC read aggregation: list_candidate_submissions / list_outside_jobs
--   6. trigram search indexes on public.outside_jobs
--   7. RLS predicate wrapping: bare auth.uid() -> (SELECT auth.uid())
--   8. verified redundant index drops on public.rtr_documents / public.job_submissions
--
-- Additive and re-runnable (CREATE ... IF NOT EXISTS / CREATE OR REPLACE / guarded DO blocks).
-- Never edits previously applied migrations.
--
-- NOTE for whoever applies this: the index drops at the end were chosen from the
-- baseline schema. Re-verify them in production with
--   SELECT relname, indexrelname, idx_scan FROM pg_stat_user_indexes
--   WHERE relname IN ('rtr_documents', 'job_submissions')
-- before applying, and drop any entry that shows real scan traffic.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Prefix invalidation without a sequential scan
-- ---------------------------------------------------------------------------
-- app_private.cache_delete_prefix filters with `cache_key LIKE p_prefix || '%'`.
-- The default collation on the primary key cannot serve LIKE, so this add
-- text_pattern_ops index turns prefix invalidation into an index scan.

CREATE INDEX IF NOT EXISTS request_cache_key_pattern_idx
  ON app_private.request_cache (cache_key text_pattern_ops);

-- ---------------------------------------------------------------------------
-- 2. cache_get: one statement instead of two on a miss
-- ---------------------------------------------------------------------------
-- Data-modifying CTE: the DELETE always runs (cheap primary-key probe, no row
-- lock unless the row is actually expired) and the SELECT reads the snapshot
-- filtered to live rows. A miss therefore costs one round-trip / one statement.

CREATE OR REPLACE FUNCTION app_private.cache_get(p_key text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  WITH expired AS (
    DELETE FROM app_private.request_cache
    WHERE cache_key = p_key
      AND expires_at <= now()
    RETURNING 1
  )
  SELECT c.value
  FROM app_private.request_cache c
  WHERE c.cache_key = p_key
    AND c.expires_at > now();
$$;

-- ---------------------------------------------------------------------------
-- 3. Batched cache reads and deletes
-- ---------------------------------------------------------------------------

-- One hop for a bundle of independent keys. Live rows only; expired rows are
-- left to cache_get / cache_purge_expired, so this never writes.
CREATE OR REPLACE FUNCTION app_private.cache_get_many(p_keys text[])
RETURNS TABLE (cache_key text, value jsonb)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT c.cache_key, c.value
  FROM app_private.request_cache c
  WHERE c.cache_key = ANY (p_keys)
    AND c.expires_at > now();
$$;

-- One hop to invalidate several keys after a profile write.
CREATE OR REPLACE FUNCTION app_private.cache_delete_many(p_keys text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF p_keys IS NULL OR array_length(p_keys, 1) IS NULL THEN
    RETURN 0;
  END IF;

  DELETE FROM app_private.request_cache
  WHERE cache_key = ANY (p_keys);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Atomic cache epoch bump for one user.
--
-- The plan sketched INSERT ... ON CONFLICT DO UPDATE, but public.profiles has
-- NOT NULL columns without defaults and a BEFORE INSERT guard trigger
-- (public.guard_profile_privileges) that rejects inserting staff profiles from
-- a non-service session. Since the epoch bump must never fabricate a profile
-- row and must never break an existing write, the bump is a single atomic
-- UPDATE ... RETURNING instead: it bumps the live row and returns NULL when the
-- profile does not exist.
CREATE OR REPLACE FUNCTION app_private.cache_epoch_bump(p_user_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_version bigint;
BEGIN
  UPDATE public.profiles
  SET cache_version = cache_version + 1
  WHERE id = p_user_id
  RETURNING cache_version INTO v_version;
  RETURN v_version;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Public service-role-only wrappers (PostgREST exposes only `public`)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cache_get_many(p_keys text[])
RETURNS TABLE (cache_key text, value jsonb)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT m.cache_key, m.value
  FROM app_private.cache_get_many(p_keys) AS m;
$$;

CREATE OR REPLACE FUNCTION public.cache_delete_many(p_keys text[])
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_delete_many(p_keys);
$$;

-- App code can also bump explicitly after a write that bypasses the triggers
-- below (for example a bulk backfill or a direct candidates update made with
-- triggers disabled): `db.rpc('cache_epoch_bump', { p_user_id })`.
CREATE OR REPLACE FUNCTION public.cache_epoch_bump(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_epoch_bump(p_user_id);
$$;

REVOKE ALL ON FUNCTION app_private.cache_get_many(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_delete_many(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_epoch_bump(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.cache_get_many(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_delete_many(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_epoch_bump(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.cache_get_many(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cache_delete_many(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cache_epoch_bump(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cache_get_many(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cache_delete_many(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cache_epoch_bump(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Versioned cache epoch
-- ---------------------------------------------------------------------------
-- Cache keys become `{name}:u{userId}:v{cache_version}`. One row update bumps
-- the epoch for every cached bundle of that user, replacing a fan-out of 12
-- delete RPCs.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS cache_version bigint NOT NULL DEFAULT 0;

-- Trigger function: bumps the owning profile's cache_version after any write
-- to a table that feeds a cached bundle.
--
-- Owner columns (verified against 20261202160728_live_schema_baseline.sql):
--   public.profiles                 -> id       (the profile row itself)
--   public.candidates               -> user_id  (nullable; NULL owner is ignored)
--   public.screening_answers        -> user_id
--   public.screening_answer_bank    -> user_id
--   public.experience_atoms         -> user_id
--   public.experience_employments   -> user_id
--   public.demographic_preferences  -> user_id
--   public.user_profiles            -> user_id
-- None of these tables needs a candidate_id lookup: every one carries its owner
-- column directly. When a row has no owner (NULL user_id) the trigger does
-- nothing, so existing writes are never blocked.
--
-- Side effect worth knowing: public.profiles has a BEFORE UPDATE trigger
-- (public.handle_updated_at) that stamps updated_at on every update, so a
-- profiles.updated_at value also advances when the epoch bumps.
CREATE OR REPLACE FUNCTION app_private.bump_cache_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_new_owner uuid;
  v_old_owner uuid;
BEGIN
  -- Recursion guard for public.profiles: the bump itself updates profiles, and
  -- that nested update must stop here. Split into nested IFs on purpose so NEW
  -- / OLD fields are only referenced for the table that actually fired.
  IF TG_TABLE_NAME = 'profiles' AND TG_OP = 'UPDATE' THEN
    IF NEW.cache_version IS DISTINCT FROM OLD.cache_version THEN
      RETURN NULL;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_new_owner := NULL;
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    v_new_owner := NEW.id;
  ELSE
    v_new_owner := NEW.user_id;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_old_owner := NULL;
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    v_old_owner := OLD.id;
  ELSE
    v_old_owner := OLD.user_id;
  END IF;

  IF v_new_owner IS NOT NULL THEN
    PERFORM app_private.cache_epoch_bump(v_new_owner);
  END IF;

  -- Ownership transfer on candidates: the previous owner's cached bundles are
  -- stale too.
  IF v_old_owner IS NOT NULL AND v_old_owner IS DISTINCT FROM v_new_owner THEN
    PERFORM app_private.cache_epoch_bump(v_old_owner);
  END IF;

  RETURN NULL;
END;
$$;

-- Trigger functions are never called directly; keep them off the API roles.
REVOKE ALL ON FUNCTION app_private.bump_cache_version() FROM PUBLIC, anon, authenticated;

-- One trigger per bundle-feeding table. DROP + CREATE keeps the migration
-- re-runnable; the to_regclass guard keeps it safe on partial schemas.
DO $do$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'candidates',
    'profiles',
    'screening_answers',
    'screening_answer_bank',
    'experience_atoms',
    'experience_employments',
    'demographic_preferences',
    'user_profiles'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL THEN
      EXECUTE format(
        'DROP TRIGGER IF EXISTS %I ON public.%I',
        'trg_' || v_table || '_cache_version',
        v_table
      );
      EXECUTE format(
        'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_private.bump_cache_version()',
        'trg_' || v_table || '_cache_version',
        v_table
      );
    END IF;
  END LOOP;
END;
$do$;

-- ---------------------------------------------------------------------------
-- 6. Single-RPC read aggregation (keyset pagination, caller ownership in SQL)
-- ---------------------------------------------------------------------------

-- Replaces the multi-query GET /api/submissions merge:
--   candidates lookup + job_submissions select(*) + outside_jobs select + JS merge.
--
-- Ownership mirrors the route's candidate resolution: candidates.user_id =
-- p_actor OR candidates email matches the actor's profile email (case- and
-- whitespace-insensitive, matching public.candidate_actor_can_access and the
-- idx_candidates_email_lower index). The actor profile must exist.
-- Row shape matches the existing GET /api/submissions payload exactly (the
-- dashboard searches notes, exports rtr_document and edits notes inline), so
-- the list RPC returns notes, applied_resume and rtr_document too. Trimming
-- those blobs out of the list would need a detail fetch in the client first.
-- Ordering: submission_date DESC, created_at DESC, id DESC. Cursor tuple is
-- strict: pass all three cursor values or none.
CREATE OR REPLACE FUNCTION public.list_candidate_submissions(
  p_actor uuid,
  p_candidate_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 200,
  p_cursor_date date DEFAULT NULL,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(LEAST(COALESCE(p_limit, 200), 500), 1);
  v_items jsonb := '[]'::jsonb;
  v_has_more boolean := false;
BEGIN
  IF p_actor IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'hasMore', false);
  END IF;

  WITH actor AS (
    SELECT p.id AS user_id, lower(btrim(COALESCE(p.email, ''))) AS email
    FROM public.profiles p
    WHERE p.id = p_actor
  ),
  owned AS (
    SELECT c.id, c.full_name, c.email, c.phone, c.visa_status, c.target_job_titles,
           c.primary_skills, c.current_city, c.current_state
    FROM public.candidates c
    JOIN actor a ON c.user_id = a.user_id
    UNION
    SELECT c.id, c.full_name, c.email, c.phone, c.visa_status, c.target_job_titles,
           c.primary_skills, c.current_city, c.current_state
    FROM public.candidates c
    JOIN actor a ON a.email <> '' AND lower(btrim(COALESCE(c.email, ''))) = a.email
  ),
  portal AS (
    SELECT
      js.submission_date,
      js.created_at,
      js.id,
      jsonb_build_object(
        'id', js.id,
        'candidate_id', js.candidate_id,
        'candidate', jsonb_build_object(
          'id', o.id,
          'full_name', o.full_name,
          'email', o.email,
          'phone', o.phone,
          'visa_status', o.visa_status,
          'target_job_titles', o.target_job_titles,
          'primary_skills', o.primary_skills,
          'current_city', o.current_city,
          'current_state', o.current_state
        ),
        'company_name', js.company_name,
        'job_title', js.job_title,
        'job_url', js.job_url,
        'portal_source', js.portal_source,
        'job_location', js.job_location,
        'status', js.status::text,
        'capture_status', js.capture_status,
        'submission_date', js.submission_date,
        'vendor_company', js.vendor_company,
        'vendor_contact_name', js.vendor_contact_name,
        'vendor_contact_email', js.vendor_contact_email,
        'vendor_contact_phone', js.vendor_contact_phone,
        'submitted_rate', js.submitted_rate,
        'client_pay_rate', js.client_pay_rate,
        'notes', js.notes,
        'applied_resume', js.applied_resume,
        'rtr_document', js.rtr_document,
        'duplicate_flag', js.duplicate_flag,
        'job_id', js.job_id,
        'interview_time', js.interview_time,
        'interview_mode', js.interview_mode,
        'interview_meeting_link', js.interview_meeting_link,
        'source_type', js.source_type,
        'created_at', js.created_at,
        'updated_at', js.updated_at
      ) AS item
    FROM public.job_submissions js
    JOIN owned o ON o.id = js.candidate_id
    WHERE p_candidate_id IS NULL OR js.candidate_id = p_candidate_id
  ),
  outside AS (
    SELECT
      COALESCE((oj.applied_at AT TIME ZONE 'UTC')::date, CURRENT_DATE) AS submission_date,
      oj.created_at,
      oj.id,
      jsonb_build_object(
        'id', oj.id,
        'candidate_id', oj.candidate_id,
        'candidate', jsonb_build_object(
          'id', o.id,
          'full_name', o.full_name,
          'email', o.email,
          'phone', o.phone,
          'visa_status', o.visa_status,
          'target_job_titles', o.target_job_titles,
          'primary_skills', o.primary_skills,
          'current_city', o.current_city,
          'current_state', o.current_state
        ),
        'company_name', oj.company,
        'job_title', oj.title,
        'job_url', oj.job_url,
        'portal_source', oj.portal_source,
        'job_location', oj.location,
        'status', 'Applied',
        'capture_status', 'submitted',
        'submission_date', COALESCE((oj.applied_at AT TIME ZONE 'UTC')::date, CURRENT_DATE),
        'employment_type', COALESCE(oj.employment_type, 'Full-time'),
        'applied_resume', oj.applied_resume,
        'vendor_company', NULL,
        'vendor_contact_name', NULL,
        'vendor_contact_email', NULL,
        'vendor_contact_phone', NULL,
        'submitted_rate', NULL,
        'client_pay_rate', NULL,
        'duplicate_flag', false,
        'job_id', NULL,
        'interview_time', NULL,
        'interview_mode', NULL,
        'interview_meeting_link', NULL,
        'source_type', 'extension',
        'created_at', oj.created_at,
        'updated_at', oj.updated_at
      ) AS item
    FROM public.outside_jobs oj
    JOIN owned o ON o.id = oj.candidate_id
    WHERE oj.status = 'Applied'
      AND (p_candidate_id IS NULL OR oj.candidate_id = p_candidate_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.job_submissions js2
        WHERE js2.id = oj.submission_id
      )
  ),
  combined AS (
    SELECT submission_date, created_at, id, item FROM portal
    UNION ALL
    SELECT submission_date, created_at, id, item FROM outside
  ),
  page_rows AS (
    SELECT
      row_number() OVER (
        ORDER BY submission_date DESC, created_at DESC, id DESC
      ) AS rn,
      item
    FROM combined
    WHERE p_cursor_date IS NULL
       OR p_cursor_created_at IS NULL
       OR p_cursor_id IS NULL
       OR (submission_date, created_at, id) < (p_cursor_date, p_cursor_created_at, p_cursor_id)
    ORDER BY submission_date DESC, created_at DESC, id DESC
    LIMIT v_limit + 1
  )
  SELECT
    COALESCE(
      jsonb_agg(page_rows.item ORDER BY page_rows.rn) FILTER (WHERE page_rows.rn <= v_limit),
      '[]'::jsonb
    ),
    COALESCE(bool_or(page_rows.rn > v_limit), false)
  INTO v_items, v_has_more
  FROM page_rows;

  RETURN jsonb_build_object('items', v_items, 'hasMore', v_has_more);
END;
$$;

-- Replaces the GET /api/outside-jobs query: candidate lookup + select(*) with a
-- candidate join and unindexed ILIKE across four text columns.
--
-- Ownership matches today's route: capture_owner_id = p_actor, plus legacy
-- captures with capture_owner_id IS NULL whose candidate belongs to the actor
-- (candidates.user_id = p_actor, the same single-candidate lookup the route
-- performs). Explicit column list plus the embedded candidate summary; search
-- terms are wildcard-escaped before ILIKE so `%` and `_` are literal.
-- Ordering: created_at DESC, id DESC. Cursor tuple is strict.
CREATE OR REPLACE FUNCTION public.list_outside_jobs(
  p_actor uuid,
  p_candidate_id uuid DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 200,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(LEAST(COALESCE(p_limit, 200), 500), 1);
  v_term text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_pattern text;
  v_items jsonb := '[]'::jsonb;
  v_has_more boolean := false;
BEGIN
  IF p_actor IS NULL THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'hasMore', false);
  END IF;

  IF v_term IS NOT NULL THEN
    v_pattern := '%'
      || replace(replace(replace(v_term, '\', '\\'), '%', '\%'), '_', '\_')
      || '%';
  END IF;

  WITH owned AS (
    SELECT c.id FROM public.candidates c WHERE c.user_id = p_actor
  ),
  page_rows AS (
    SELECT
      row_number() OVER (ORDER BY oj.created_at DESC, oj.id DESC) AS rn,
      jsonb_build_object(
        'id', oj.id,
        'candidate_id', oj.candidate_id,
        'submission_id', oj.submission_id,
        'title', oj.title,
        'company', oj.company,
        'job_url', oj.job_url,
        'portal_source', oj.portal_source,
        'location', oj.location,
        'status', oj.status,
        'applied_at', oj.applied_at,
        'employment_type', oj.employment_type,
        'applied_resume', oj.applied_resume,
        'created_at', oj.created_at,
        'updated_at', oj.updated_at,
        'candidate', jsonb_build_object(
          'id', c.id,
          'full_name', c.full_name,
          'email', c.email,
          'current_city', c.current_city
        )
      ) AS item
    FROM public.outside_jobs oj
    LEFT JOIN public.candidates c ON c.id = oj.candidate_id
    WHERE (
        oj.capture_owner_id = p_actor
        OR (oj.capture_owner_id IS NULL AND oj.candidate_id IN (SELECT id FROM owned))
      )
      AND (p_candidate_id IS NULL OR oj.candidate_id = p_candidate_id)
      AND (
        v_pattern IS NULL
        OR oj.company ILIKE v_pattern
        OR oj.title ILIKE v_pattern
        OR oj.portal_source ILIKE v_pattern
        OR oj.location ILIKE v_pattern
      )
      AND (
        p_cursor_created_at IS NULL
        OR p_cursor_id IS NULL
        OR (oj.created_at, oj.id) < (p_cursor_created_at, p_cursor_id)
      )
    ORDER BY oj.created_at DESC, oj.id DESC
    LIMIT v_limit + 1
  )
  SELECT
    COALESCE(
      jsonb_agg(page_rows.item ORDER BY page_rows.rn) FILTER (WHERE page_rows.rn <= v_limit),
      '[]'::jsonb
    ),
    COALESCE(bool_or(page_rows.rn > v_limit), false)
  INTO v_items, v_has_more
  FROM page_rows;

  RETURN jsonb_build_object('items', v_items, 'hasMore', v_has_more);
END;
$$;

REVOKE ALL ON FUNCTION public.list_candidate_submissions(uuid, uuid, integer, date, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_outside_jobs(uuid, uuid, text, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.list_candidate_submissions(uuid, uuid, integer, date, timestamptz, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.list_outside_jobs(uuid, uuid, text, integer, timestamptz, uuid)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Trigram search indexes for public.outside_jobs
-- ---------------------------------------------------------------------------
-- The pg_trgm extension is already installed in the `extensions` schema on
-- Supabase, but the opclass is resolved from the extension's actual schema so
-- the migration also works where pg_trgm lives in `public`.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $do$
DECLARE
  v_trgm_schema text;
  v_index record;
BEGIN
  SELECT n.nspname INTO v_trgm_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF v_trgm_schema IS NULL THEN
    RAISE NOTICE 'pg_trgm unavailable; skipping outside_jobs trigram indexes';
    RETURN;
  END IF;

  FOR v_index IN
    SELECT t.index_name, t.column_name
    FROM (VALUES
      ('outside_jobs_company_trgm_idx', 'company'),
      ('outside_jobs_title_trgm_idx', 'title'),
      ('outside_jobs_portal_source_trgm_idx', 'portal_source'),
      ('outside_jobs_location_trgm_idx', 'location')
    ) AS t(index_name, column_name)
  LOOP
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.outside_jobs USING gin (%I %I.gin_trgm_ops)',
      v_index.index_name,
      v_index.column_name,
      v_trgm_schema
    );
  END LOOP;
END;
$do$;

-- ---------------------------------------------------------------------------
-- 8. RLS predicate wrapping: bare auth.uid() -> (SELECT auth.uid())
-- ---------------------------------------------------------------------------
-- One-time statement-level evaluation optimization. A bare auth.uid() in a
-- policy becomes an InitPlan that Postgres may evaluate per row; wrapping it
-- as (SELECT auth.uid()) lets the planner hoist it once per statement. The
-- semantics are identical, so only the auth.uid() token is rewritten and
-- everything else in the expression is preserved byte for byte.
--
-- app_private.can_read_candidate_application(candidate_id) is deliberately NOT
-- wrapped here: it is correlated on candidate_id, so a subselect around it
-- would still be evaluated per row and would not become a statement-level
-- InitPlan. Leaving it untouched avoids churn with zero measurable gain.
--
-- Policies already in the wrapped form `( SELECT auth.uid() ...)` are skipped
-- via the negative lookbehind, so re-running is a no-op. Each ALTER is wrapped
-- in its own exception block: a skipped rewrite only costs a per-row check and
-- must never fail the migration.

DO $do$
DECLARE
  v_policy record;
  v_qual text;
  v_check text;
  v_changed boolean;
BEGIN
  FOR v_policy IN
    SELECT p.schemaname, p.tablename, p.policyname, p.qual, p.with_check
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND (
        (p.qual IS NOT NULL AND p.qual ~* '(?<!SELECT )auth\.uid\(\)')
        OR (p.with_check IS NOT NULL AND p.with_check ~* '(?<!SELECT )auth\.uid\(\)')
      )
  LOOP
    v_changed := false;
    v_qual := v_policy.qual;
    v_check := v_policy.with_check;

    IF v_qual IS NOT NULL THEN
      v_qual := regexp_replace(v_qual, '(?<!SELECT )auth\.uid\(\)', '( SELECT auth.uid())', 'gi');
      IF v_qual IS DISTINCT FROM v_policy.qual THEN
        v_changed := true;
      END IF;
    END IF;

    IF v_check IS NOT NULL THEN
      v_check := regexp_replace(v_check, '(?<!SELECT )auth\.uid\(\)', '( SELECT auth.uid())', 'gi');
      IF v_check IS DISTINCT FROM v_policy.with_check THEN
        v_changed := true;
      END IF;
    END IF;

    IF NOT v_changed THEN
      CONTINUE;
    END IF;

    BEGIN
      EXECUTE format(
        'ALTER POLICY %I ON %I.%I%s%s',
        v_policy.policyname,
        v_policy.schemaname,
        v_policy.tablename,
        CASE
          WHEN v_qual IS NOT NULL THEN ' USING (' || v_qual || ')'
          ELSE ''
        END,
        CASE
          WHEN v_check IS NOT NULL THEN ' WITH CHECK (' || v_check || ')'
          ELSE ''
        END
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'RLS auth.uid() wrapping skipped for %.% policy %: %',
        v_policy.schemaname, v_policy.tablename, v_policy.policyname, SQLERRM;
    END;
  END LOOP;
END;
$do$;

-- ---------------------------------------------------------------------------
-- 9. Redundant index drops (verified left-prefix duplicates only)
-- ---------------------------------------------------------------------------
-- Chosen from 20261202160728_live_schema_baseline.sql:
--   public.rtr_documents
--     submission_id duplicates: idx_rtr_documents_submission,
--       idx_rtr_documents_submission_id (kept), idx_rtr_submission_id (partial)
--     candidate_id duplicates: idx_rtr_documents_candidate,
--       idx_rtr_documents_candidate_id (kept), idx_rtr_candidate_date
--       (candidate_id, created_at DESC) (kept)
--   public.job_submissions
--     idx_job_submissions_candidate_id (candidate_id) and
--     idx_job_submissions_candidate_date (candidate_id, submission_date DESC)
--     are both left prefixes of idx_job_submissions_candidate_feed
--     (candidate_id, submission_date DESC, created_at DESC)
--
-- Re-verify with pg_stat_user_indexes.idx_scan in production before applying.
-- Every drop is guarded on the covering index still existing, so the migration
-- is safe on any environment.

DO $do$
BEGIN
  IF to_regclass('public.idx_rtr_documents_submission') IS NOT NULL
     AND to_regclass('public.idx_rtr_documents_submission_id') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_rtr_documents_submission;
  END IF;

  IF to_regclass('public.idx_rtr_submission_id') IS NOT NULL
     AND to_regclass('public.idx_rtr_documents_submission_id') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_rtr_submission_id;
  END IF;

  IF to_regclass('public.idx_rtr_documents_candidate') IS NOT NULL
     AND to_regclass('public.idx_rtr_documents_candidate_id') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_rtr_documents_candidate;
  END IF;

  IF to_regclass('public.idx_job_submissions_candidate_id') IS NOT NULL
     AND to_regclass('public.idx_job_submissions_candidate_feed') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_job_submissions_candidate_id;
  END IF;

  IF to_regclass('public.idx_job_submissions_candidate_date') IS NOT NULL
     AND to_regclass('public.idx_job_submissions_candidate_feed') IS NOT NULL THEN
    DROP INDEX IF EXISTS public.idx_job_submissions_candidate_date;
  END IF;
END;
$do$;

COMMIT;
