-- Dead-letter table for background tasks that exhaust their retry budget.
--
-- Before this migration a task that hit attempts >= 3 was only marked failed on its
-- own row, so poison tasks had no dedicated place to inspect or replay.
--
--   public.task_dead_letters        one row per terminal failure (unique per task)
--   public.replay_dead_letter()     re-queue a dead task (resets attempts and lease)
--   finish_task()                   adds a DLQ row whenever it marks a task failed
--   cron_recover_stuck_background_tasks() adds a DLQ row for lease-expired tasks
--
-- Additive and re-runnable. Never edits previously applied migrations.

BEGIN;

CREATE TABLE IF NOT EXISTS public.task_dead_letters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL UNIQUE REFERENCES public.background_tasks(id) ON DELETE CASCADE,
  actor_id uuid,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  failed_at timestamptz NOT NULL DEFAULT now(),
  replayed_at timestamptz
);

CREATE INDEX IF NOT EXISTS task_dead_letters_failed_at_idx
  ON public.task_dead_letters (failed_at DESC);

ALTER TABLE public.task_dead_letters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "task_dead_letters_owner_select" ON public.task_dead_letters;
CREATE POLICY "task_dead_letters_owner_select"
  ON public.task_dead_letters FOR SELECT TO authenticated
  USING (actor_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "task_dead_letters_service_role_all" ON public.task_dead_letters;
CREATE POLICY "task_dead_letters_service_role_all"
  ON public.task_dead_letters FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.task_dead_letters FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.task_dead_letters TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_dead_letters TO service_role;

-- Terminal failure from the worker path: p_error IS NOT NULL and either not
-- transient or retries exhausted. Mirrors finish_task's state expression.
CREATE OR REPLACE FUNCTION public.finish_task(p_task uuid, p_lease uuid, p_result jsonb, p_error text, p_transient boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_task public.background_tasks%ROWTYPE;
BEGIN
  PERFORM check_task_lease(p_task, p_lease);
  UPDATE background_tasks
  SET status = CASE WHEN p_error IS NULL THEN 'succeeded'
                    WHEN p_transient AND attempts < 3 THEN 'queued'
                    ELSE 'failed' END,
      result = p_result,
      error = p_error,
      available_at = now() + make_interval(secs => 30 * attempts * attempts),
      lease_until = NULL,
      lease_token = NULL,
      updated_at = now()
  WHERE id = p_task
  RETURNING * INTO v_task;

  IF v_task.status = 'failed' THEN
    INSERT INTO public.task_dead_letters (task_id, actor_id, kind, payload, error, attempts)
    VALUES (v_task.id, v_task.actor_id, v_task.kind, v_task.payload, v_task.error, v_task.attempts)
    ON CONFLICT (task_id) DO UPDATE SET
      error = EXCLUDED.error,
      attempts = EXCLUDED.attempts,
      failed_at = now(),
      replayed_at = NULL;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cron_recover_stuck_background_tasks()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'app_private', 'net', 'pg_temp'
AS $function$
DECLARE
  v_task record;
  v_settings app_private.worker_settings;
BEGIN
  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled THEN RETURN; END IF;

  -- 1. Mark as failed if lease expired and attempt limit (3) was reached,
  --    and record each one in the dead-letter table.
  WITH failed_tasks AS (
    UPDATE background_tasks
    SET status = 'failed',
        error = 'Retry limit reached after worker lease expiration',
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE status = 'running' AND lease_until < now() AND attempts >= 3
    RETURNING id, actor_id, kind, payload, error, attempts
  )
  INSERT INTO public.task_dead_letters (task_id, actor_id, kind, payload, error, attempts)
  SELECT id, actor_id, kind, payload, error, attempts FROM failed_tasks
  ON CONFLICT (task_id) DO UPDATE SET
    error = EXCLUDED.error,
    attempts = EXCLUDED.attempts,
    failed_at = now(),
    replayed_at = NULL;

  -- 2. Re-queue tasks whose worker lease timed out and attempts < 3
  UPDATE background_tasks
  SET status = 'queued',
      lease_token = NULL,
      lease_until = NULL,
      available_at = now(),
      updated_at = now()
  WHERE status = 'running' AND lease_until < now() AND attempts < 3;

  -- 3. Re-dispatch tasks that have stayed in 'queued' status past available_at and updated_at > 3 mins
  FOR v_task IN
    SELECT id, kind
    FROM background_tasks
    WHERE status = 'queued'
      AND available_at <= now()
      AND updated_at < now() - interval '3 minutes'
    ORDER BY available_at ASC
    LIMIT 10
  LOOP
    PERFORM net.http_post(
      url := v_settings.webhook_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_settings.webhook_secret
      ),
      body := jsonb_build_object(
        'table', 'background_tasks',
        'record', jsonb_build_object('id', v_task.id, 'kind', v_task.kind)
      )
    );
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.replay_dead_letter(p_task_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', pg_temp
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  IF p_task_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.background_tasks
  SET status = 'queued',
      attempts = 0,
      available_at = now(),
      lease_token = NULL,
      lease_until = NULL,
      error = NULL,
      result = NULL,
      updated_at = now()
  WHERE id = p_task_id
    AND EXISTS (SELECT 1 FROM public.task_dead_letters WHERE task_id = p_task_id);

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RETURN false;
  END IF;

  UPDATE public.task_dead_letters
  SET replayed_at = now()
  WHERE task_id = p_task_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.replay_dead_letter(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replay_dead_letter(uuid) TO service_role;

COMMIT;
