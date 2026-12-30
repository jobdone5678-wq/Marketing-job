-- Single-RPC health snapshot for /api/health.
--
-- Aggregates the signals the worker and cache stack already emit:
--   background_tasks counts by status, stale leases, dead-letter count,
--   outbox backlog, request cache rows, rate-limit buckets, and the last
--   pg_cron run per scheduled job when cron.job_run_details is available.
--
-- Service-role only. Additive and re-runnable.

BEGIN;

CREATE OR REPLACE FUNCTION public.health_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  v_tasks jsonb := '{}'::jsonb;
  v_stale_leases integer := 0;
  v_dead_letters integer := 0;
  v_outbox jsonb := '{}'::jsonb;
  v_cache_rows integer := 0;
  v_rate_limit_rows integer := 0;
  v_cron jsonb := '[]'::jsonb;
BEGIN
  SELECT COALESCE(jsonb_object_agg(status, n), '{}'::jsonb) INTO v_tasks
  FROM (
    SELECT status, count(*)::int AS n
    FROM public.background_tasks
    GROUP BY status
  ) s;

  SELECT count(*)::int INTO v_stale_leases
  FROM public.background_tasks
  WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until < now();

  SELECT count(*)::int INTO v_dead_letters
  FROM public.task_dead_letters
  WHERE replayed_at IS NULL;

  SELECT COALESCE(jsonb_object_agg(status, n), '{}'::jsonb) INTO v_outbox
  FROM (
    SELECT status, count(*)::int AS n
    FROM public.outbox_events
    WHERE status IN ('pending', 'processing', 'failed')
    GROUP BY status
  ) o;

  SELECT count(*)::int INTO v_cache_rows FROM app_private.request_cache;
  SELECT count(*)::int INTO v_rate_limit_rows FROM app_private.rate_limits;

  IF to_regclass('cron.job_run_details') IS NOT NULL THEN
    BEGIN
      EXECUTE $q$
        SELECT COALESCE(jsonb_agg(row_to_json(j) ORDER BY j.jobname), '[]'::jsonb)
        FROM (
          SELECT DISTINCT ON (jobname)
            jobname,
            status,
            runid,
            start_time,
            end_time
          FROM cron.job_run_details
          ORDER BY jobname, start_time DESC
        ) j
      $q$ INTO v_cron;
    EXCEPTION WHEN OTHERS THEN
      v_cron := '[]'::jsonb;
    END;
  END IF;

  RETURN jsonb_build_object(
    'checked_at', now(),
    'background_tasks', v_tasks,
    'stale_leases', v_stale_leases,
    'dead_letters', v_dead_letters,
    'outbox', v_outbox,
    'request_cache_rows', v_cache_rows,
    'rate_limit_rows', v_rate_limit_rows,
    'cron', v_cron
  );
END;
$$;

REVOKE ALL ON FUNCTION public.health_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.health_snapshot() TO service_role;

COMMIT;
