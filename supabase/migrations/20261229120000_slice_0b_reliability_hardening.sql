-- Slice 0B: SQL reliability and distributed systems correctness hardening.
--
-- Corrective, additive, idempotent migration layered on top of 2026122410*.
-- Never edits previously written migrations.
--
-- Covers:
--   1. AI provider circuit breaker: fix HALF_OPEN deadlock on expired probe
--      leases, atomic INSERT ... ON CONFLICT failure counting (no FOR UPDATE
--      missing-row race), immediate re-open on failed half-open probe, and
--      bounded cooldown/probe durations.
--   2. Dead-letter queue: add list_dead_letters() with deterministic keyset
--      pagination and indexes; make replay_dead_letter() deadlock-safe,
--      status-validated, and idempotent against concurrent replay; make
--      claim_task() record dead letters for expired-lease exhaustion; add
--      bounded exponential backoff with jitter to finish_task(); isolate
--      net.http_post errors and bump updated_at in cron_recover_stuck_background_tasks().
--   3. Transactional outbox: add lease_token column and fencing on
--      outbox_complete(), enforce attempts < 5 cap and expired-lease reaping in
--      outbox_claim_batch() / outbox_dispatch_pending(), add bounded jittered
--      backoff, and preserve query strings in outbox_dispatch_pending().
--   4. Canonical audit model: designate public.audit_log as canonical,
--      add source_event_id for idempotent backfill/mirroring from legacy
--      public.audit_events, enforce append-only immutability via trigger, and
--      validate p_metadata is a JSON object.
--   5. Security & least privilege: explicit search_path on all functions,
--      service_role-only grants on worker/queue/circuit/DLQ/audit write RPCs
--      (including revoking anon/authenticated from claim_task &
--      claim_specific_task), and locked-down audit table privileges.

BEGIN;

