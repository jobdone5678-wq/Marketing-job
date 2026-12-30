-- Transactional inbox for inbound webhook deliveries.
--
-- Inbound webhooks can be delivered more than once. A claim row keyed by
-- (source, delivery_id) lets a route return 200 immediately on a replay instead
-- of re-running side effects. The unique primary key makes the claim atomic
-- across concurrent deliveries.
--
--   public.webhook_inbox           one row per (source, delivery_id)
--   public.webhook_inbox_claim()   INSERT ... ON CONFLICT DO NOTHING; true = first time
--   public.webhook_inbox_mark_processed()
--   public.webhook_inbox_purge()   retention sweep, scheduled daily via pg_cron
--
-- Additive and re-runnable.

BEGIN;

CREATE TABLE IF NOT EXISTS public.webhook_inbox (
  source text NOT NULL,
  delivery_id text NOT NULL,
  payload_hash text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (source, delivery_id)
);

CREATE INDEX IF NOT EXISTS webhook_inbox_received_at_idx
  ON public.webhook_inbox (received_at);

ALTER TABLE public.webhook_inbox ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "webhook_inbox_service_role_all" ON public.webhook_inbox;
CREATE POLICY "webhook_inbox_service_role_all"
  ON public.webhook_inbox FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.webhook_inbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.webhook_inbox TO service_role;

CREATE OR REPLACE FUNCTION public.webhook_inbox_claim(
  p_source text,
  p_delivery_id text,
  p_payload_hash text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_inserted text;
BEGIN
  IF p_source IS NULL OR btrim(p_source) = '' OR p_delivery_id IS NULL OR btrim(p_delivery_id) = '' THEN
    -- Incomplete delivery identity: let the caller process rather than block.
    RETURN true;
  END IF;

  INSERT INTO public.webhook_inbox (source, delivery_id, payload_hash)
  VALUES (btrim(p_source), btrim(p_delivery_id), p_payload_hash)
  ON CONFLICT (source, delivery_id) DO NOTHING
  RETURNING source INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.webhook_inbox_mark_processed(p_source text, p_delivery_id text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
  UPDATE public.webhook_inbox
  SET processed_at = now()
  WHERE source = btrim(p_source) AND delivery_id = btrim(p_delivery_id);
$$;

CREATE OR REPLACE FUNCTION public.webhook_inbox_purge(p_retention_days integer DEFAULT 7)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.webhook_inbox
  WHERE received_at < now() - make_interval(days => GREATEST(COALESCE(p_retention_days, 7), 1));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.webhook_inbox_claim(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.webhook_inbox_mark_processed(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.webhook_inbox_purge(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webhook_inbox_claim(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.webhook_inbox_mark_processed(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.webhook_inbox_purge(integer) TO service_role;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'webhook-inbox-purge',
      '17 3 * * *',
      $cron$ SELECT public.webhook_inbox_purge(7); $cron$
    );
  END IF;
END;
$do$;

COMMIT;
