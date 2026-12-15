-- Recruiter Contact Discovery & Email Outreach infrastructure
-- Adds workspace access licensing, outreach jobs, recruiter contacts,
-- job-contact associations, persistent discovery queue, provider credit ledger,
-- per-user outreach message history, suppression list, atomic credit RPCs,
-- RLS policies, and Realtime publications.

-- 1. Extend background_tasks.kind check constraint for contact_discovery and existing embedding kinds
ALTER TABLE public.background_tasks
  DROP CONSTRAINT IF EXISTS background_tasks_kind_check;

ALTER TABLE public.background_tasks
  ADD CONSTRAINT background_tasks_kind_check CHECK (
    kind = ANY (
      ARRAY[
        'resume_extract'::text,
        'source_sync'::text,
        'candidate_match'::text,
        'packet_generate'::text,
        'resume_tailor'::text,
        'application_answers'::text,
        'embed_answer_bank'::text,
        'embed_experience_atom'::text,
        'contact_discovery'::text
      ]
    )
  );

-- 2. Workspace access & Prospeo licensing table
CREATE TABLE IF NOT EXISTS public.workspace_access (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  access_tier text NOT NULL DEFAULT 'external'
    CHECK (access_tier IN ('admin', 'internal', 'contractor', 'external')),
  prospeo_licensed boolean NOT NULL DEFAULT false,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.workspace_access ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.workspace_access FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.workspace_access TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_access TO service_role;

DROP POLICY IF EXISTS "workspace_access_select_own" ON public.workspace_access;
CREATE POLICY "workspace_access_select_own"
  ON public.workspace_access
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.can_access_prospeo_contacts(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.workspace_access wa
    WHERE wa.user_id = p_user_id
      AND wa.access_tier IN ('admin', 'internal', 'contractor')
      AND wa.prospeo_licensed = true
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_prospeo_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_prospeo_contacts(uuid) TO authenticated, service_role;

-- 3. Canonical registered jobs for outreach & discovery
CREATE TABLE IF NOT EXISTS public.outreach_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  canonical_job_key text NOT NULL,
  job_slug text NOT NULL,
  external_id text,
  title text NOT NULL,
  company_name text,
  company_slug text,
  company_domain text,
  department text,
  location text,
  job_url text,
  apply_url text,
  description_excerpt text,
  discovery_status text NOT NULL DEFAULT 'pending'
    CHECK (
      discovery_status IN (
        'pending',
        'discovering',
        'contacts_available',
        'no_contact_found',
        'quota_exhausted',
        'failed'
      )
    ),
  discovery_error text,
  last_discovered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outreach_jobs_owner_canonical_unique UNIQUE (workspace_owner_id, canonical_job_key)
);

CREATE INDEX IF NOT EXISTS outreach_jobs_owner_slug_idx
  ON public.outreach_jobs (workspace_owner_id, job_slug);

CREATE INDEX IF NOT EXISTS outreach_jobs_owner_status_idx
  ON public.outreach_jobs (workspace_owner_id, discovery_status, updated_at DESC);

ALTER TABLE public.outreach_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.outreach_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.outreach_jobs TO authenticated, service_role;

DROP POLICY IF EXISTS "outreach_jobs_own_all" ON public.outreach_jobs;
CREATE POLICY "outreach_jobs_own_all"
  ON public.outreach_jobs
  FOR ALL
  TO authenticated
  USING (auth.uid() = workspace_owner_id)
  WITH CHECK (auth.uid() = workspace_owner_id);

-- 4. Recruiter contacts (with license policy, verification status, and retention TTL)
CREATE TABLE IF NOT EXISTS public.recruiter_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'internal',
  provider_person_id text,
  full_name text,
  first_name text,
  last_name text,
  job_title text,
  headline text,
  company_name text,
  company_domain text,
  location text,
  linkedin_url text,
  email text,
  verification_status text NOT NULL DEFAULT 'unknown'
    CHECK (verification_status IN ('verified', 'unverified', 'catch_all', 'unknown')),
  discovery_source text NOT NULL
    CHECK (
      discovery_source IN (
        'prospeo',
        'freehire',
        'job_record',
        'job_description',
        'company_website',
        'manual'
      )
    ),
  relevance_classification text NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (
      relevance_classification IN (
        'JOB_SPECIFIC',
        'DEPARTMENT_RECRUITER',
        'COMPANY_RECRUITER',
        'GENERAL_RECRUITMENT',
        'UNVERIFIED'
      )
    ),
  license_policy text NOT NULL DEFAULT 'public_posting'
    CHECK (license_policy IN ('prospeo_restricted', 'public_posting', 'user_entered')),
  discovered_at timestamptz NOT NULL DEFAULT now(),
  last_verified_at timestamptz,
  retention_expires_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS recruiter_contacts_owner_email_unique
  ON public.recruiter_contacts (workspace_owner_id, lower(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS recruiter_contacts_owner_provider_person_unique
  ON public.recruiter_contacts (workspace_owner_id, provider, provider_person_id)
  WHERE provider_person_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS recruiter_contacts_owner_domain_idx
  ON public.recruiter_contacts (workspace_owner_id, lower(company_domain));

CREATE INDEX IF NOT EXISTS recruiter_contacts_retention_idx
  ON public.recruiter_contacts (retention_expires_at)
  WHERE retention_expires_at IS NOT NULL;

ALTER TABLE public.recruiter_contacts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.recruiter_contacts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recruiter_contacts TO authenticated, service_role;

DROP POLICY IF EXISTS "recruiter_contacts_select_authorized" ON public.recruiter_contacts;
CREATE POLICY "recruiter_contacts_select_authorized"
  ON public.recruiter_contacts
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = workspace_owner_id
    AND (
      license_policy <> 'prospeo_restricted'
      OR public.can_access_prospeo_contacts(auth.uid())
    )
  );

DROP POLICY IF EXISTS "recruiter_contacts_insert_own_user_entered" ON public.recruiter_contacts;
CREATE POLICY "recruiter_contacts_insert_own_user_entered"
  ON public.recruiter_contacts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = workspace_owner_id
    AND license_policy = 'user_entered'
  );

DROP POLICY IF EXISTS "recruiter_contacts_update_own" ON public.recruiter_contacts;
CREATE POLICY "recruiter_contacts_update_own"
  ON public.recruiter_contacts
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = workspace_owner_id)
  WITH CHECK (
    auth.uid() = workspace_owner_id
    AND (
      license_policy <> 'prospeo_restricted'
      OR public.can_access_prospeo_contacts(auth.uid())
    )
  );

