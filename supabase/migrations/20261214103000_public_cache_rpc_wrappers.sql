-- Expose service-role-only RPC wrappers in `public` for `app_private.request_cache`
-- and `app_private.rate_limits`.
--
-- PostgREST only exposes `public` and `graphql_public`, so calling `.rpc('cache_get')`
-- on `app_private.cache_get` previously failed with PGRST202 / PGRST106 and forced the
-- app to fall back to per-instance memory only. Wrapping the private functions in
-- `public` SECURITY DEFINER functions locked down to `service_role` restores shared
-- cross-instance caching and distributed rate limiting without exposing cache tables.

CREATE OR REPLACE FUNCTION public.cache_get(p_key text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_get(p_key);
$$;

CREATE OR REPLACE FUNCTION public.cache_set(
  p_key text,
  p_value jsonb,
  p_ttl_seconds integer
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_set(p_key, p_value, p_ttl_seconds);
$$;

CREATE OR REPLACE FUNCTION public.cache_delete(p_key text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_delete(p_key);
$$;

CREATE OR REPLACE FUNCTION public.cache_delete_prefix(p_prefix text)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT app_private.cache_delete_prefix(p_prefix);
$$;

CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_bucket text,
  p_max integer,
  p_window_seconds integer
)
RETURNS TABLE (allowed boolean, remaining integer, reset_in_ms integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  SELECT allowed, remaining, reset_in_ms
  FROM app_private.rate_limit_hit(p_bucket, p_max, p_window_seconds);
$$;

REVOKE ALL ON FUNCTION public.cache_get(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cache_set(text, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cache_delete(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cache_delete_prefix(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rate_limit_hit(text, integer, integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cache_get(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cache_set(text, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cache_delete(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cache_delete_prefix(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, integer, integer) TO service_role;
