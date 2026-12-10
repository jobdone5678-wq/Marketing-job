-- Create 15-minute FreeHire recruiter contact lookup cache

CREATE TABLE IF NOT EXISTS public.recruiter_contact_cache (
  freehire_slug text PRIMARY KEY,
  contacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS recruiter_contact_cache_expires_at_idx
  ON public.recruiter_contact_cache (expires_at);

ALTER TABLE public.recruiter_contact_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.recruiter_contact_cache FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recruiter_contact_cache TO service_role;