DROP POLICY IF EXISTS "recruiter_contacts_delete_own" ON public.recruiter_contacts;
CREATE POLICY "recruiter_contacts_delete_own"
  ON public.recruiter_contacts
  FOR DELETE
  TO authenticated
  USING (auth.uid() = workspace_owner_id);

-- 5. Job-to-recruiter-contact associations
CREATE TABLE IF NOT EXISTS public.job_recruiter_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  outreach_job_id uuid NOT NULL REFERENCES public.outreach_jobs(id) ON DELETE CASCADE,
  job_slug text NOT NULL,
  recruiter_contact_id uuid NOT NULL REFERENCES public.recruiter_contacts(id) ON DELETE CASCADE,
  relevance_classification text NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (
      relevance_classification IN (
        'JOB_SPECIFIC',
        'DEPARTMENT_RECRUITER',
        'COMPANY_RECRUITER',
        'GENERAL_RECRUITMENT',
        'UNVERIFIED'
      )
    ),
  relevance_score integer NOT NULL DEFAULT 0,
  relevance_reason text,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_recruiter_contacts_unique UNIQUE (workspace_owner_id, job_slug, recruiter_contact_id)
);

CREATE INDEX IF NOT EXISTS job_recruiter_contacts_owner_job_idx
  ON public.job_recruiter_contacts (workspace_owner_id, job_slug, relevance_score DESC);

ALTER TABLE public.job_recruiter_contacts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.job_recruiter_contacts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_recruiter_contacts TO authenticated, service_role;

DROP POLICY IF EXISTS "job_recruiter_contacts_select_authorized" ON public.job_recruiter_contacts;
CREATE POLICY "job_recruiter_contacts_select_authorized"
  ON public.job_recruiter_contacts
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = workspace_owner_id
    AND EXISTS (
      SELECT 1
      FROM public.recruiter_contacts rc
      WHERE rc.id = recruiter_contact_id
    )
  );

