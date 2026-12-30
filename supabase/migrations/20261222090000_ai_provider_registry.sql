-- AI provider registry redesign.
-- Adds per-user provider settings, versioned encrypted credentials, task overrides,
-- fallback policies, custom providers, model access cache, request telemetry, and
-- provider health tracking. Additive and idempotent: legacy
-- public.user_ai_provider_configs / user_ai_provider_secrets remain untouched.

BEGIN;

-- 1. Per-user provider settings
CREATE TABLE IF NOT EXISTS public.ai_provider_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'server',
  default_language_provider_id text,
  default_language_model_id text,
  default_vision_provider_id text,
  default_vision_model_id text,
  embedding_profile_id text NOT NULL DEFAULT 'server-default',
  config_version integer NOT NULL DEFAULT 1 CHECK (config_version >= 1),
  legacy_imported boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Encrypted provider credentials (v2 envelope encryption, one active credential per label)
CREATE TABLE IF NOT EXISTS public.ai_provider_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  auth_type text NOT NULL
    CHECK (auth_type IN ('api_key', 'oauth_pkce', 'service_account', 'entra_id', 'aws_sigv4', 'none')),
  label text NOT NULL DEFAULT 'default',
  non_secret_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  encrypted_payload text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_origin text NOT NULL,
  encryption_version integer NOT NULL DEFAULT 2 CHECK (encryption_version >= 1),
  masked_hint text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired', 'revoked', 'invalid')),
  expires_at timestamptz,
  last_refresh_at timestamptz,
  last_refresh_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_provider_credentials_owner_unique
    UNIQUE (user_id, provider_id, auth_type, label)
);

-- 3. Per-task model/provider overrides
CREATE TABLE IF NOT EXISTS public.ai_task_overrides (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task text NOT NULL,
  capability text NOT NULL CHECK (capability IN ('language', 'vision', 'embedding')),
  provider_id text,
  model_id text,
  model_options jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, task, capability)
);

-- 4. Fallback policy and explicit consent state
CREATE TABLE IF NOT EXISTS public.ai_fallback_policies (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  consent_version integer,
  consent_at timestamptz,
  consented_provider_ids text[] NOT NULL DEFAULT '{}',
  max_attempts integer NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 4),
  retry_on text[] NOT NULL DEFAULT ARRAY['rate_limit', 'timeout', 'network', 'server_error']::text[],
  cooldown_seconds integer NOT NULL DEFAULT 60 CHECK (cooldown_seconds >= 0),
  chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. User-defined OpenAI-compatible (or similar) custom providers
CREATE TABLE IF NOT EXISTS public.ai_custom_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL,
  provider_id text NOT NULL,
  api_style text NOT NULL DEFAULT 'openai-compatible',
  base_url text NOT NULL,
  default_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  discovered_models jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_discovered_at timestamptz,
  last_discovery_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_custom_providers_owner_provider_unique
    UNIQUE (user_id, provider_id)
);

-- 6. Cached model accessibility per user/provider/model
CREATE TABLE IF NOT EXISTS public.ai_model_access (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  model_id text NOT NULL,
  credential_id uuid REFERENCES public.ai_provider_credentials(id) ON DELETE SET NULL,
  accessibility text NOT NULL DEFAULT 'unknown'
    CHECK (accessibility IN ('unknown', 'verified', 'verified_denied')),
  accessibility_source text,
  verified_at timestamptz,
  last_error_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_model_access_owner_model_unique
    UNIQUE (user_id, provider_id, model_id)
);

-- 7. AI request telemetry (including fallback attempts and token/cost usage)
CREATE TABLE IF NOT EXISTS public.ai_request_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task text,
  capability text,
  selected_provider_id text,
  selected_model_id text,
  attempt_index integer NOT NULL DEFAULT 0,
  attempt_provider_id text,
  attempt_model_id text,
  status text,
  error_code text,
  http_status integer,
  input_tokens bigint,
  output_tokens bigint,
  cache_read_tokens bigint,
  cache_write_tokens bigint,
  estimated_cost_usd numeric(14, 8),
  price_snapshot jsonb,
  latency_ms integer,
  time_to_first_token_ms integer,
  fallback_used boolean NOT NULL DEFAULT false,
  consent_version integer,
  reservation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Provider/credential health for cooldowns and half-open probes.