-- ===========================================================================
-- 1. AI provider circuit breaker
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.provider_circuit_check(
  p_user_id uuid,
  p_provider_id text,
  p_credential_id uuid DEFAULT NULL,
  p_probe_seconds integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_scope text := COALESCE(p_user_id::text, 'global')
    || ':' || p_provider_id
    || ':' || COALESCE(p_credential_id::text, '00000000-0000-0000-0000-000000000000');
  v_row public.ai_provider_health%ROWTYPE;
  v_probe_seconds integer := GREATEST(LEAST(COALESCE(p_probe_seconds, 10), 300), 1);
  v_probe_until timestamptz := now() + make_interval(secs => v_probe_seconds);
BEGIN
  IF p_provider_id IS NULL OR btrim(p_provider_id) = '' THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed');
  END IF;

  SELECT * INTO v_row FROM public.ai_provider_health WHERE scope_key = v_scope;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed');
  END IF;

  IF v_row.status <> 'cooldown' THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed', 'failures', v_row.consecutive_failures);
  END IF;

  IF v_row.cooldown_until IS NOT NULL AND v_row.cooldown_until > now() THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'state', 'open',
      'cooldown_until', v_row.cooldown_until,
      'failures', v_row.consecutive_failures
    );
  END IF;

  -- Cooldown or previous half-open probe lease has expired: atomically reserve
  -- exactly one probe lease. Removing the old `half_open IS NOT TRUE` guard
  -- prevents permanent deadlock when a probe crashes before recording outcome.
  UPDATE public.ai_provider_health
  SET half_open = true,
      cooldown_until = v_probe_until,
      updated_at = now()
  WHERE id = v_row.id
    AND status = 'cooldown'
    AND (cooldown_until IS NULL OR cooldown_until <= now())
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'half_open', 'failures', v_row.consecutive_failures);
  END IF;

  -- Re-read current state after losing the atomic race.
  SELECT * INTO v_row FROM public.ai_provider_health WHERE scope_key = v_scope;
  IF NOT FOUND OR v_row.status <> 'cooldown' THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed', 'failures', COALESCE(v_row.consecutive_failures, 0));
  END IF;

  RETURN jsonb_build_object(
    'allowed', false,
    'state', 'open',
    'cooldown_until', v_row.cooldown_until,
    'failures', v_row.consecutive_failures
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.provider_circuit_record(
  p_user_id uuid,
  p_provider_id text,
  p_credential_id uuid DEFAULT NULL,
  p_ok boolean DEFAULT true,
  p_error_code text DEFAULT NULL,
  p_cooldown_seconds integer DEFAULT 60,
  p_threshold integer DEFAULT 3
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.ai_provider_health%ROWTYPE;
  v_threshold integer := GREATEST(COALESCE(p_threshold, 3), 1);
  v_cooldown integer := GREATEST(LEAST(COALESCE(p_cooldown_seconds, 60), 3600), 0);
BEGIN
  IF p_provider_id IS NULL OR btrim(p_provider_id) = '' THEN
    RETURN jsonb_build_object('state', 'closed');
  END IF;

  IF p_ok THEN
    INSERT INTO public.ai_provider_health (
      user_id, provider_id, credential_id, status, consecutive_failures,
      cooldown_until, half_open, last_success_at, updated_at
    )
    VALUES (
      p_user_id, p_provider_id, p_credential_id, 'healthy', 0,
      NULL, false, now(), now()
    )
    ON CONFLICT (scope_key) DO UPDATE SET
      status = 'healthy',
      consecutive_failures = 0,
      cooldown_until = NULL,
      half_open = false,
      last_success_at = now(),
      updated_at = now()
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('state', 'closed', 'failures', 0);
  END IF;

  -- Single atomic upsert: avoids missing-row SELECT ... FOR UPDATE races and
  -- immediately re-opens cooldown when a half_open probe fails.
  INSERT INTO public.ai_provider_health (
    user_id, provider_id, credential_id, status, consecutive_failures,
    cooldown_until, half_open, last_error_code, last_failure_at, updated_at
  )
  VALUES (
    p_user_id, p_provider_id, p_credential_id,
    CASE WHEN 1 >= v_threshold THEN 'cooldown' ELSE 'degraded' END,
    1,
    CASE WHEN 1 >= v_threshold THEN now() + make_interval(secs => v_cooldown) END,
    false, p_error_code, now(), now()
  )
  ON CONFLICT (scope_key) DO UPDATE SET
    consecutive_failures = public.ai_provider_health.consecutive_failures + 1,
    status = CASE
      WHEN public.ai_provider_health.half_open IS TRUE
        OR public.ai_provider_health.consecutive_failures + 1 >= v_threshold
      THEN 'cooldown'
      ELSE 'degraded'
    END,
    cooldown_until = CASE
      WHEN public.ai_provider_health.half_open IS TRUE
        OR public.ai_provider_health.consecutive_failures + 1 >= v_threshold
      THEN now() + make_interval(secs => v_cooldown)
      ELSE NULL
    END,
    half_open = false,
    last_error_code = p_error_code,
    last_failure_at = now(),
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'state', CASE WHEN v_row.status = 'cooldown' THEN 'open' ELSE 'closed' END,
    'failures', v_row.consecutive_failures
  );
END;
$$;

-- ===========================================================================
-- 2. Dead-letter queue, task retries & lease recovery
-- ===========================================================================

CREATE INDEX IF NOT EXISTS task_dead_letters_failed_at_id_idx
  ON public.task_dead_letters (failed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS task_dead_letters_unreplayed_failed_at_idx
  ON public.task_dead_letters (failed_at DESC, id DESC)
  WHERE replayed_at IS NULL;

CREATE OR REPLACE FUNCTION public.list_dead_letters(
  p_limit integer DEFAULT 50,
  p_cursor_failed_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL,
  p_only_unreplayed boolean DEFAULT false
)
RETURNS SETOF public.task_dead_letters
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.*
  FROM public.task_dead_letters d
  WHERE (NOT COALESCE(p_only_unreplayed, false) OR d.replayed_at IS NULL)
    AND (
      p_cursor_failed_at IS NULL
      OR p_cursor_id IS NULL
      OR (d.failed_at, d.id) < (p_cursor_failed_at, p_cursor_id)
    )
  ORDER BY d.failed_at DESC, d.id DESC
  LIMIT GREATEST(LEAST(COALESCE(p_limit, 50), 200), 1);
$$;

-- Lock order matches finish_task / claim_task / cron_recover_stuck_background_tasks:
-- background_tasks FIRST, then task_dead_letters, to prevent lock-order deadlocks.
CREATE OR REPLACE FUNCTION public.replay_dead_letter(p_task_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_task public.background_tasks%ROWTYPE;
  v_dlq public.task_dead_letters%ROWTYPE;
BEGIN
  IF p_task_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_task
  FROM public.background_tasks
  WHERE id = p_task_id
  FOR UPDATE;

  IF NOT FOUND OR v_task.status <> 'failed' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_dlq
  FROM public.task_dead_letters
  WHERE task_id = p_task_id
  FOR UPDATE;

  IF NOT FOUND OR v_dlq.replayed_at IS NOT NULL THEN
    RETURN false;
  END IF;

  UPDATE public.background_tasks
  SET status = 'queued',
      attempts = 0,
      available_at = now(),
      lease_token = NULL,
      lease_until = NULL,
      error = NULL,
      result = NULL,
      updated_at = now()
  WHERE id = p_task_id
    AND status = 'failed';

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.task_dead_letters
  SET replayed_at = now()
  WHERE task_id = p_task_id
    AND replayed_at IS NULL;

  RETURN FOUND;
END;
$$;

-- Bounded exponential backoff with equal jitter: [base/2, base], capped at 300s.
CREATE OR REPLACE FUNCTION public.finish_task(p_task uuid, p_lease uuid, p_result jsonb, p_error text, p_transient boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_task public.background_tasks%ROWTYPE;
BEGIN
  PERFORM check_task_lease(p_task, p_lease);

  UPDATE public.background_tasks
  SET status = CASE WHEN p_error IS NULL THEN 'succeeded'
                    WHEN p_transient AND attempts < 3 THEN 'queued'
                    ELSE 'failed' END,
      result = p_result,
      error = p_error,
      available_at = CASE
        WHEN p_error IS NOT NULL AND p_transient AND attempts < 3 THEN
          now() + make_interval(
            secs => GREATEST(
              1,
              LEAST(
                300,
                floor((0.5 + 0.5 * random()) * LEAST(300, 30 * power(2, GREATEST(attempts - 1, 0))))::int
              )
            )
          )
        ELSE now()
      END,
      lease_until = NULL,
      lease_token = NULL,
      updated_at = now()
  WHERE id = p_task
  RETURNING * INTO v_task;

  IF v_task.status = 'failed' THEN
    INSERT INTO public.task_dead_letters (task_id, actor_id, kind, payload, error, attempts)
    VALUES (v_task.id, v_task.actor_id, v_task.kind, v_task.payload, v_task.error, v_task.attempts)
    ON CONFLICT (task_id) DO UPDATE SET
      error = EXCLUDED.error,
      attempts = EXCLUDED.attempts,
      failed_at = now(),
      replayed_at = NULL;
  END IF;
END;
$function$;

-- Also record expired-lease exhausted tasks into task_dead_letters during polling.
CREATE OR REPLACE FUNCTION public.claim_task(p_lease uuid)
RETURNS SETOF public.background_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  target uuid;
BEGIN
  IF p_lease IS NULL THEN
    RAISE EXCEPTION 'Lease token required';
  END IF;

  WITH failed_tasks AS (
    UPDATE public.background_tasks
    SET status = 'failed',
        error = 'Retry limit reached after worker interruption',
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE status = 'running' AND lease_until < now() AND attempts >= 3
    RETURNING id, actor_id, kind, payload, error, attempts
  )
  INSERT INTO public.task_dead_letters (task_id, actor_id, kind, payload, error, attempts)
  SELECT id, actor_id, kind, payload, error, attempts FROM failed_tasks
  ON CONFLICT (task_id) DO UPDATE SET
    error = EXCLUDED.error,
    attempts = EXCLUDED.attempts,
    failed_at = now(),
    replayed_at = NULL;

  SELECT task.id INTO target
  FROM public.background_tasks task
  JOIN public.profiles profile ON profile.id = task.actor_id
  WHERE profile.status = 'active'
    AND task.attempts < 3
    AND (
      (task.status = 'queued' AND task.available_at <= now())
      OR (task.status = 'running' AND task.lease_until < now())
    )
  ORDER BY task.available_at, task.created_at
  FOR UPDATE OF task SKIP LOCKED
  LIMIT 1;

  IF target IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.background_tasks
  SET status = 'running',
      attempts = attempts + 1,
      lease_token = p_lease,
      lease_until = now() + interval '3 minutes',
      updated_at = now()
  WHERE id = target
  RETURNING *;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cron_recover_stuck_background_tasks()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, app_private, net, pg_temp
AS $function$
DECLARE
  v_task record;
  v_settings app_private.worker_settings;
BEGIN
  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled THEN RETURN; END IF;

  WITH failed_tasks AS (
    UPDATE public.background_tasks
    SET status = 'failed',
        error = 'Retry limit reached after worker lease expiration',
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE status = 'running' AND lease_until < now() AND attempts >= 3
    RETURNING id, actor_id, kind, payload, error, attempts
  )
  INSERT INTO public.task_dead_letters (task_id, actor_id, kind, payload, error, attempts)
  SELECT id, actor_id, kind, payload, error, attempts FROM failed_tasks
  ON CONFLICT (task_id) DO UPDATE SET
    error = EXCLUDED.error,
    attempts = EXCLUDED.attempts,
    failed_at = now(),
    replayed_at = NULL;

  UPDATE public.background_tasks
  SET status = 'queued',
      lease_token = NULL,
      lease_until = NULL,
      available_at = now(),
      updated_at = now()
  WHERE status = 'running' AND lease_until < now() AND attempts < 3;

  -- Bump updated_at when re-dispatching so the same 10 oldest queued tasks
  -- do not starve newer stuck rows on every cron tick, and isolate HTTP errors.
  FOR v_task IN
    WITH redispatch AS (
      SELECT id
      FROM public.background_tasks
      WHERE status = 'queued'
        AND available_at <= now()
        AND updated_at < now() - interval '3 minutes'
      ORDER BY available_at ASC, created_at ASC
      LIMIT 10
      FOR UPDATE SKIP LOCKED
    )
    UPDATE public.background_tasks t
    SET updated_at = now()
    FROM redispatch r
    WHERE t.id = r.id
    RETURNING t.id, t.kind
  LOOP
    BEGIN
      PERFORM net.http_post(
        url := v_settings.webhook_url,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || v_settings.webhook_secret
        ),
        body := jsonb_build_object(
          'table', 'background_tasks',
          'record', jsonb_build_object('id', v_task.id, 'kind', v_task.kind)
        )
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'cron_recover_stuck_background_tasks http_post failed for %: %', v_task.id, SQLERRM;
    END;
  END LOOP;
END;
$function$;

-- ===========================================================================
-- 3. Transactional outbox: lease-token fencing, bounded attempts & jitter
-- ===========================================================================

ALTER TABLE public.outbox_events
  ADD COLUMN IF NOT EXISTS lease_token uuid;

CREATE INDEX IF NOT EXISTS outbox_events_processing_lease_idx
  ON public.outbox_events (lease_until)
  WHERE status = 'processing';

CREATE OR REPLACE FUNCTION public.outbox_claim_batch(p_limit integer DEFAULT 20, p_lease_seconds integer DEFAULT 120)
RETURNS SETOF public.outbox_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(LEAST(COALESCE(p_limit, 20), 100), 1);
  v_lease_seconds integer := GREATEST(LEAST(COALESCE(p_lease_seconds, 120), 900), 5);
BEGIN
  -- Reap expired processing leases that have already exhausted the 5-attempt budget.
  UPDATE public.outbox_events
  SET status = 'failed',
      lease_token = NULL,
      lease_until = NULL,
      last_error = COALESCE(last_error, 'Retry limit reached after worker lease expiration'),
      updated_at = now()
  WHERE status = 'processing'
    AND lease_until IS NOT NULL
    AND lease_until < now()
    AND attempts >= 5;

  RETURN QUERY
  WITH claimed AS (
    SELECT id
    FROM public.outbox_events
    WHERE attempts < 5
      AND (
        (status = 'pending' AND available_at <= now())
        OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until < now())
      )
    ORDER BY available_at ASC, id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_events o
  SET status = 'processing',
      attempts = o.attempts + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => v_lease_seconds),
      updated_at = now()
  FROM claimed c
  WHERE o.id = c.id
  RETURNING o.*;
END;
$$;

-- Replace the unfenced void overload with a strictly fenced boolean ack.
DROP FUNCTION IF EXISTS public.outbox_complete(bigint, boolean, text);

CREATE OR REPLACE FUNCTION public.outbox_complete(
  p_id bigint,
  p_ok boolean,
  p_error text DEFAULT NULL,
  p_lease_token uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_id IS NULL OR p_lease_token IS NULL THEN
    RETURN false;
  END IF;

  IF p_ok THEN
    UPDATE public.outbox_events
    SET status = 'done',
        published_at = now(),
        lease_token = NULL,
        lease_until = NULL,
        last_error = NULL,
        updated_at = now()
    WHERE id = p_id
      AND status = 'processing'
      AND lease_token = p_lease_token;
    RETURN FOUND;
  END IF;

  UPDATE public.outbox_events
  SET status = CASE WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
      lease_token = NULL,
      lease_until = NULL,
      available_at = CASE
        WHEN attempts >= 5 THEN now()
        ELSE now() + make_interval(
          secs => GREATEST(
            1,
            LEAST(
              300,
              floor((0.5 + 0.5 * random()) * LEAST(300, 15 * attempts * attempts))::int
            )
          )
        )
      END,
      last_error = left(COALESCE(p_error, 'dispatch failed'), 500),
      updated_at = now()
  WHERE id = p_id
    AND status = 'processing'
    AND lease_token = p_lease_token;

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.outbox_dispatch_pending()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, app_private, net, pg_temp
AS $$
DECLARE
  v_settings app_private.worker_settings;
  v_url text;
BEGIN
  -- Always reap exhausted expired leases even when no new events are queued.
  UPDATE public.outbox_events
  SET status = 'failed',
      lease_token = NULL,
      lease_until = NULL,
      last_error = COALESCE(last_error, 'Retry limit reached after worker lease expiration'),
      updated_at = now()
  WHERE status = 'processing'
    AND lease_until IS NOT NULL
    AND lease_until < now()
    AND attempts >= 5;

  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.outbox_events
    WHERE attempts < 5
      AND (
        (status = 'pending' AND available_at <= now())
        OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until < now())
      )
  ) THEN
    RETURN;
  END IF;

  -- Preserve optional query strings while replacing /process-task with /outbox-drain.
  v_url := regexp_replace(v_settings.webhook_url, '/process-task/?(\?.*)?$', '/outbox-drain\1');
  IF v_url IS NOT DISTINCT FROM v_settings.webhook_url OR v_url IS NULL OR v_url = '' THEN
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_settings.webhook_secret
    ),
    body := '{}'::jsonb
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'outbox_dispatch_pending failed: %', SQLERRM;
END;
$$;

-- ===========================================================================
-- 4. Canonical audit model: public.audit_log + legacy audit_events mirror
-- ===========================================================================

ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS source_event_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS audit_log_source_event_id_uidx
  ON public.audit_log (source_event_id)
  WHERE source_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_log_created_at_id_idx
  ON public.audit_log (created_at DESC, id DESC);

-- Idempotent backfill of historical baseline audit_events rows.
INSERT INTO public.audit_log (
  actor_profile_id,
  action,
  entity,
  entity_id,
  metadata,
  created_at,
  source_event_id
)
SELECT
  ae.actor_id,
  left(btrim(COALESCE(NULLIF(ae.action, ''), 'legacy_event')), 120),
  'audit_events',
  ae.subject_id::text,
  CASE WHEN jsonb_typeof(ae.metadata) = 'object' THEN ae.metadata ELSE '{}'::jsonb END,
  ae.created_at,
  ae.id
FROM public.audit_events ae
ON CONFLICT (source_event_id) WHERE source_event_id IS NOT NULL DO NOTHING;

CREATE OR REPLACE FUNCTION public.audit_log_prevent_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only and immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON public.audit_log;
CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_prevent_mutation();

CREATE OR REPLACE FUNCTION public.mirror_audit_event_to_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.audit_log (
    actor_profile_id,
    action,
    entity,
    entity_id,
    metadata,
    created_at,
    source_event_id
  )
  VALUES (
    NEW.actor_id,
    left(btrim(COALESCE(NULLIF(NEW.action, ''), 'legacy_event')), 120),
    'audit_events',
    NEW.subject_id::text,
    CASE WHEN jsonb_typeof(NEW.metadata) = 'object' THEN NEW.metadata ELSE '{}'::jsonb END,
    COALESCE(NEW.created_at, now()),
    NEW.id
  )
  ON CONFLICT (source_event_id) WHERE source_event_id IS NOT NULL DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_events_mirror_to_audit_log ON public.audit_events;
CREATE TRIGGER trg_audit_events_mirror_to_audit_log
  AFTER INSERT ON public.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.mirror_audit_event_to_audit_log();

CREATE OR REPLACE FUNCTION public.audit_log_write(
  p_actor uuid,
  p_action text,
  p_entity text,
  p_entity_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF p_action IS NULL OR btrim(p_action) = '' OR p_entity IS NULL OR btrim(p_entity) = '' THEN
    RAISE EXCEPTION 'action and entity are required';
  END IF;
  IF p_metadata IS NOT NULL AND jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'metadata must be a JSON object';
  END IF;

  INSERT INTO public.audit_log (actor_profile_id, action, entity, entity_id, metadata)
  VALUES (
    p_actor,
    left(btrim(p_action), 120),
    left(btrim(p_entity), 120),
    p_entity_id,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Tighten audit table privileges & policies (append-only).
DROP POLICY IF EXISTS "audit_log_service_role_all" ON public.audit_log;
DROP POLICY IF EXISTS "audit_log_service_role_select" ON public.audit_log;
CREATE POLICY "audit_log_service_role_select"
  ON public.audit_log FOR SELECT TO service_role
  USING (true);
DROP POLICY IF EXISTS "audit_log_service_role_insert" ON public.audit_log;
CREATE POLICY "audit_log_service_role_insert"
  ON public.audit_log FOR INSERT TO service_role
  WITH CHECK (true);

REVOKE ALL ON TABLE public.audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.audit_log TO authenticated;
GRANT SELECT, INSERT ON TABLE public.audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.audit_log_id_seq TO service_role;

REVOKE ALL ON TABLE public.audit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.audit_events TO authenticated;
GRANT SELECT, INSERT ON TABLE public.audit_events TO service_role;

-- ===========================================================================
-- 5. Least-privilege function grants for all Slice 0B RPCs
-- ===========================================================================

REVOKE ALL ON FUNCTION public.provider_circuit_check(uuid, text, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.provider_circuit_record(uuid, text, uuid, boolean, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_dead_letters(integer, timestamptz, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replay_dead_letter(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_task(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_specific_task(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_task(uuid, uuid, jsonb, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cron_recover_stuck_background_tasks() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_enqueue(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_claim_batch(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_complete(bigint, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_dispatch_pending() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_log_write(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_log_prevent_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mirror_audit_event_to_audit_log() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.provider_circuit_check(uuid, text, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.provider_circuit_record(uuid, text, uuid, boolean, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_dead_letters(integer, timestamptz, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.replay_dead_letter(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_task(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_specific_task(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_task(uuid, uuid, jsonb, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.cron_recover_stuck_background_tasks() TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_enqueue(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_claim_batch(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_complete(bigint, boolean, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_dispatch_pending() TO service_role;
GRANT EXECUTE ON FUNCTION public.audit_log_write(uuid, text, text, text, jsonb) TO service_role;

COMMIT;
