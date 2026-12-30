-- Transactional outbox for side effects that must not be lost when a request
-- fails after the business write (notifications, external webhooks, follow-ups).
--
--   public.outbox_events        durable queue written in the producer transaction
--   public.outbox_enqueue()     producer-side insert
--   public.outbox_claim_batch() lease-style claim with FOR UPDATE SKIP LOCKED
--   public.outbox_complete()    mark done, or re-pend with capped attempts
--   public.outbox_dispatch_pending()  pg_cron entry point; posts to /api/webhooks/outbox-drain
--
-- The drain URL is derived from app_private.worker_settings.webhook_url by
-- swapping the trailing /process-task for /outbox-drain, so no new secret or
-- setting row is needed. Additive and re-runnable.

BEGIN;

CREATE TABLE IF NOT EXISTS public.outbox_events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbox_events_pending_idx
  ON public.outbox_events (status, available_at)
  WHERE status IN ('pending', 'processing');

ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "outbox_events_service_role_all" ON public.outbox_events;
CREATE POLICY "outbox_events_service_role_all"
  ON public.outbox_events FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.outbox_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.outbox_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.outbox_events_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.outbox_enqueue(p_event_type text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF p_event_type IS NULL OR btrim(p_event_type) = '' THEN
    RAISE EXCEPTION 'event_type is required';
  END IF;
  INSERT INTO public.outbox_events (event_type, payload)
  VALUES (btrim(p_event_type), COALESCE(p_payload, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- One batch per drain call. Expired processing leases are retried inline.
CREATE OR REPLACE FUNCTION public.outbox_claim_batch(p_limit integer DEFAULT 20, p_lease_seconds integer DEFAULT 120)
RETURNS SETOF public.outbox_events
LANGUAGE sql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
  WITH claimed AS (
    SELECT id
    FROM public.outbox_events
    WHERE (
        status = 'pending' AND available_at <= now()
      ) OR (
        status = 'processing' AND lease_until IS NOT NULL AND lease_until < now()
      )
    ORDER BY available_at ASC, id ASC
    LIMIT GREATEST(LEAST(COALESCE(p_limit, 20), 100), 1)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_events o
  SET status = 'processing',
      attempts = o.attempts + 1,
      lease_until = now() + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 120), 5)),
      updated_at = now()
  FROM claimed c
  WHERE o.id = c.id
  RETURNING o.*;
$$;

CREATE OR REPLACE FUNCTION public.outbox_complete(p_id bigint, p_ok boolean, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
BEGIN
  IF p_ok THEN
    UPDATE public.outbox_events
    SET status = 'done', published_at = now(), lease_until = NULL,
        last_error = NULL, updated_at = now()
    WHERE id = p_id;
    RETURN;
  END IF;

  UPDATE public.outbox_events
  SET status = CASE WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
      lease_until = NULL,
      available_at = now() + make_interval(secs => LEAST(300, 15 * attempts * attempts)),
      last_error = left(COALESCE(p_error, 'dispatch failed'), 500),
      updated_at = now()
  WHERE id = p_id;
END;
$$;

-- pg_cron entry point: one lightweight POST to the drain route. The route
-- claims its own batch; this function only sends the wake-up signal so the
-- HTTP payload never carries event data.
CREATE OR REPLACE FUNCTION public.outbox_dispatch_pending()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, app_private, net, pg_temp
AS $$
DECLARE
  v_settings app_private.worker_settings;
  v_url text;
BEGIN
  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.outbox_events
    WHERE (status = 'pending' AND available_at <= now())
       OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until < now())
  ) THEN
    RETURN;
  END IF;

  v_url := regexp_replace(v_settings.webhook_url, '/process-task/?$', '/outbox-drain');
  IF v_url = v_settings.webhook_url OR v_url IS NULL OR v_url = '' THEN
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

REVOKE ALL ON FUNCTION public.outbox_enqueue(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_claim_batch(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_complete(bigint, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_dispatch_pending() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbox_enqueue(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_claim_batch(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_complete(bigint, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_dispatch_pending() TO service_role;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'outbox-dispatch',
      '* * * * *',
      $cron$ SELECT public.outbox_dispatch_pending(); $cron$
    );
  END IF;
END;
$do$;

COMMIT;