-- scope_key gives a single concurrency-safe upsert target for both user-scoped rows
-- (user_id set) and global rows (user_id null).
CREATE TABLE IF NOT EXISTS public.ai_provider_health (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  credential_id uuid REFERENCES public.ai_provider_credentials(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'healthy'
    CHECK (status IN ('healthy', 'degraded', 'cooldown')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  cooldown_until timestamptz,
  half_open boolean NOT NULL DEFAULT false,
  last_error_code text,
  last_failure_at timestamptz,
  last_success_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  scope_key text GENERATED ALWAYS AS (
    COALESCE(user_id::text, 'global') || ':' || provider_id || ':' ||
    COALESCE(credential_id::text, '00000000-0000-0000-0000-000000000000')
  ) STORED NOT NULL,
  CONSTRAINT ai_provider_health_scope_key_unique UNIQUE (scope_key)
);

-- Hot lookup indexes
CREATE INDEX IF NOT EXISTS ai_provider_credentials_user_provider_status_idx
  ON public.ai_provider_credentials (user_id, provider_id, status);

CREATE INDEX IF NOT EXISTS ai_provider_credentials_user_expires_idx
  ON public.ai_provider_credentials (user_id, expires_at)
  WHERE expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS ai_task_overrides_user_task_idx
  ON public.ai_task_overrides (user_id, task);

CREATE INDEX IF NOT EXISTS ai_custom_providers_user_label_idx
  ON public.ai_custom_providers (user_id, label);

CREATE INDEX IF NOT EXISTS ai_model_access_user_provider_idx
  ON public.ai_model_access (user_id, provider_id, accessibility);

CREATE INDEX IF NOT EXISTS ai_model_access_credential_idx
  ON public.ai_model_access (credential_id)
  WHERE credential_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ai_request_events_user_created_idx
  ON public.ai_request_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_request_events_provider_created_idx
  ON public.ai_request_events (selected_provider_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_request_events_task_created_idx
  ON public.ai_request_events (task, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_provider_health_user_provider_status_idx
  ON public.ai_provider_health (user_id, provider_id, status);

CREATE INDEX IF NOT EXISTS ai_provider_health_provider_status_idx
  ON public.ai_provider_health (provider_id, status, cooldown_until);

-- Row-level security on every new table
ALTER TABLE public.ai_provider_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_provider_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_task_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_fallback_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_custom_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_model_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_request_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_provider_health ENABLE ROW LEVEL SECURITY;

-- Owner-managed tables: authenticated users can read/write only their own rows.
DROP POLICY IF EXISTS "ai_provider_settings_owner_all" ON public.ai_provider_settings;
CREATE POLICY "ai_provider_settings_owner_all"
  ON public.ai_provider_settings
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_provider_credentials_owner_all" ON public.ai_provider_credentials;
CREATE POLICY "ai_provider_credentials_owner_all"
  ON public.ai_provider_credentials
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_task_overrides_owner_all" ON public.ai_task_overrides;
CREATE POLICY "ai_task_overrides_owner_all"
  ON public.ai_task_overrides
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_fallback_policies_owner_all" ON public.ai_fallback_policies;
CREATE POLICY "ai_fallback_policies_owner_all"
  ON public.ai_fallback_policies
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_custom_providers_owner_all" ON public.ai_custom_providers;
CREATE POLICY "ai_custom_providers_owner_all"
  ON public.ai_custom_providers
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_model_access_owner_all" ON public.ai_model_access;
CREATE POLICY "ai_model_access_owner_all"
  ON public.ai_model_access
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Telemetry and health are owner-read only; writes go through the service role.
DROP POLICY IF EXISTS "ai_request_events_owner_select" ON public.ai_request_events;
CREATE POLICY "ai_request_events_owner_select"
  ON public.ai_request_events
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "ai_provider_health_owner_select" ON public.ai_provider_health;
CREATE POLICY "ai_provider_health_owner_select"
  ON public.ai_provider_health
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- Explicit service-role access (service_role bypasses RLS on Supabase; these keep
-- local/PGlite replay and non-bypass setups working with the same grants).
DROP POLICY IF EXISTS "ai_provider_settings_service_role_all" ON public.ai_provider_settings;
CREATE POLICY "ai_provider_settings_service_role_all"
  ON public.ai_provider_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_provider_credentials_service_role_all" ON public.ai_provider_credentials;
CREATE POLICY "ai_provider_credentials_service_role_all"
  ON public.ai_provider_credentials
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_task_overrides_service_role_all" ON public.ai_task_overrides;
CREATE POLICY "ai_task_overrides_service_role_all"
  ON public.ai_task_overrides
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_fallback_policies_service_role_all" ON public.ai_fallback_policies;
CREATE POLICY "ai_fallback_policies_service_role_all"
  ON public.ai_fallback_policies
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_custom_providers_service_role_all" ON public.ai_custom_providers;
CREATE POLICY "ai_custom_providers_service_role_all"
  ON public.ai_custom_providers
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_model_access_service_role_all" ON public.ai_model_access;
CREATE POLICY "ai_model_access_service_role_all"
  ON public.ai_model_access
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_request_events_service_role_all" ON public.ai_request_events;
CREATE POLICY "ai_request_events_service_role_all"
  ON public.ai_request_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "ai_provider_health_service_role_all" ON public.ai_provider_health;
CREATE POLICY "ai_provider_health_service_role_all"
  ON public.ai_provider_health
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- updated_at triggers
DROP TRIGGER IF EXISTS trg_ai_provider_settings_updated_at ON public.ai_provider_settings;
CREATE TRIGGER trg_ai_provider_settings_updated_at
  BEFORE UPDATE ON public.ai_provider_settings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_provider_credentials_updated_at ON public.ai_provider_credentials;
CREATE TRIGGER trg_ai_provider_credentials_updated_at
  BEFORE UPDATE ON public.ai_provider_credentials
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_task_overrides_updated_at ON public.ai_task_overrides;
CREATE TRIGGER trg_ai_task_overrides_updated_at
  BEFORE UPDATE ON public.ai_task_overrides
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_fallback_policies_updated_at ON public.ai_fallback_policies;
CREATE TRIGGER trg_ai_fallback_policies_updated_at
  BEFORE UPDATE ON public.ai_fallback_policies
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_custom_providers_updated_at ON public.ai_custom_providers;
CREATE TRIGGER trg_ai_custom_providers_updated_at
  BEFORE UPDATE ON public.ai_custom_providers
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_model_access_updated_at ON public.ai_model_access;
CREATE TRIGGER trg_ai_model_access_updated_at
  BEFORE UPDATE ON public.ai_model_access
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_ai_provider_health_updated_at ON public.ai_provider_health;
CREATE TRIGGER trg_ai_provider_health_updated_at
  BEFORE UPDATE ON public.ai_provider_health
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Grants. Authenticated users manage metadata through RLS, but the encrypted
-- credential material columns are only granted to service_role (the server).
REVOKE ALL ON TABLE public.ai_provider_settings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_provider_settings TO authenticated, service_role;

REVOKE ALL ON TABLE public.ai_provider_credentials FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (
  id,
  user_id,
  provider_id,
  auth_type,
  label,
  non_secret_metadata,
  key_origin,
  encryption_version,
  masked_hint,
  status,
  expires_at,
  last_refresh_at,
  last_refresh_error,
  created_at,
  updated_at
) ON TABLE public.ai_provider_credentials TO authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.ai_provider_credentials TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_provider_credentials TO service_role;

REVOKE ALL ON TABLE public.ai_task_overrides FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_task_overrides TO authenticated, service_role;

REVOKE ALL ON TABLE public.ai_fallback_policies FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_fallback_policies TO authenticated, service_role;

REVOKE ALL ON TABLE public.ai_custom_providers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_custom_providers TO authenticated, service_role;

REVOKE ALL ON TABLE public.ai_model_access FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_model_access TO authenticated, service_role;

REVOKE ALL ON TABLE public.ai_request_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ai_request_events TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_request_events TO service_role;

REVOKE ALL ON TABLE public.ai_provider_health FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ai_provider_health TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_provider_health TO service_role;

COMMIT;
