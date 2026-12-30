-- RTR follow-up notifications: schedule tracking, browser push subscriptions,
-- atomic claim RPC, and a pg_cron dispatcher that drives the Next.js webhook.
--
-- The follow-up reminder is delivered to the *user who recorded the RTR*
-- (rtr_documents.uploaded_by) over two channels: their connected Gmail and Web Push.

-- ---------------------------------------------------------------------------
-- 1. Schedule-tracking columns on rtr_documents
-- ---------------------------------------------------------------------------
ALTER TABLE public.rtr_documents
  ADD COLUMN IF NOT EXISTS next_follow_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_follow_up_at timestamptz;

COMMENT ON COLUMN public.rtr_documents.next_follow_up_at IS
  'When the next follow-up reminder is due. Maintained from follow_up_days by trg_rtr_follow_up_schedule and advanced by claim_due_rtr_follow_ups.';
COMMENT ON COLUMN public.rtr_documents.last_follow_up_at IS
  'When the last follow-up reminder was sent.';

-- Seed the first due time for any existing agreement that already has an interval.
UPDATE public.rtr_documents
SET next_follow_up_at = now() + make_interval(days => follow_up_days)
WHERE follow_up_days IS NOT NULL
  AND follow_up_days > 0
  AND next_follow_up_at IS NULL;

-- Keep next_follow_up_at consistent with follow_up_days across every write path
-- (dashboard API, OCR, and the submission RPCs) without touching each caller.
CREATE OR REPLACE FUNCTION public.rtr_follow_up_schedule()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.follow_up_days IS NOT NULL AND NEW.follow_up_days > 0 AND NEW.next_follow_up_at IS NULL THEN
      NEW.next_follow_up_at := now() + make_interval(days => NEW.follow_up_days);
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: only react when the interval itself changed, so the dispatcher's own
  -- advance of next_follow_up_at (interval unchanged) is never clobbered.
  IF NEW.follow_up_days IS DISTINCT FROM OLD.follow_up_days THEN
    IF NEW.follow_up_days IS NULL OR NEW.follow_up_days <= 0 THEN
      NEW.next_follow_up_at := NULL;
    ELSIF NEW.next_follow_up_at IS NOT DISTINCT FROM OLD.next_follow_up_at THEN
      NEW.next_follow_up_at := now() + make_interval(days => NEW.follow_up_days);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rtr_follow_up_schedule ON public.rtr_documents;
CREATE TRIGGER trg_rtr_follow_up_schedule
  BEFORE INSERT OR UPDATE OF follow_up_days, next_follow_up_at ON public.rtr_documents
  FOR EACH ROW EXECUTE FUNCTION public.rtr_follow_up_schedule();

CREATE INDEX IF NOT EXISTS idx_rtr_documents_next_follow_up
  ON public.rtr_documents (next_follow_up_at)
  WHERE follow_up_days IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Web Push subscriptions (owner-scoped)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (user_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON public.push_subscriptions (user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Authenticated callers may only see and manage their own subscriptions. The
-- service-role webhook bypasses RLS to fan out notifications.
DROP POLICY IF EXISTS "push_subscriptions_select_own" ON public.push_subscriptions;
CREATE POLICY "push_subscriptions_select_own" ON public.push_subscriptions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "push_subscriptions_insert_own" ON public.push_subscriptions;
CREATE POLICY "push_subscriptions_insert_own" ON public.push_subscriptions
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "push_subscriptions_delete_own" ON public.push_subscriptions;
CREATE POLICY "push_subscriptions_delete_own" ON public.push_subscriptions
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 3. Atomic claim of due follow-ups
-- ---------------------------------------------------------------------------
-- Selects due agreements, advances their schedule in the same statement (so
-- overlapping dispatcher runs can never double-send), and returns the display
-- and recipient fields the webhook needs. Terminal/expired RTRs are skipped.
CREATE OR REPLACE FUNCTION public.claim_due_rtr_follow_ups(p_limit integer DEFAULT 50)
RETURNS TABLE (
  rtr_id uuid,
  candidate_id uuid,
  owner_user_id uuid,
  owner_email text,
  candidate_name text,
  company_name text,
  job_title text,
  vendor_name text,
  follow_up_days integer,
  expiration_date date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT d.id
    FROM public.rtr_documents d
    WHERE d.follow_up_days IS NOT NULL
      AND d.follow_up_days > 0
      AND d.next_follow_up_at IS NOT NULL
      AND d.next_follow_up_at <= now()
      AND (d.expiration_date IS NULL OR d.expiration_date >= current_date)
    ORDER BY d.next_follow_up_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  ),
  upd AS (
    UPDATE public.rtr_documents d
    SET last_follow_up_at = now(),
        next_follow_up_at = now() + make_interval(days => d.follow_up_days),
        updated_at = now()
    FROM due
    WHERE d.id = due.id
    RETURNING d.id, d.candidate_id, d.uploaded_by, d.submission_id, d.vendor_name, d.follow_up_days, d.expiration_date
  )
  SELECT
    u.id,
    u.candidate_id,
    u.uploaded_by,
    c.email,
    c.full_name,
    s.company_name,
    s.job_title,
    u.vendor_name,
    u.follow_up_days,
    u.expiration_date
  FROM upd u
  LEFT JOIN public.job_submissions s ON s.id = u.submission_id
  LEFT JOIN public.candidates c ON c.id = u.candidate_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_rtr_follow_ups(integer) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. pg_cron dispatcher -> Next.js webhook
-- ---------------------------------------------------------------------------
-- Reuses the same origin + bearer secret already configured for background
-- tasks (app_private.worker_settings), swapping the path to the RTR webhook.
CREATE OR REPLACE FUNCTION public.cron_dispatch_rtr_follow_ups()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'app_private', 'net', 'pg_temp'
AS $$
DECLARE
  v_settings app_private.worker_settings;
  v_url text;
  v_due integer;
BEGIN
  SELECT count(*) INTO v_due
  FROM public.rtr_documents d
  WHERE d.follow_up_days IS NOT NULL
    AND d.follow_up_days > 0
    AND d.next_follow_up_at IS NOT NULL
    AND d.next_follow_up_at <= now()
    AND (d.expiration_date IS NULL OR d.expiration_date >= current_date);

  IF v_due = 0 THEN
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled OR coalesce(v_settings.webhook_url, '') = '' THEN
    RETURN;
  END IF;

  v_url := replace(v_settings.webhook_url, 'process-task', 'rtr-follow-up');

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_settings.webhook_secret
    ),
    body := jsonb_build_object('trigger', 'cron')
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to dispatch RTR follow-up webhook via pg_net: %', SQLERRM;
END;
$$;

SELECT cron.schedule(
  'dispatch-rtr-follow-ups',
  '*/15 * * * *',
  'SELECT public.cron_dispatch_rtr_follow_ups();'
);
