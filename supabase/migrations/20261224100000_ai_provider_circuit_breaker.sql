-- AI provider circuit breaker primitives on the existing public.ai_provider_health table.
--
-- The table already stores status ('healthy' | 'degraded' | 'cooldown'), consecutive
-- failures, cooldown_until and half_open (20261222090000_ai_provider_registry.sql).
-- These two RPCs make the state machine atomic so concurrent serverless instances
-- agree on whether a provider may be called.
--
--   provider_circuit_check  -> may this provider be tried right now?
--   provider_circuit_record -> record one attempt outcome and advance the state.
--
-- Fail-open is enforced in the caller: a missing row or a DB error means "allowed".
-- Additive and re-runnable.

BEGIN;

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
  v_probe_until timestamptz := now() + make_interval(secs => GREATEST(p_probe_seconds, 1));
BEGIN
  IF p_provider_id IS NULL OR btrim(p_provider_id) = '' THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed');
  END IF;

  SELECT * INTO v_row FROM public.ai_provider_health WHERE scope_key = v_scope;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed');
  END IF;

  -- Closed / degraded: allowed.
  IF v_row.status <> 'cooldown' THEN
    RETURN jsonb_build_object('allowed', true, 'state', 'closed', 'failures', v_row.consecutive_failures);
  END IF;

  -- Active cooldown: block until cooldown_until passes.
  IF v_row.cooldown_until IS NOT NULL AND v_row.cooldown_until > now() THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'state', 'open',
      'cooldown_until', v_row.cooldown_until,
      'failures', v_row.consecutive_failures
    );
  END IF;

  -- Cooldown elapsed and no probe in flight: admit exactly one half-open probe.
  -- The probe reservation is a short lease in cooldown_until so a crashed probe
  -- re-opens the gate instead of blocking forever.
  IF v_row.half_open IS NOT TRUE THEN
    UPDATE public.ai_provider_health
    SET half_open = true,
        cooldown_until = v_probe_until,
        updated_at = now()
    WHERE id = v_row.id
      AND half_open IS NOT TRUE
      AND (cooldown_until IS NULL OR cooldown_until <= now())
    RETURNING * INTO v_row;

    IF FOUND THEN
      RETURN jsonb_build_object('allowed', true, 'state', 'half_open', 'failures', v_row.consecutive_failures);
    END IF;
  END IF;

  -- Another instance holds the probe reservation.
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
  v_scope text := COALESCE(p_user_id::text, 'global')
    || ':' || p_provider_id
    || ':' || COALESCE(p_credential_id::text, '00000000-0000-0000-0000-000000000000');
  v_row public.ai_provider_health%ROWTYPE;
  v_failures integer;
  v_threshold integer := GREATEST(COALESCE(p_threshold, 3), 1);
  v_cooldown integer := GREATEST(COALESCE(p_cooldown_seconds, 60), 0);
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

  SELECT * INTO v_row FROM public.ai_provider_health WHERE scope_key = v_scope FOR UPDATE;
  v_failures := COALESCE(v_row.consecutive_failures, 0) + 1;

  IF v_row.id IS NULL THEN
    INSERT INTO public.ai_provider_health (
      user_id, provider_id, credential_id, status, consecutive_failures,
      cooldown_until, half_open, last_error_code, last_failure_at, updated_at
    )
    VALUES (
      p_user_id, p_provider_id, p_credential_id,
      CASE WHEN v_failures >= v_threshold THEN 'cooldown' ELSE 'degraded' END,
      v_failures,
      CASE WHEN v_failures >= v_threshold THEN now() + make_interval(secs => v_cooldown) END,
      false, p_error_code, now(), now()
    )
    ON CONFLICT (scope_key) DO UPDATE SET
      consecutive_failures = v_failures,
      status = CASE WHEN v_failures >= v_threshold THEN 'cooldown' ELSE 'degraded' END,
      cooldown_until = CASE WHEN v_failures >= v_threshold THEN now() + make_interval(secs => v_cooldown) END,
      half_open = false,
      last_error_code = p_error_code,
      last_failure_at = now(),
      updated_at = now();
  ELSE
    UPDATE public.ai_provider_health
    SET consecutive_failures = v_failures,
        status = CASE WHEN v_failures >= v_threshold THEN 'cooldown' ELSE 'degraded' END,
        cooldown_until = CASE WHEN v_failures >= v_threshold THEN now() + make_interval(secs => v_cooldown) END,
        half_open = false,
        last_error_code = p_error_code,
        last_failure_at = now(),
        updated_at = now()
    WHERE id = v_row.id;
  END IF;

  RETURN jsonb_build_object(
    'state', CASE WHEN v_failures >= v_threshold THEN 'open' ELSE 'closed' END,
    'failures', v_failures
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provider_circuit_check(uuid, text, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.provider_circuit_record(uuid, text, uuid, boolean, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provider_circuit_check(uuid, text, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.provider_circuit_record(uuid, text, uuid, boolean, text, integer, integer) TO service_role;

COMMIT;
