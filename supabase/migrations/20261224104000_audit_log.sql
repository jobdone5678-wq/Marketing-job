-- Append-only audit log for sensitive actions (BYOK credential changes,
-- fallback policy changes, applied-job submissions).
--
-- Reads are allowed for the owning profile; writes happen only through the
-- SECURITY DEFINER RPC, which is granted to service_role. The table has no
-- UPDATE or DELETE policy for any role, so rows cannot be altered through the
-- API. Additive and re-runnable.

BEGIN;

CREATE TABLE IF NOT EXISTS public.audit_log (
  id bigserial PRIMARY KEY,
  actor_profile_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_actor_created_idx
  ON public.audit_log (actor_profile_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_log_entity_idx
  ON public.audit_log (entity, entity_id);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_log_owner_select" ON public.audit_log;
CREATE POLICY "audit_log_owner_select"
  ON public.audit_log FOR SELECT TO authenticated
  USING (actor_profile_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "audit_log_service_role_all" ON public.audit_log;
CREATE POLICY "audit_log_service_role_all"
  ON public.audit_log FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.audit_log TO authenticated;
GRANT SELECT, INSERT ON TABLE public.audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.audit_log_id_seq TO service_role;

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
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF p_action IS NULL OR btrim(p_action) = '' OR p_entity IS NULL OR btrim(p_entity) = '' THEN
    RAISE EXCEPTION 'action and entity are required';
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

REVOKE ALL ON FUNCTION public.audit_log_write(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.audit_log_write(uuid, text, text, text, jsonb) TO service_role;

COMMIT;
