-- Supabase-native request cache (the "Redis" layer for this stack).
--
-- Hot read paths (extension credential -> profile, session profile, candidate
-- record, screening/answer-bank/experience bundles) were re-querying Postgres on
-- every request. This adds a shared, cross-instance cache so a warm serverless
-- instance does not pay a network round-trip per read.
--
-- UNLOGGED: cache rows are disposable. Postgres skips WAL for them, which is the
-- closest thing to Redis's "no durability" tradeoff while staying in Supabase.
-- If the table is ever lost (crash / truncate) the app simply repopulates it.

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE UNLOGGED TABLE IF NOT EXISTS app_private.request_cache (
  cache_key text PRIMARY KEY,
  value jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS request_cache_expires_at_idx
  ON app_private.request_cache (expires_at);

ALTER TABLE app_private.request_cache ENABLE ROW LEVEL SECURITY;

-- Cache is server-only. Never expose it to anon/authenticated.
REVOKE ALL ON TABLE app_private.request_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app_private.request_cache TO service_role;

-- Read one live entry. Expired rows read as a miss and are cleaned up lazily.
CREATE OR REPLACE FUNCTION app_private.cache_get(p_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_value jsonb;
  v_found boolean := false;
BEGIN
  SELECT value, true INTO v_value, v_found
  FROM app_private.request_cache
  WHERE cache_key = p_key AND expires_at > now();

  IF NOT v_found THEN
    DELETE FROM app_private.request_cache
    WHERE cache_key = p_key AND expires_at <= now();
    RETURN NULL;
  END IF;

  RETURN v_value;
END;
$$;

-- Upsert with a TTL in seconds.
CREATE OR REPLACE FUNCTION app_private.cache_set(
  p_key text,
  p_value jsonb,
  p_ttl_seconds integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
BEGIN
  INSERT INTO app_private.request_cache AS c (cache_key, value, expires_at)
  VALUES (p_key, p_value, now() + make_interval(secs => GREATEST(p_ttl_seconds, 1)))
  ON CONFLICT (cache_key) DO UPDATE
    SET value = EXCLUDED.value,
        expires_at = EXCLUDED.expires_at,
        created_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION app_private.cache_delete(p_key text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
  DELETE FROM app_private.request_cache WHERE cache_key = p_key;
$$;

-- Prefix invalidation, e.g. every cached bundle for one user.
CREATE OR REPLACE FUNCTION app_private.cache_delete_prefix(p_prefix text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM app_private.request_cache
  WHERE cache_key LIKE p_prefix || '%';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.cache_purge_expired()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM app_private.request_cache WHERE expires_at <= now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION app_private.cache_get(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_set(text, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_delete(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_delete_prefix(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.cache_purge_expired() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.cache_get(text) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_set(text, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_delete(text) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_delete_prefix(text) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.cache_purge_expired() TO service_role;

-- Fixed-window rate limiting in the same store, so limits hold across every
-- serverless instance instead of being multiplied by the instance count.
CREATE UNLOGGED TABLE IF NOT EXISTS app_private.rate_limits (
  bucket text PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  reset_at timestamptz NOT NULL
);

ALTER TABLE app_private.rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app_private.rate_limits TO service_role;

CREATE OR REPLACE FUNCTION app_private.rate_limit_hit(
  p_bucket text,
  p_max integer,
  p_window_seconds integer
)
RETURNS TABLE (allowed boolean, remaining integer, reset_in_ms integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_count integer;
  v_reset timestamptz;
BEGIN
  INSERT INTO app_private.rate_limits AS r (bucket, count, reset_at)
  VALUES (p_bucket, 1, now() + make_interval(secs => GREATEST(p_window_seconds, 1)))
  ON CONFLICT (bucket) DO UPDATE
    SET count = CASE
          WHEN r.reset_at <= now() THEN 1
          ELSE r.count + 1
        END,
        reset_at = CASE
          WHEN r.reset_at <= now() THEN now() + make_interval(secs => GREATEST(p_window_seconds, 1))
          ELSE r.reset_at
        END
  RETURNING r.count, r.reset_at INTO v_count, v_reset;

  RETURN QUERY SELECT
    v_count <= p_max,
    GREATEST(p_max - v_count, 0),
    GREATEST((EXTRACT(EPOCH FROM (v_reset - now())) * 1000)::integer, 0);
END;
$$;

REVOKE ALL ON FUNCTION app_private.rate_limit_hit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.rate_limit_hit(text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION app_private.rate_limit_purge()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app_private, public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM app_private.rate_limits WHERE reset_at <= now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION app_private.rate_limit_purge() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.rate_limit_purge() TO service_role;

-- Hourly sweep so the table cannot grow without bound.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'request-cache-purge',
      '7 * * * *',
      $cron$ SELECT app_private.cache_purge_expired(); SELECT app_private.rate_limit_purge(); $cron$
    );
  END IF;
END;
$do$;