-- 6. Persistent contact discovery queue
CREATE TABLE IF NOT EXISTS public.contact_discovery_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  outreach_job_id uuid NOT NULL REFERENCES public.outreach_jobs(id) ON DELETE CASCADE,
  canonical_job_key text NOT NULL,
  job_slug text NOT NULL,
  background_task_id uuid REFERENCES public.background_tasks(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (
      status IN (
        'pending',
        'processing',
        'completed',
        'no_contact_found',
        'quota_exhausted',
        'failed',
        'skipped'
      )
    ),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  next_retry_at timestamptz,
  locked_by text,
  locked_until timestamptz,
  last_error text,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_discovery_queue_unique UNIQUE (workspace_owner_id, canonical_job_key)
);

CREATE INDEX IF NOT EXISTS contact_discovery_queue_status_idx
  ON public.contact_discovery_queue (workspace_owner_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS contact_discovery_queue_retry_idx
  ON public.contact_discovery_queue (status, next_retry_at)
  WHERE status IN ('pending', 'quota_exhausted');

ALTER TABLE public.contact_discovery_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.contact_discovery_queue FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.contact_discovery_queue TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contact_discovery_queue TO service_role;

DROP POLICY IF EXISTS "contact_discovery_queue_select_own" ON public.contact_discovery_queue;
CREATE POLICY "contact_discovery_queue_select_own"
  ON public.contact_discovery_queue
  FOR SELECT
  TO authenticated
  USING (auth.uid() = workspace_owner_id);

-- 7. Provider credit & request usage ledger (server-only)
CREATE TABLE IF NOT EXISTS public.contact_provider_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'prospeo',
  operation text NOT NULL CHECK (operation IN ('search', 'enrich', 'account_info')),
  workspace_owner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  job_slug text,
  idempotency_key text,
  credits_reserved integer NOT NULL DEFAULT 0 CHECK (credits_reserved >= 0),
  credits_charged integer NOT NULL DEFAULT 0 CHECK (credits_charged >= 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'committed', 'released', 'failed')),
  provider_error_code text,
  request_fingerprint text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS contact_provider_usage_idem_unique
  ON public.contact_provider_usage (provider, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS contact_provider_usage_period_idx
  ON public.contact_provider_usage (provider, operation, status, created_at DESC);

ALTER TABLE public.contact_provider_usage ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.contact_provider_usage FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contact_provider_usage TO service_role;

-- 8. Private cached provider account state
CREATE SCHEMA IF NOT EXISTS app_private;

CREATE TABLE IF NOT EXISTS app_private.prospeo_account_state (
  provider text PRIMARY KEY DEFAULT 'prospeo',
  current_plan text NOT NULL DEFAULT 'UNKNOWN',
  current_team_members integer NOT NULL DEFAULT 1,
  remaining_credits integer NOT NULL DEFAULT 0,
  used_credits integer NOT NULL DEFAULT 0,
  next_quota_renewal_days integer,
  next_quota_renewal_date timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app_private.prospeo_account_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.prospeo_account_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app_private.prospeo_account_state TO service_role;

-- 9. Per-user email outreach history & tracking
CREATE TABLE IF NOT EXISTS public.recruiter_outreach_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  outreach_job_id uuid REFERENCES public.outreach_jobs(id) ON DELETE SET NULL,
  job_slug text NOT NULL,
  job_title text NOT NULL,
  company_name text,
  recruiter_contact_id uuid REFERENCES public.recruiter_contacts(id) ON DELETE SET NULL,
  recipient_email text,
  recipient_name text,
  mailbox_email text,
  gmail_connection_id uuid REFERENCES public.email_connections(id) ON DELETE SET NULL,
  gmail_draft_id text,
  gmail_message_id text,
  gmail_thread_id text,
  subject text NOT NULL,
  body_text text NOT NULL,
  has_attachment boolean NOT NULL DEFAULT false,
  attachment_filename text,
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (
      status IN (
        'NOT_CONTACTED',
        'DRAFT',
        'READY_TO_SEND',
        'SENDING',
        'SENT',
        'REPLIED',
        'FAILED',
        'SUPPRESSED'
      )
    ),
  idempotency_key text,
  last_error text,
  sent_at timestamptz,
  replied_at timestamptz,
  reply_snippet text,
  reply_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS recruiter_outreach_messages_owner_idem_unique
  ON public.recruiter_outreach_messages (owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS recruiter_outreach_messages_owner_status_idx
  ON public.recruiter_outreach_messages (owner_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS recruiter_outreach_messages_owner_thread_idx
  ON public.recruiter_outreach_messages (owner_id, gmail_thread_id)
  WHERE gmail_thread_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS recruiter_outreach_messages_owner_job_idx
  ON public.recruiter_outreach_messages (owner_id, job_slug);

ALTER TABLE public.recruiter_outreach_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.recruiter_outreach_messages FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recruiter_outreach_messages TO authenticated, service_role;

DROP POLICY IF EXISTS "recruiter_outreach_messages_own_all" ON public.recruiter_outreach_messages;
CREATE POLICY "recruiter_outreach_messages_own_all"
  ON public.recruiter_outreach_messages
  FOR ALL
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 10. Per-user suppression / opt-out / bounce list
CREATE TABLE IF NOT EXISTS public.contact_suppression_list (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text NOT NULL,
  reason text NOT NULL
    CHECK (reason IN ('unsubscribed', 'bounced', 'blocked', 'manual_opt_out', 'spam_complaint')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS contact_suppression_list_owner_email_unique
  ON public.contact_suppression_list (owner_id, lower(email));

ALTER TABLE public.contact_suppression_list ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.contact_suppression_list FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contact_suppression_list TO authenticated, service_role;

DROP POLICY IF EXISTS "contact_suppression_list_own_all" ON public.contact_suppression_list;
CREATE POLICY "contact_suppression_list_own_all"
  ON public.contact_suppression_list
  FOR ALL
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

-- 11. Atomic credit reservation & reconciliation RPCs (service_role only)
CREATE OR REPLACE FUNCTION public.reserve_prospeo_credits(
  p_operation text,
  p_amount integer,
  p_monthly_limit integer,
  p_daily_limit integer,
  p_provider_remaining integer,
  p_workspace_owner_id uuid,
  p_job_slug text,
  p_idempotency_key text,
  p_fingerprint text DEFAULT NULL,
  p_provider_checked_at timestamptz DEFAULT NULL
)
RETURNS TABLE (
  allowed boolean,
  reservation_id uuid,
  reason text,
  monthly_used integer,
  daily_count integer,
  effective_remaining integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_existing public.contact_provider_usage%ROWTYPE;
  v_month_start timestamptz := date_trunc('month', now());
  v_day_start timestamptz := date_trunc('day', now());
  v_monthly_used integer := 0;
  v_daily_count integer := 0;
  v_provider_pending_used integer := 0;
  v_effective_remaining integer := 0;
  v_new_id uuid;
BEGIN
  IF p_operation NOT IN ('search', 'enrich') OR p_amount <= 0 THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_parameters'::text, 0, 0, 0;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('prospeo_credit_lock'));

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.contact_provider_usage
    WHERE provider = 'prospeo' AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        (v_existing.status IN ('reserved', 'committed')),
        v_existing.id,
        'idempotent_replay'::text,
        0,
        0,
        0;
      RETURN;
    END IF;
  END IF;

  SELECT COALESCE(
    SUM(
      CASE
        WHEN status = 'reserved' THEN credits_reserved
        WHEN status = 'committed' THEN credits_charged
        ELSE 0
      END
    ),
    0
  )::integer
  INTO v_monthly_used
  FROM public.contact_provider_usage
  WHERE provider = 'prospeo'
    AND created_at >= v_month_start
    AND status IN ('reserved', 'committed');

  SELECT COUNT(*)::integer
  INTO v_daily_count
  FROM public.contact_provider_usage
  WHERE provider = 'prospeo'
    AND operation = p_operation
    AND created_at >= v_day_start
    AND status IN ('reserved', 'committed');

  v_effective_remaining := GREATEST(p_monthly_limit - v_monthly_used, 0);
  IF p_provider_remaining IS NOT NULL THEN
    SELECT COALESCE(
      SUM(
        CASE
          WHEN status = 'reserved' THEN credits_reserved
          WHEN status = 'committed' AND (p_provider_checked_at IS NULL OR updated_at >= p_provider_checked_at) THEN credits_charged
          ELSE 0
        END
      ),
      0
    )::integer
    INTO v_provider_pending_used
    FROM public.contact_provider_usage
    WHERE provider = 'prospeo'
      AND status IN ('reserved', 'committed');

    v_effective_remaining := LEAST(
      v_effective_remaining,
      GREATEST(p_provider_remaining - v_provider_pending_used, 0)
    );
  END IF;

  IF v_daily_count >= p_daily_limit THEN
    RETURN QUERY SELECT
      false,
      NULL::uuid,
      'daily_limit_reached'::text,
      v_monthly_used,
      v_daily_count,
      v_effective_remaining;
    RETURN;
  END IF;

  IF v_effective_remaining < p_amount THEN
    RETURN QUERY SELECT
      false,
      NULL::uuid,
      'quota_exhausted'::text,
      v_monthly_used,
      v_daily_count,
      v_effective_remaining;
    RETURN;
  END IF;

  INSERT INTO public.contact_provider_usage (
    provider,
    operation,
    workspace_owner_id,
    job_slug,
    idempotency_key,
    credits_reserved,
    credits_charged,
    status,
    request_fingerprint
  )
  VALUES (
    'prospeo',
    p_operation,
    p_workspace_owner_id,
    p_job_slug,
    p_idempotency_key,
    p_amount,
    0,
    'reserved',
    p_fingerprint
  )
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT
    true,
    v_new_id,
    'reserved'::text,
    v_monthly_used + p_amount,
    v_daily_count + 1,
    v_effective_remaining - p_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_prospeo_credits(
  p_reservation_id uuid,
  p_actual_amount integer,
  p_status text,
  p_error_code text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
BEGIN
  IF p_status NOT IN ('committed', 'released', 'failed') THEN
    RAISE EXCEPTION 'Invalid reconciliation status: %', p_status;
  END IF;

  UPDATE public.contact_provider_usage
  SET credits_charged = GREATEST(COALESCE(p_actual_amount, 0), 0),
      status = p_status,
      provider_error_code = p_error_code,
      metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb),
      updated_at = now()
  WHERE id = p_reservation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_prospeo_account_state(
  p_plan text,
  p_team_members integer,
  p_remaining_credits integer,
  p_used_credits integer,
  p_renewal_days integer,
  p_renewal_date timestamptz,
  p_checked_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
BEGIN
  INSERT INTO app_private.prospeo_account_state (
    provider,
    current_plan,
    current_team_members,
    remaining_credits,
    used_credits,
    next_quota_renewal_days,
    next_quota_renewal_date,
    checked_at,
    updated_at
  )
  VALUES (
    'prospeo',
    COALESCE(p_plan, 'UNKNOWN'),
    GREATEST(COALESCE(p_team_members, 1), 1),
    GREATEST(COALESCE(p_remaining_credits, 0), 0),
    GREATEST(COALESCE(p_used_credits, 0), 0),
    p_renewal_days,
    p_renewal_date,
    COALESCE(p_checked_at, now()),
    now()
  )
  ON CONFLICT (provider) DO UPDATE
    SET current_plan = EXCLUDED.current_plan,
        current_team_members = EXCLUDED.current_team_members,
        remaining_credits = EXCLUDED.remaining_credits,
        used_credits = EXCLUDED.used_credits,
        next_quota_renewal_days = EXCLUDED.next_quota_renewal_days,
        next_quota_renewal_date = EXCLUDED.next_quota_renewal_date,
        checked_at = EXCLUDED.checked_at,
        updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.get_prospeo_account_state()
RETURNS TABLE (
  current_plan text,
  current_team_members integer,
  remaining_credits integer,
  used_credits integer,
  next_quota_renewal_days integer,
  next_quota_renewal_date timestamptz,
  checked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT
    current_plan,
    current_team_members,
    remaining_credits,
    used_credits,
    next_quota_renewal_days,
    next_quota_renewal_date,
    checked_at
  FROM app_private.prospeo_account_state
  WHERE provider = 'prospeo'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.purge_expired_recruiter_contacts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.recruiter_contacts
  WHERE retention_expires_at IS NOT NULL
    AND retention_expires_at <= now();
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_prospeo_credits(text, integer, integer, integer, integer, uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_prospeo_credits(uuid, integer, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_prospeo_account_state(text, integer, integer, integer, integer, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_prospeo_account_state() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_expired_recruiter_contacts() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_prospeo_credits(text, integer, integer, integer, integer, uuid, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_prospeo_credits(uuid, integer, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.upsert_prospeo_account_state(text, integer, integer, integer, integer, timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_prospeo_account_state() TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_recruiter_contacts() TO service_role;

-- 12. Periodic retention cleanup via pg_cron when available
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'purge-expired-recruiter-contacts',
      '19 3 * * *',
      $cron$ SELECT public.purge_expired_recruiter_contacts(); $cron$
    );
  END IF;
END;
$do$;

-- 13. Enable Supabase Realtime on outreach tables
DO $realtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE
        public.outreach_jobs,
        public.recruiter_contacts,
        public.job_recruiter_contacts,
        public.contact_discovery_queue,
        public.recruiter_outreach_messages;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END;
$realtime$;
