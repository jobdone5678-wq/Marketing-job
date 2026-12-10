-- Extend email_connections with granted OAuth scopes and add cover_letter_drafts persistence

ALTER TABLE public.email_connections
  ADD COLUMN IF NOT EXISTS granted_scopes text[] NOT NULL DEFAULT ARRAY[]::text[];

GRANT SELECT ("granted_scopes") ON TABLE "public"."email_connections" TO "authenticated";

CREATE TABLE IF NOT EXISTS public.cover_letter_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  job_slug text NOT NULL,
  job_title text NOT NULL,
  company_name text,
  gmail_connection_id uuid REFERENCES public.email_connections(id) ON DELETE SET NULL,
  mailbox_email text,
  gmail_draft_id text NOT NULL,
  gmail_message_id text,
  gmail_draft_url text NOT NULL,
  subject text NOT NULL,
  recipient_email text,
  recipient_name text,
  has_attachment boolean NOT NULL DEFAULT false,
  attachment_filename text,
  last_client_request_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cover_letter_drafts_owner_job_unique UNIQUE (owner_id, job_slug)
);

CREATE INDEX IF NOT EXISTS cover_letter_drafts_owner_updated_idx
  ON public.cover_letter_drafts (owner_id, updated_at DESC);

ALTER TABLE public.cover_letter_drafts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.cover_letter_drafts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cover_letter_drafts TO authenticated, service_role;

DROP POLICY IF EXISTS "cover_letter_drafts_select_own" ON public.cover_letter_drafts;
CREATE POLICY "cover_letter_drafts_select_own"
  ON public.cover_letter_drafts
  FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "cover_letter_drafts_insert_own" ON public.cover_letter_drafts;
CREATE POLICY "cover_letter_drafts_insert_own"
  ON public.cover_letter_drafts
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "cover_letter_drafts_update_own" ON public.cover_letter_drafts;
CREATE POLICY "cover_letter_drafts_update_own"
  ON public.cover_letter_drafts
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "cover_letter_drafts_delete_own" ON public.cover_letter_drafts;
CREATE POLICY "cover_letter_drafts_delete_own"
  ON public.cover_letter_drafts
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);
