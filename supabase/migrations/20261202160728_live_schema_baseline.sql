-- Live Supabase schema baseline after legacy cleanup, 2026-12-02.
-- Apply to a fresh Supabase database with its managed auth and storage schemas.
-- The linked live project already has this schema. Do not apply this baseline there.
-- Auth users, application records, storage objects, and secret values are excluded.
BEGIN;
SET LOCAL check_function_bodies = false;
SET LOCAL search_path = pg_catalog;

-- Namespaces and extensions
CREATE SCHEMA IF NOT EXISTS "extensions";
CREATE SCHEMA IF NOT EXISTS "vault";
CREATE SCHEMA IF NOT EXISTS "app_private";
CREATE SCHEMA IF NOT EXISTS "private";
ALTER SCHEMA "app_private" OWNER TO postgres;
ALTER SCHEMA "private" OWNER TO postgres;
CREATE EXTENSION IF NOT EXISTS "btree_gist" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "pg_trgm" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";
CREATE EXTENSION IF NOT EXISTS "vector" WITH SCHEMA "extensions";

-- Types, sequences, and tables
CREATE TYPE "public"."account_status" AS ENUM ('active', 'pending', 'suspended', 'rejected');
CREATE TYPE "public"."app_role" AS ENUM ('candidate');
CREATE TYPE "public"."submission_status" AS ENUM ('Applied', 'Vendor_Screening', 'Submitted_to_Client', 'Interview_Scheduled', 'Round_1', 'Round_2', 'Offer_Received', 'Rejected', 'No_Response', 'Draft');
CREATE SEQUENCE "public"."application_receipt_order" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE;
CREATE TABLE "app_private"."worker_settings" (
  "id" boolean NOT NULL,
  "webhook_url" text NOT NULL,
  "webhook_secret" text NOT NULL,
  "enabled" boolean NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "private"."user_ai_provider_secrets" (
  "user_id" uuid NOT NULL,
  "encrypted_api_key" text NOT NULL,
  "iv" text NOT NULL,
  "auth_tag" text NOT NULL,
  "key_origin" text NOT NULL,
  "encryption_version" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."application_answer_snapshots" (
  "id" uuid NOT NULL,
  "intent_id" uuid,
  "submission_id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "event_key" uuid NOT NULL,
  "revision" integer NOT NULL,
  "portal" text NOT NULL,
  "portal_url" text NOT NULL,
  "profile_version" integer,
  "answers" jsonb NOT NULL,
  "observed_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."application_intents" (
  "id" uuid NOT NULL,
  "owner_id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "job_id" uuid NOT NULL,
  "submission_id" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."audit_events" (
  "id" uuid NOT NULL,
  "actor_id" uuid,
  "action" text NOT NULL,
  "subject_id" uuid,
  "created_at" timestamp with time zone NOT NULL,
  "metadata" jsonb NOT NULL
);
CREATE TABLE "public"."background_tasks" (
  "id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "payload" jsonb NOT NULL,
  "idempotency_key" text NOT NULL,
  "status" text NOT NULL,
  "attempts" integer NOT NULL,
  "available_at" timestamp with time zone NOT NULL,
  "lease_token" uuid,
  "lease_until" timestamp with time zone,
  "result" jsonb,
  "error" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."browser_capture_events" (
  "id" uuid NOT NULL,
  "intent_id" uuid NOT NULL,
  "event_key" uuid NOT NULL,
  "status" text NOT NULL,
  "attempt" integer NOT NULL,
  "source" text NOT NULL,
  "evidence" text NOT NULL,
  "url" text NOT NULL,
  "observed_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "receipt_order" bigint
);
CREATE TABLE "public"."candidate_documents" (
  "id" uuid NOT NULL,
  "owner_id" uuid NOT NULL,
  "candidate_id" uuid,
  "candidate_version" integer,
  "object_path" text NOT NULL,
  "filename" text NOT NULL,
  "content_hash" text NOT NULL,
  "consent_at" timestamp with time zone NOT NULL,
  "status" text NOT NULL,
  "task_id" uuid,
  "error" text,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."candidate_matches" (
  "id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "job_id" uuid NOT NULL,
  "candidate_version" integer NOT NULL,
  "job_version" integer NOT NULL,
  "data" jsonb NOT NULL,
  "model" text NOT NULL,
  "prompt_version" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."candidate_shares" (
  "id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "recipient_id" uuid NOT NULL,
  "pushed_by" uuid NOT NULL,
  "label" text,
  "share_token" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);
CREATE TABLE "public"."candidates" (
  "id" uuid NOT NULL,
  "user_id" uuid,
  "full_name" text NOT NULL,
  "phone" text,
  "email" text,
  "linkedin_url" text,
  "current_city" text,
  "current_state" text,
  "full_address" text,
  "visa_status" text,
  "authorized_in_usa" boolean,
  "need_sponsorship_now" boolean,
  "need_sponsorship_future" boolean,
  "current_employer" text,
  "current_job_title" text,
  "employment_status" text,
  "total_experience_years" text,
  "relevant_experience_years" text,
  "notice_period" text,
  "available_to_join" text,
  "interview_availability" text,
  "open_to_relocation" boolean,
  "preferred_work_type" text,
  "preferred_locations" text,
  "current_salary" text,
  "expected_salary" text,
  "employment_types" text[],
  "highest_qualification" text,
  "university_name" text,
  "graduation_year" text,
  "target_job_titles" text,
  "primary_skills" text,
  "secondary_skills" text,
  "certifications" text,
  "resume_url" text,
  "is_active_bench" boolean NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "version" integer NOT NULL,
  "provenance_status" text NOT NULL,
  "confirmed_facts" jsonb NOT NULL,
  "employment_history" jsonb NOT NULL,
  "education_history" jsonb NOT NULL,
  "evidence" jsonb NOT NULL,
  "created_by" uuid,
  "work_authorization" text
);
CREATE TABLE "public"."demographic_preferences" (
  "user_id" uuid NOT NULL,
  "enabled" boolean NOT NULL,
  "answers" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."email_confirmation_events" (
  "id" uuid NOT NULL,
  "receipt_id" uuid NOT NULL,
  "submission_id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "evidence_source" text NOT NULL,
  "observed_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."email_connections" (
  "id" uuid NOT NULL,
  "owner_id" uuid NOT NULL,
  "provider" text NOT NULL,
  "mailbox_email" text NOT NULL,
  "refresh_token_encrypted" text NOT NULL,
  "status" text NOT NULL,
  "sender_domains" text[] NOT NULL,
  "sync_after" timestamp with time zone NOT NULL,
  "sync_page_token" text,
  "sync_window_end" timestamp with time zone,
  "sync_lease_until" timestamp with time zone,
  "sync_lease_token" uuid,
  "last_synced_at" timestamp with time zone,
  "last_attempted_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."email_receipts" (
  "id" uuid NOT NULL,
  "owner_id" uuid NOT NULL,
  "connection_id" uuid,
  "message_key" text NOT NULL,
  "source" text NOT NULL,
  "sender" text NOT NULL,
  "recipients" text[] NOT NULL,
  "subject" text NOT NULL,
  "received_at" timestamp with time zone NOT NULL,
  "body_text" text NOT NULL,
  "disposition" text NOT NULL,
  "extracted_company" text,
  "extracted_job_title" text,
  "candidate_id" uuid,
  "submission_id" uuid,
  "review_reason" text NOT NULL,
  "reviewed_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."experience_atoms" (
  "id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "employment_id" uuid,
  "claim" text NOT NULL,
  "claim_key" text NOT NULL,
  "context" text NOT NULL,
  "metrics" text[] NOT NULL,
  "skills" text[] NOT NULL,
  "provenance" text NOT NULL,
  "source_ref" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."experience_employments" (
  "id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "company" text NOT NULL,
  "role" text NOT NULL,
  "location" text NOT NULL,
  "is_current" boolean NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "summary" text NOT NULL,
  "link" text NOT NULL,
  "stack" text[] NOT NULL,
  "period_start_year" integer,
  "period_start_month" smallint,
  "period_end_year" integer,
  "period_end_month" smallint,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."extension_credentials" (
  "id" uuid NOT NULL,
  "owner_id" uuid NOT NULL,
  "token_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."extension_submission_events" (
  "event_key" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "submission_id" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "intent_id" uuid,
  "posting_url" text,
  "receipt_source" text,
  "receipt_order" bigint
);
CREATE TABLE "public"."job_requirements" (
  "job_id" uuid NOT NULL,
  "job_version" integer NOT NULL,
  "task_id" uuid NOT NULL,
  "data" jsonb,
  "model" text,
  "prompt_version" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."job_sources" (
  "id" uuid NOT NULL,
  "provider" text NOT NULL,
  "board_slug" text NOT NULL,
  "company" text NOT NULL,
  "enabled" boolean NOT NULL,
  "created_by" uuid,
  "last_checked_at" timestamp with time zone,
  "last_success_at" timestamp with time zone,
  "health" text NOT NULL,
  "error" text,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."job_submissions" (
  "id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "submission_date" date NOT NULL,
  "company_name" text NOT NULL,
  "job_title" text NOT NULL,
  "job_url" text,
  "portal_source" text,
  "job_location" text,
  "vendor_company" text,
  "vendor_contact_name" text,
  "vendor_contact_email" text,
  "vendor_contact_phone" text,
  "submitted_rate" text,
  "client_pay_rate" text,
  "status" public.submission_status NOT NULL,
  "interview_time" timestamp with time zone,
  "interview_mode" text,
  "interview_meeting_link" text,
  "notes" text,
  "duplicate_flag" boolean NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "capture_status" text,
  "email_confirmed_at" timestamp with time zone,
  "vendor_id" uuid,
  "job_id" uuid,
  "applied_resume" jsonb,
  "rtr_document" jsonb,
  "source_type" text,
  "applied_resume_event_key" uuid,
  "applied_resume_receipt_order" bigint
);
CREATE TABLE "public"."jobs" (
  "id" uuid NOT NULL,
  "source_id" uuid,
  "external_id" text NOT NULL,
  "title" text NOT NULL,
  "company" text NOT NULL,
  "source_url" text NOT NULL,
  "application_url" text NOT NULL,
  "location" text,
  "department" text,
  "description" text NOT NULL,
  "description_html" text NOT NULL,
  "employment_type" text NOT NULL,
  "employment_evidence" text,
  "arrangements" jsonb,
  "compensation" jsonb,
  "content_hash" text NOT NULL,
  "version" integer NOT NULL,
  "state" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "posted_at" timestamp with time zone,
  "closes_at" timestamp with time zone,
  "is_external" boolean NOT NULL,
  "portal_source" text,
  "extracted_skills" text[]
);
CREATE TABLE "public"."outside_jobs" (
  "id" uuid NOT NULL,
  "candidate_id" uuid,
  "submission_id" uuid,
  "title" text NOT NULL,
  "company" text NOT NULL,
  "job_url" text NOT NULL,
  "portal_source" text,
  "location" text,
  "department" text,
  "employment_type" text,
  "description" text,
  "description_html" text,
  "match_score" numeric,
  "matched_skills" text[],
  "missing_skills" text[],
  "extracted_skills" text[],
  "ats_analysis" jsonb,
  "answers" jsonb,
  "applied_resume" jsonb,
  "status" text NOT NULL,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "external_id" text,
  "application_url" text,
  "compensation" jsonb,
  "arrangements" jsonb,
  "content_hash" text,
  "posted_at" timestamp with time zone,
  "closes_at" timestamp with time zone,
  "capture_owner_id" uuid
);
CREATE TABLE "public"."portal_job_captures" (
  "owner_id" uuid NOT NULL,
  "job_id" uuid NOT NULL,
  "details" jsonb NOT NULL,
  "captured_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."profiles" (
  "id" uuid NOT NULL,
  "email" text NOT NULL,
  "full_name" text,
  "role" public.app_role NOT NULL,
  "status" public.account_status NOT NULL,
  "phone" text,
  "company_name" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "contacts" jsonb NOT NULL,
  "resume_object_key" text,
  "resume_uploaded_at" timestamp with time zone,
  "photo_object_key" text,
  "photo_uploaded_at" timestamp with time zone,
  "resume_structured" jsonb,
  "candidate_contacts" jsonb,
  "resume_ats_analysis" jsonb,
  "resume_structured_model" text,
  "resume_structured_uploaded_at" timestamp with time zone,
  "resume_countries" text[],
  "resume_regions" text[],
  "resume_cities" text[],
  "resume_extract_status" text,
  "resume_extract_detail" text,
  "resume_extract_for" timestamp with time zone
);
CREATE TABLE "public"."provider_usage" (
  "id" uuid NOT NULL,
  "task_id" uuid,
  "model" text NOT NULL,
  "status" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."resume_extractions" (
  "id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "data" jsonb NOT NULL,
  "model" text NOT NULL,
  "prompt_version" text NOT NULL,
  "schema_version" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."rtr_documents" (
  "id" uuid NOT NULL,
  "submission_id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "base64" text,
  "document_url" text,
  "vendor_id" uuid,
  "vendor_name" text,
  "vendor_contact_name" text,
  "vendor_contact_email" text,
  "vendor_contact_phone" text,
  "rtr_type" text,
  "rtr_status" text,
  "rtr_date" date,
  "expiration_date" date,
  "hourly_rate" numeric(10,2),
  "daily_rate" numeric(10,2),
  "weekly_rate" numeric(10,2),
  "monthly_rate" numeric(10,2),
  "annual_rate" numeric(12,2),
  "currency" character(3),
  "notes" text,
  "uploaded_by" uuid,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."screening_answer_bank" (
  "id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "topic" text NOT NULL,
  "question" text NOT NULL,
  "answer" text NOT NULL,
  "provenance" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."screening_answers" (
  "user_id" uuid NOT NULL,
  "authorized_countries" text[],
  "visa_sponsorship_needed" boolean,
  "desired_salary_amount" integer,
  "desired_salary_currency" text,
  "desired_salary_period" text,
  "notice_period_days" integer,
  "willing_to_relocate" boolean,
  "age_18_or_older" boolean,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "privacy_consent" boolean
);
CREATE TABLE "public"."source_sync_runs" (
  "id" uuid NOT NULL,
  "source_id" uuid NOT NULL,
  "task_id" uuid,
  "complete" boolean NOT NULL,
  "count" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."submission_packets" (
  "id" uuid NOT NULL,
  "candidate_id" uuid NOT NULL,
  "job_id" uuid NOT NULL,
  "candidate_version" integer NOT NULL,
  "job_version" integer NOT NULL,
  "data" jsonb NOT NULL,
  "submission_id" uuid,
  "task_id" uuid,
  "created_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."user_ai_provider_configs" (
  "user_id" uuid NOT NULL,
  "mode" text NOT NULL,
  "provider" text NOT NULL,
  "base_url" text,
  "model_id" text,
  "routing" text,
  "credential_source" text,
  "config_version" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."user_ai_provider_secrets" (
  "user_id" uuid NOT NULL,
  "encrypted_api_key" text NOT NULL,
  "iv" text NOT NULL,
  "auth_tag" text NOT NULL,
  "key_origin" text NOT NULL,
  "encryption_version" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."user_profiles" (
  "user_id" uuid NOT NULL,
  "specializations" text[] NOT NULL,
  "skills" text[] NOT NULL,
  "seniorities" text[] NOT NULL,
  "excluded_skills" text[] NOT NULL,
  "excluded_sources" text[] NOT NULL,
  "excluded_companies" text[] NOT NULL,
  "location_preferences" jsonb,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "job_languages" text[] NOT NULL
);
CREATE TABLE "public"."vendors" (
  "id" uuid NOT NULL,
  "name" text NOT NULL,
  "data" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
);
CREATE TABLE "public"."workspace_settings" (
  "id" boolean NOT NULL,
  "ai_daily_limit" integer NOT NULL,
  "source_sync_minutes" integer NOT NULL,
  "company_name" text,
  "updated_at" timestamp with time zone NOT NULL
);

-- Routines and column defaults
CREATE OR REPLACE FUNCTION app_private.can_read_candidate_application(p_candidate uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.candidate_actor_can_access((SELECT auth.uid()), p_candidate);
$function$;
CREATE OR REPLACE FUNCTION public.advance_job_content_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF (NEW.title,NEW.company,NEW.description,NEW.content_hash,NEW.application_url,NEW.source_url,NEW.employment_type)
  IS DISTINCT FROM (OLD.title,OLD.company,OLD.description,OLD.content_hash,OLD.application_url,OLD.source_url,OLD.employment_type) THEN
  NEW.version:=greatest(OLD.version+1,NEW.version);NEW.updated_at:=now();
 ELSE NEW.version:=greatest(OLD.version,NEW.version); END IF;
 RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.candidate_actor_can_access(p_actor uuid, p_candidate uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles actor
    JOIN public.candidates candidate ON candidate.id = p_candidate
    WHERE actor.id = p_actor AND actor.status = 'active' AND actor.role = 'candidate'
      AND (
        candidate.user_id = actor.id
        OR lower(trim(COALESCE(candidate.email, ''))) = lower(trim(COALESCE(actor.email, '')))
        OR EXISTS (
          SELECT 1 FROM public.candidate_shares cs
          WHERE cs.candidate_id = p_candidate AND cs.recipient_id = actor.id AND cs.revoked_at IS NULL
        )
      )
  );
$function$;
CREATE OR REPLACE FUNCTION public.candidate_actor_can_share(p_actor uuid, p_candidate uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor public.profiles; candidate public.candidates;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active' AND role IN ('candidate');
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO candidate FROM public.candidates WHERE id=p_candidate;
  IF NOT FOUND OR candidate.provenance_status <> 'confirmed' THEN RETURN false; END IF;
  RETURN candidate.user_id = p_actor;
END;
$function$;
CREATE OR REPLACE FUNCTION public.candidate_recipient_is_client(p_recipient uuid, p_candidate uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE recipient public.profiles; candidate public.candidates;
BEGIN
  SELECT * INTO recipient FROM public.profiles WHERE id=p_recipient AND status='active' AND role='client';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT user_id INTO candidate FROM public.candidates WHERE id=p_candidate;
  RETURN candidate IS NULL OR candidate.user_id = p_recipient;
END;
$function$;
CREATE OR REPLACE FUNCTION public.candidate_resume_object_can_access(p_object_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.candidate_documents document
    JOIN public.profiles actor ON actor.id = auth.uid() AND actor.status = 'active' AND actor.role IN ('candidate')
    WHERE document.object_path = p_object_path AND document.status <> 'deleted'
      AND (
        document.owner_id = actor.id AND document.candidate_id IS NULL
        OR public.candidate_actor_can_access(actor.id, document.candidate_id)
      )
  )
$function$;
CREATE OR REPLACE FUNCTION public.candidate_staff_can_access(p_candidate uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT app_private.can_read_candidate_application(p_candidate);
$function$;
CREATE OR REPLACE FUNCTION public.check_duplicate_submission()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    prior_count INT;
BEGIN
    SELECT COUNT(*) INTO prior_count
    FROM public.job_submissions
    WHERE candidate_id = NEW.candidate_id
      AND lower(trim(company_name)) = lower(trim(NEW.company_name))
      AND submission_date >= (CURRENT_DATE - INTERVAL '30 days')
      AND id != COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

    IF prior_count > 0 THEN
        NEW.duplicate_flag := true;
    ELSE
        NEW.duplicate_flag := false;
    END IF;

    RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.check_task_lease(p_task uuid, p_lease uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM 1 FROM background_tasks task JOIN profiles profile ON profile.id=task.actor_id WHERE task.id=p_task AND task.status='running'
    AND task.lease_token=p_lease AND task.lease_until>now() AND profile.status='active' FOR UPDATE OF task;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active task lease required';END IF;
END; $function$;
CREATE OR REPLACE FUNCTION public.claim_email_sync(p_connection uuid, p_owner uuid, p_lease uuid)
 RETURNS SETOF public.email_connections
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  UPDATE public.email_connections SET sync_lease_until=now()+interval '5 minutes',sync_lease_token=p_lease,last_attempted_at=now()
    WHERE id=p_connection AND owner_id=p_owner AND status='connected'
    AND (sync_lease_until IS NULL OR sync_lease_until < now())
    AND EXISTS(SELECT 1 FROM public.profiles WHERE id=p_owner AND role IN ('candidate') AND status='active')
    RETURNING *;
$function$;
CREATE OR REPLACE FUNCTION public.claim_job_requirements(p_task uuid, p_lease uuid, p_job uuid, p_version integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE existing job_requirements;
BEGIN
  PERFORM check_task_lease(p_task,p_lease);
  PERFORM 1 FROM jobs WHERE id=p_job AND version=p_version FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job changed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM background_tasks WHERE id=p_task AND kind='candidate_match' AND payload->>'jobId'=p_job::text) THEN
    RAISE EXCEPTION 'Invalid requirement task';
  END IF;
  SELECT * INTO existing FROM job_requirements WHERE job_id=p_job AND job_version=p_version AND prompt_version='requirements-v1' FOR UPDATE;
  IF FOUND THEN
    IF existing.data IS NOT NULL THEN RETURN false; END IF;
    IF existing.task_id<>p_task AND EXISTS(SELECT 1 FROM background_tasks WHERE id=existing.task_id AND status='running' AND lease_until>now()) THEN
      RAISE EXCEPTION 'Requirements are processing';
    END IF;
    UPDATE job_requirements SET task_id=p_task WHERE job_id=p_job AND job_version=p_version AND prompt_version='requirements-v1';
  ELSE
    INSERT INTO job_requirements(job_id,job_version,task_id) VALUES(p_job,p_version,p_task);
  END IF;
  RETURN true;
END;$function$;
CREATE OR REPLACE FUNCTION public.claim_specific_task(p_task uuid, p_lease uuid)
 RETURNS SETOF public.background_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;
BEGIN
 IF p_lease IS NULL THEN RAISE EXCEPTION 'Lease token required'; END IF;
 SELECT task.id INTO target FROM public.background_tasks task JOIN public.profiles profile ON profile.id=task.actor_id
 WHERE task.id=p_task AND profile.status='active' AND task.attempts<3
 AND ((task.status='queued' AND task.available_at<=now()) OR (task.status='running' AND task.lease_until<now()))
 FOR UPDATE OF task SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE public.background_tasks SET status='running',attempts=attempts+1,lease_token=p_lease,
 lease_until=now()+interval '3 minutes',updated_at=now() WHERE id=target RETURNING *;
END; $function$;
CREATE OR REPLACE FUNCTION public.claim_task(p_lease uuid)
 RETURNS SETOF public.background_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid; BEGIN
  UPDATE background_tasks SET status='failed',error='Retry limit reached after worker interruption',lease_token=NULL,lease_until=NULL
    WHERE status='running' AND lease_until<now() AND attempts>=3;
  SELECT task.id INTO target FROM background_tasks task JOIN profiles profile ON profile.id=task.actor_id
    WHERE profile.status='active' AND task.attempts<3 AND (task.status='queued' AND task.available_at<=now() OR task.status='running' AND task.lease_until<now())
    ORDER BY task.available_at,task.created_at FOR UPDATE OF task SKIP LOCKED LIMIT 1;
  RETURN QUERY UPDATE background_tasks SET status='running',attempts=attempts+1,lease_token=p_lease,lease_until=now()+interval '3 minutes',updated_at=now() WHERE id=target RETURNING *;
END; $function$;
CREATE OR REPLACE FUNCTION public.confirm_email_receipt(p_owner uuid, p_receipt uuid, p_candidate uuid, p_company text, p_title text, p_submission uuid DEFAULT NULL::uuid, p_manual boolean DEFAULT true)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.email_receipts; target uuid; existing_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_owner AND status = 'active' AND role IN ('candidate')) THEN
    RAISE EXCEPTION 'Active mailbox account required';
  END IF;
  SELECT * INTO r FROM public.email_receipts WHERE id = p_receipt AND owner_id = p_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Receipt not found'; END IF;
  IF r.disposition = 'confirmed' THEN RETURN r.submission_id; END IF;
  IF r.disposition = 'dismissed' THEN RAISE EXCEPTION 'Dismissed receipt cannot be confirmed'; END IF;
  IF NOT public.email_candidate_access(p_owner,p_candidate) THEN RAISE EXCEPTION 'Candidate access denied'; END IF;
  IF length(trim(p_company)) NOT BETWEEN 1 AND 160 OR length(trim(p_title)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Company and job title are required'; END IF;
  -- Serialize matching application writes for receipts from multiple mailboxes.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_candidate::text || lower(trim(p_company)) || lower(trim(p_title)), 0));
  target := p_submission;
  IF target IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.job_submissions WHERE id = target AND candidate_id = p_candidate
        AND lower(trim(company_name)) = lower(trim(p_company)) AND lower(trim(job_title)) = lower(trim(p_title))) THEN
      RAISE EXCEPTION 'Selected submission does not match candidate, company and role';
    END IF;
  ELSE
    SELECT count(*), (array_agg(id))[1] INTO existing_count, target FROM public.job_submissions
      WHERE candidate_id = p_candidate AND lower(trim(company_name)) = lower(trim(p_company))
        AND lower(trim(job_title)) = lower(trim(p_title));
    IF existing_count > 1 THEN RAISE EXCEPTION 'Multiple applications match; select one for review'; END IF;
  END IF;
  IF target IS NULL THEN
    INSERT INTO public.job_submissions(candidate_id,company_name,job_title,submission_date,portal_source,status,job_location)
      VALUES(p_candidate,trim(p_company),trim(p_title),(r.received_at AT TIME ZONE 'UTC')::date,'Email confirmation','Applied',NULL)
      RETURNING id INTO target;
  END IF;
  -- Preserve the recruiting pipeline status (interviews, offers, rejection, etc.).
  UPDATE public.job_submissions SET capture_status='confirmed', email_confirmed_at=COALESCE(email_confirmed_at,r.received_at) WHERE id=target;
  UPDATE public.email_receipts SET disposition='confirmed', candidate_id=p_candidate, submission_id=target,
    extracted_company=trim(p_company),extracted_job_title=trim(p_title),reviewed_at=now() WHERE id=r.id;
  INSERT INTO public.email_confirmation_events(receipt_id,submission_id,actor_id,evidence_source,observed_at)
    VALUES(r.id,target,p_owner,CASE WHEN p_manual THEN 'candidate_review' ELSE 'mailbox_receipt' END,r.received_at);
  RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.confirm_resume(p_actor uuid, p_document uuid, p_expected integer, p_fields jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE document public.candidate_documents; extraction public.resume_extractions; actor public.profiles;target uuid;fields jsonb;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';IF NOT FOUND THEN RAISE EXCEPTION 'Resume access denied';END IF;
  SELECT * INTO document FROM public.candidate_documents WHERE id=p_document;
  PERFORM pg_advisory_xact_lock(hashtextextended('resume:'||COALESCE(document.candidate_id::text,document.owner_id::text),0));
  SELECT * INTO document FROM public.candidate_documents WHERE id=p_document FOR UPDATE;
  IF NOT FOUND OR (document.owner_id<>p_actor AND NOT public.candidate_actor_can_access(p_actor,document.candidate_id)) THEN RAISE EXCEPTION 'Resume access denied';END IF;
  IF document.status='confirmed' THEN RETURN document.candidate_id;END IF;
  IF document.status<>'review' OR document.candidate_version IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Resume or profile changed; reload before confirming';END IF;
  IF EXISTS(SELECT 1 FROM public.candidate_documents newer WHERE newer.id<>document.id AND newer.status<>'deleted' AND newer.created_at>document.created_at AND
    (document.candidate_id IS NOT NULL AND newer.candidate_id=document.candidate_id OR document.candidate_id IS NULL AND newer.candidate_id IS NULL AND newer.owner_id=document.owner_id)) THEN
    RAISE EXCEPTION 'A newer resume exists; review the latest draft';END IF;
  SELECT * INTO extraction FROM public.resume_extractions WHERE document_id=p_document;
  IF NOT FOUND THEN RAISE EXCEPTION 'Resume extraction is not ready';END IF;
  fields:=p_fields||jsonb_build_object('evidence',extraction.data->'evidence');
  target:=public.save_candidate_profile(p_actor,document.candidate_id,p_expected,fields);
  UPDATE public.candidate_documents SET status='confirmed',candidate_id=target WHERE id=p_document;
  INSERT INTO public.audit_events(actor_id,action,subject_id,metadata) VALUES(p_actor,'resume_confirmed',target,jsonb_build_object('document_id',p_document));
  RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.create_application_intent(p_actor uuid, p_candidate uuid, p_job uuid, p_submission uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE job public.jobs; target uuid; submission uuid; matches integer; actor public.profiles; candidate public.candidates;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';
  SELECT * INTO candidate FROM public.candidates WHERE id=p_candidate;
  IF actor.id IS NULL THEN RAISE EXCEPTION 'Active profile required'; END IF;
  IF candidate.id IS NULL THEN RAISE EXCEPTION 'Candidate not found'; END IF;
  IF actor.role <> 'candidate' OR candidate.user_id IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'Candidate access denied';
  END IF;
  SELECT * INTO job FROM public.jobs WHERE id=p_job AND state<>'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Candidate or job unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_candidate::text||lower(trim(job.company))||lower(trim(job.title)),0));
  SELECT id INTO target FROM public.application_intents WHERE owner_id=p_actor AND candidate_id=p_candidate AND job_id=p_job;
  IF target IS NOT NULL THEN RETURN target; END IF;
  submission:=p_submission;
  IF submission IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.job_submissions WHERE id=submission AND candidate_id=p_candidate
      AND lower(trim(company_name))=lower(trim(job.company)) AND lower(trim(job_title))=lower(trim(job.title))) THEN RAISE EXCEPTION 'Submission does not match intent'; END IF;
  ELSE
    SELECT count(*),(array_agg(id))[1] INTO matches,submission FROM public.job_submissions WHERE candidate_id=p_candidate
      AND lower(trim(company_name))=lower(trim(job.company)) AND lower(trim(job_title))=lower(trim(job.title)) AND submission_date>=current_date-30;
    IF matches>1 THEN RAISE EXCEPTION 'Several submissions match; select the correct submission'; END IF;
  END IF;
  IF submission IS NULL THEN
    INSERT INTO public.job_submissions(candidate_id,company_name,job_title,job_url,job_id,status,capture_status)
      VALUES(p_candidate,job.company,job.title,job.application_url,p_job,'Draft','started') RETURNING id INTO submission;
  ELSE UPDATE public.job_submissions SET capture_status=COALESCE(capture_status,'started'),job_id=COALESCE(job_id,p_job) WHERE id=submission;
  END IF;
  INSERT INTO public.application_intents(owner_id,candidate_id,job_id,submission_id) VALUES(p_actor,p_candidate,p_job,submission) RETURNING id INTO target;
  RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.cron_enqueue_stale_source_syncs()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_source record;
  v_threshold timestamptz;
  v_interval integer;
BEGIN
  SELECT COALESCE(source_sync_minutes, 60) INTO v_interval FROM workspace_settings WHERE id = true;
  IF v_interval IS NULL THEN v_interval := 60; END IF;
  v_threshold := now() - (v_interval || ' minutes')::interval;

  FOR v_source IN
    SELECT id, created_by
    FROM job_sources
    WHERE enabled = true
      AND (last_checked_at IS NULL OR last_checked_at < v_threshold)
    LIMIT 20
  LOOP
    BEGIN
      PERFORM enqueue_source_sync(v_source.created_by, v_source.id);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;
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

  -- 1. Mark as failed if lease expired and attempt limit (3) was reached
  UPDATE background_tasks
  SET status = 'failed',
      error = 'Retry limit reached after worker lease expiration',
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE status = 'running' AND lease_until < now() AND attempts >= 3;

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
CREATE OR REPLACE FUNCTION public.dispatch_background_task_webhook()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app_private', 'net', 'pg_temp'
AS $function$
DECLARE
  v_settings app_private.worker_settings;
BEGIN
  -- If this is an update and the task was already queued, do not re-dispatch
  IF TG_OP = 'UPDATE' AND OLD.status = 'queued' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_settings FROM app_private.worker_settings WHERE id = true;
  IF NOT FOUND OR NOT v_settings.enabled OR v_settings.webhook_url IS NULL OR v_settings.webhook_url = '' THEN
    RETURN NEW;
  END IF;

  -- Asynchronously invoke Next.js webhook endpoint using pg_net
  PERFORM net.http_post(
    url := v_settings.webhook_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_settings.webhook_secret
    ),
    body := jsonb_build_object(
      'table', 'background_tasks',
      'record', jsonb_build_object(
        'id', NEW.id,
        'kind', NEW.kind
      )
    )
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to enqueue task webhook via pg_net: %', SQLERRM;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.eligible_email_connections()
 RETURNS TABLE(id uuid, owner_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT connection.id,connection.owner_id FROM public.email_connections connection JOIN public.profiles profile ON profile.id=connection.owner_id
    WHERE connection.status='connected' AND profile.status='active' AND profile.role IN ('candidate')
      AND (connection.sync_lease_until IS NULL OR connection.sync_lease_until<now())
    ORDER BY connection.last_attempted_at ASC NULLS FIRST,connection.id LIMIT 3;
$function$;
CREATE OR REPLACE FUNCTION public.email_candidate_access(p_owner uuid, p_candidate uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM public.profiles p JOIN public.candidates c ON c.id=p_candidate
 WHERE p.id=p_owner AND p.status='active' AND p.role IN ('candidate') AND c.user_id=p.id);
$function$;
CREATE OR REPLACE FUNCTION public.enqueue_source_sync(p_actor uuid, p_source uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;BEGIN
  IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor AND status='active' AND role IN ('candidate')) THEN RAISE EXCEPTION 'Source access denied';END IF;
  PERFORM 1 FROM job_sources WHERE id=p_source AND enabled FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Source is disabled or missing';END IF;
  SELECT id INTO target FROM background_tasks WHERE kind='source_sync' AND payload->>'sourceId'=p_source::text AND status IN('queued','running') LIMIT 1;
  IF target IS NULL THEN target:=enqueue_task(p_actor,'source_sync',jsonb_build_object('sourceId',p_source),'source:'||p_source||':'||gen_random_uuid());END IF;
  RETURN target;
END;$function$;
CREATE OR REPLACE FUNCTION public.enqueue_task(p_actor uuid, p_kind text, p_payload jsonb, p_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid; BEGIN
  IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor AND status='active') THEN RAISE EXCEPTION 'Active account required';END IF;
  INSERT INTO background_tasks(actor_id,kind,payload,idempotency_key) VALUES(p_actor,p_kind,p_payload,p_key)
    ON CONFLICT(kind,idempotency_key) DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key RETURNING id INTO target;
  RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.finish_task(p_task uuid, p_lease uuid, p_result jsonb, p_error text, p_transient boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM check_task_lease(p_task,p_lease);
  UPDATE background_tasks SET status=CASE WHEN p_error IS NULL THEN 'succeeded' WHEN p_transient AND attempts<3 THEN 'queued' ELSE 'failed' END,
    result=p_result,error=p_error,available_at=now()+make_interval(secs=>30*attempts*attempts),lease_until=NULL,lease_token=NULL,updated_at=now() WHERE id=p_task;
END; $function$;
CREATE OR REPLACE FUNCTION public.get_current_role()
 RETURNS public.app_role
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT role FROM public.profiles WHERE id = auth.uid() LIMIT 1;
$function$;
CREATE OR REPLACE FUNCTION public.guard_candidate_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Trusted service writes set the protected fields themselves.
  IF auth.uid() IS NULL OR current_setting('request.jwt.claim.role',true)='service_role'
    OR COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb->>'role'='service_role' THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' AND (NEW.version<>1 OR NEW.provenance_status<>'legacy_unconfirmed' OR NEW.confirmed_facts<>'{}'::jsonb
    OR NEW.created_by IS NOT NULL OR NEW.user_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Candidate protected fields require a trusted review operation';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.provenance_status IS DISTINCT FROM OLD.provenance_status
    OR NEW.confirmed_facts IS DISTINCT FROM OLD.confirmed_facts OR NEW.employment_history IS DISTINCT FROM OLD.employment_history
    OR NEW.education_history IS DISTINCT FROM OLD.education_history OR NEW.evidence IS DISTINCT FROM OLD.evidence
    OR NEW.created_by IS DISTINCT FROM OLD.created_by) THEN
    RAISE EXCEPTION 'Candidate protected fields require a trusted review operation';
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.guard_confirmation_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_setting('request.jwt.claim.role',true)='service_role'
    OR COALESCE(current_setting('request.jwt.claims',true),'{}')::jsonb->>'role'='service_role'
    OR auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF (TG_OP='INSERT' AND (NEW.capture_status IS NOT NULL OR NEW.email_confirmed_at IS NOT NULL))
    OR (TG_OP='UPDATE' AND (NEW.capture_status IS DISTINCT FROM OLD.capture_status OR NEW.email_confirmed_at IS DISTINCT FROM OLD.email_confirmed_at)) THEN
    RAISE EXCEPTION 'Application confirmation evidence requires a trusted receipt operation';
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.guard_experience_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Experience bank tables are append-only; archive or supersede rows instead';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id THEN
      RAISE EXCEPTION 'Experience bank core metadata is immutable';
    END IF;

    IF TG_TABLE_NAME = 'experience_employments' THEN
      IF NEW.kind IS DISTINCT FROM OLD.kind
         OR NEW.company IS DISTINCT FROM OLD.company
         OR NEW.role IS DISTINCT FROM OLD.role
         OR NEW.location IS DISTINCT FROM OLD.location
         OR NEW.start_date IS DISTINCT FROM OLD.start_date
         OR NEW.end_date IS DISTINCT FROM OLD.end_date
         OR NEW.is_current IS DISTINCT FROM OLD.is_current
         OR NEW.tech_stack IS DISTINCT FROM OLD.tech_stack THEN
        RAISE EXCEPTION 'Experience employments are append-only; create a superseding record instead';
      END IF;
    ELSIF TG_TABLE_NAME = 'experience_evidence_atoms' THEN
      IF NEW.employment_id IS DISTINCT FROM OLD.employment_id
         OR NEW.claim IS DISTINCT FROM OLD.claim
         OR NEW.context IS DISTINCT FROM OLD.context
         OR NEW.metrics IS DISTINCT FROM OLD.metrics
         OR NEW.skills IS DISTINCT FROM OLD.skills
         OR NEW.dedup_key IS DISTINCT FROM OLD.dedup_key THEN
        RAISE EXCEPTION 'Evidence atoms are append-only; create a superseding record instead';
      END IF;
    END IF;

    IF NEW.provenance IS DISTINCT FROM OLD.provenance THEN
      IF NOT (OLD.provenance = 'agent_inferred' AND NEW.provenance = 'manual') THEN
        RAISE EXCEPTION 'Provenance can only transition from agent_inferred to manual on candidate confirmation';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_profile_privileges()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_setting('request.jwt.claim.role', true)='service_role'
     OR COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb->>'role'='service_role'
     OR auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'Role and account status changes require an administrator operation';
  END IF;
  IF TG_OP='INSERT' AND NOT (NEW.role IN ('candidate') AND NEW.status='active') THEN
    RAISE EXCEPTION 'Staff privileges cannot be granted by profile insertion'; END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE user_full_name text; user_phone text; requested_role text; assigned_role public.app_role;
BEGIN
  user_full_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    split_part(NEW.email,'@',1)
  );
  user_phone := NEW.raw_user_meta_data->>'phone';
  requested_role := NEW.raw_user_meta_data->>'role';
  IF requested_role = 'candidate' THEN
    assigned_role := 'candidate'::public.app_role;
  ELSE
    assigned_role := 'candidate'::public.app_role;
  END IF;
  -- Every signup creates an active candidate profile.
  INSERT INTO public.profiles (id,email,full_name,phone,role,status)
  VALUES(NEW.id,COALESCE(NEW.email,''),user_full_name,user_phone,assigned_role,'active'::public.account_status)
  ON CONFLICT(id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'handle_new_user error for %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.handle_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.heartbeat_task(p_task uuid, p_lease uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN PERFORM check_task_lease(p_task,p_lease);UPDATE background_tasks SET lease_until=now()+interval '3 minutes' WHERE id=p_task;END; $function$;
CREATE OR REPLACE FUNCTION public.import_public_vendors(p_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE entry jsonb; imported integer := 0; skipped integer := 0; host text;
BEGIN
  IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' OR jsonb_array_length(p_entries) > 50 THEN
    RAISE EXCEPTION 'Expected at most 50 public company entries';
  END IF;
  PERFORM pg_advisory_xact_lock(20261014, 3);
  FOR entry IN SELECT value FROM jsonb_array_elements(p_entries) LOOP
    IF nullif(trim(entry->>'name'),'') IS NULL OR nullif(entry->>'public_directory_id','') IS NULL OR coalesce(entry->>'website','') !~ '^https://' THEN
      RAISE EXCEPTION 'Invalid public company entry';
    END IF;
    host := split_part(regexp_replace(lower(entry->>'website'), '^https?://(www\.)?', ''), '/', 1);
    IF EXISTS (SELECT 1 FROM public.vendors v WHERE
      v.data->>'public_directory_id' = entry->>'public_directory_id'
      OR lower(trim(v.name)) = lower(trim(entry->>'name'))
      OR split_part(regexp_replace(lower(v.data->>'website'), '^https?://(www\.)?', ''), '/', 1) = host
    ) THEN skipped := skipped + 1;
    ELSE
      INSERT INTO public.vendors(name,data) VALUES(trim(entry->>'name'), entry-'id'-'contacts');
      imported := imported + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('imported', imported, 'skipped', skipped);
END; $function$;
CREATE OR REPLACE FUNCTION public.ingest_mailbox_receipt(p_owner uuid, p_connection uuid, p_lease uuid, p_key text, p_payload jsonb, p_confirm boolean)
 RETURNS TABLE(id uuid, disposition text, duplicate boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.email_receipts; saved_id uuid; prior public.email_receipts;
BEGIN
  PERFORM 1 FROM public.email_connections WHERE email_connections.id=p_connection AND owner_id=p_owner
    AND status='connected' AND sync_lease_token=p_lease AND sync_lease_until>now() FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE profiles.id=p_owner AND status='active' AND role IN ('candidate')) THEN
    RAISE EXCEPTION 'An active mailbox lease is required';
  END IF;
  SELECT * INTO prior FROM public.email_receipts WHERE owner_id=p_owner AND message_key=p_key;
  IF FOUND THEN RETURN QUERY SELECT prior.id,prior.disposition,true; RETURN; END IF;
  SELECT * INTO r FROM jsonb_populate_record(NULL::public.email_receipts,p_payload);
  IF r.candidate_id IS NOT NULL AND NOT public.email_candidate_access(p_owner,r.candidate_id) THEN RAISE EXCEPTION 'Candidate access denied'; END IF;
  IF r.submission_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.job_submissions s WHERE s.id=r.submission_id AND s.candidate_id=r.candidate_id AND public.email_candidate_access(p_owner,s.candidate_id)) THEN RAISE EXCEPTION 'Application access denied'; END IF;
  INSERT INTO public.email_receipts(owner_id,connection_id,message_key,source,sender,recipients,subject,received_at,body_text,
    review_reason,extracted_company,extracted_job_title,candidate_id,submission_id)
  VALUES(p_owner,p_connection,p_key,'connected_mailbox',r.sender,r.recipients,r.subject,r.received_at,r.body_text,
    r.review_reason,r.extracted_company,r.extracted_job_title,r.candidate_id,r.submission_id)
  ON CONFLICT(owner_id,message_key) DO NOTHING RETURNING email_receipts.id INTO saved_id;
  IF saved_id IS NULL THEN
    SELECT * INTO prior FROM public.email_receipts WHERE owner_id=p_owner AND message_key=p_key;
    RETURN QUERY SELECT prior.id,prior.disposition,true; RETURN;
  END IF;
  IF p_confirm THEN
    BEGIN
      PERFORM public.confirm_email_receipt(p_owner,saved_id,r.candidate_id,r.extracted_company,r.extracted_job_title,r.submission_id,false);
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.email_receipts SET review_reason='Automatic linking could not complete. Review and select the application.' WHERE email_receipts.id=saved_id;
    END;
  END IF;
  RETURN QUERY SELECT receipt.id,receipt.disposition,false FROM public.email_receipts receipt WHERE receipt.id=saved_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.link_application_receipt_outside_jobs(p_actor uuid, p_candidate uuid, p_submission uuid, p_postings text[], p_observed timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  UPDATE public.outside_jobs AS outside
  SET submission_id = p_submission, candidate_id = COALESCE(outside.candidate_id, p_candidate),
      status = 'Applied',
      applied_at = COALESCE(outside.applied_at, p_observed), updated_at = now()
  WHERE (outside.submission_id = p_submission AND outside.candidate_id = p_candidate AND outside.status <> 'Applied')
    OR (outside.submission_id IS NULL AND (outside.candidate_id = p_candidate OR outside.candidate_id IS NULL)
      AND outside.capture_owner_id = p_actor AND outside.job_url = ANY(p_postings));
$function$;
CREATE OR REPLACE FUNCTION public.normalize_user_profile_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  normalized_skills text[];
  normalized_excluded text[];
  normalized_seniorities text[];
  normalized_langs text[];
  s text;
BEGIN
  normalized_skills := ARRAY(
    SELECT slug FROM (
      SELECT DISTINCT ON (lower(trim(x))) lower(trim(x)) AS slug, ord
      FROM unnest(COALESCE(NEW.skills, '{}'::text[])) WITH ORDINALITY AS t(x, ord)
      WHERE length(trim(x)) BETWEEN 1 AND 64
      ORDER BY lower(trim(x)), ord
    ) sub
    ORDER BY ord
  );
  IF cardinality(normalized_skills) > 200 THEN
    RAISE EXCEPTION 'skills must contain at most 200 slugs (max 64 chars each)';
  END IF;
  NEW.skills := normalized_skills;

  normalized_excluded := ARRAY(
    SELECT slug FROM (
      SELECT DISTINCT ON (lower(trim(x))) lower(trim(x)) AS slug, ord
      FROM unnest(COALESCE(NEW.excluded_skills, '{}'::text[])) WITH ORDINALITY AS t(x, ord)
      WHERE length(trim(x)) BETWEEN 1 AND 64
        AND NOT (lower(trim(x)) = ANY (normalized_skills))
      ORDER BY lower(trim(x)), ord
    ) sub
    ORDER BY ord
  );
  NEW.excluded_skills := normalized_excluded;

  normalized_seniorities := ARRAY(
    SELECT lvl FROM (
      SELECT DISTINCT ON (val) val AS lvl, ord
      FROM (
        SELECT CASE WHEN lower(trim(x)) = 'c-level' THEN 'c_level' ELSE lower(trim(x)) END AS val, ord
        FROM unnest(COALESCE(NEW.seniorities, '{}'::text[])) WITH ORDINALITY AS t(x, ord)
        WHERE trim(x) <> ''
      ) mapped
      ORDER BY val, ord
    ) sub
    ORDER BY ord
  );
  NEW.seniorities := normalized_seniorities;

  normalized_langs := ARRAY(
    SELECT code FROM (
      SELECT DISTINCT ON (lower(trim(x))) lower(trim(x)) AS code, ord
      FROM unnest(COALESCE(NEW.job_languages, '{}'::text[])) WITH ORDINALITY AS t(x, ord)
      WHERE trim(x) ~ '^[A-Za-z]{2}$'
      ORDER BY lower(trim(x)), ord
    ) sub
    ORDER BY ord
  );
  IF cardinality(normalized_langs) > 200 THEN
    RAISE EXCEPTION 'job_languages must contain at most 200 two-letter language codes';
  END IF;
  NEW.job_languages := normalized_langs;

  FOREACH s IN ARRAY COALESCE(NEW.excluded_sources, '{}'::text[]) LOOP
    IF length(trim(s)) > 100 THEN
      RAISE EXCEPTION 'excluded_sources items must be at most 100 chars';
    END IF;
  END LOOP;

  FOREACH s IN ARRAY COALESCE(NEW.excluded_companies, '{}'::text[]) LOOP
    IF length(trim(s)) > 100 THEN
      RAISE EXCEPTION 'excluded_companies items must be at most 100 chars';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.promote_confirmed_draft()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$BEGIN IF NEW.capture_status='confirmed' AND NEW.status='Draft' THEN NEW.status:='Applied';END IF;RETURN NEW;END;$function$;
CREATE OR REPLACE FUNCTION public.record_application_observation(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone, p_postings text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  intent public.application_intents;
  event public.browser_capture_events;
  next_status text;
BEGIN
  SELECT * INTO intent FROM public.application_intents WHERE id = p_intent AND owner_id = p_actor FOR UPDATE;
  IF NOT FOUND OR NOT public.candidate_actor_can_access(p_actor, intent.candidate_id) THEN
    RAISE EXCEPTION 'Intent access denied';
  END IF;
  next_status := public.record_browser_event(p_actor, p_intent, p_key, p_status, p_attempt, p_source, p_evidence, p_url, p_observed);
  SELECT * INTO STRICT event FROM public.browser_capture_events WHERE intent_id = p_intent AND event_key = p_key;
  IF event.status <> p_status OR event.source <> p_source THEN
    RAISE EXCEPTION 'Observation event key conflict';
  END IF;
  IF event.status = 'submitted' AND next_status IN ('submitted', 'confirmed') THEN
    PERFORM public.link_application_receipt_outside_jobs(p_actor, intent.candidate_id, intent.submission_id, p_postings, event.observed_at);
  END IF;
  RETURN jsonb_build_object('status', next_status, 'attempt', event.attempt, 'observed_at', event.observed_at);
END;
$function$;
CREATE OR REPLACE FUNCTION public.record_application_submission(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN public.record_extension_submission(p_actor, p_candidate, p_event_key, p_attempt, p_fields);
END;
$function$;
CREATE OR REPLACE FUNCTION public.record_browser_event(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE intent public.application_intents; current_status text; next_status text; current_rank integer; observed_rank integer; actor public.profiles;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';
  IF actor.id IS NULL OR actor.role <> 'candidate' THEN RAISE EXCEPTION 'Active candidate account required'; END IF;
  SELECT * INTO intent FROM public.application_intents WHERE id=p_intent AND owner_id=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Intent access denied'; END IF;
  SELECT capture_status INTO current_status FROM public.job_submissions WHERE id=intent.submission_id FOR UPDATE;
  INSERT INTO public.browser_capture_events(intent_id,event_key,status,attempt,source,evidence,url,observed_at)
    VALUES(p_intent,p_key,p_status,p_attempt,p_source,p_evidence,p_url,p_observed) ON CONFLICT(intent_id,event_key) DO NOTHING;
  IF NOT FOUND THEN RETURN current_status; END IF;
  next_status:=current_status;
  IF current_status NOT IN ('submitted','confirmed') AND p_attempt>=intent.attempt THEN
    current_rank:=CASE current_status WHEN 'in_progress' THEN 1 WHEN 'submit_attempted' THEN 2 ELSE 0 END;
    observed_rank:=CASE p_status WHEN 'in_progress' THEN 1 WHEN 'submit_attempted' THEN 2 WHEN 'submitted' THEN 3 ELSE -1 END;
    IF p_attempt>intent.attempt OR p_status='failed' OR observed_rank>=current_rank THEN next_status:=p_status; END IF;
  END IF;
  UPDATE public.application_intents SET attempt=GREATEST(attempt,p_attempt) WHERE id=p_intent;
  UPDATE public.job_submissions SET capture_status=next_status,
    status=CASE WHEN next_status IN ('submitted','confirmed') AND status='Draft' THEN 'Applied'::public.submission_status ELSE status END
    WHERE id=intent.submission_id;
  RETURN next_status;
END; $function$;
CREATE OR REPLACE FUNCTION public.record_extension_submission(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  actor public.profiles;
  candidate public.candidates;
  existing public.extension_submission_events;
  existing_sub public.job_submissions;
  submission public.job_submissions;
  v_job_id uuid;
  v_intent_id uuid;
  v_intent public.application_intents;
  v_submission_id uuid;
  v_company text;
  v_title text;
  today date := CURRENT_DATE;
  duplicate boolean := false;
  raw_job_url text;
  safe_job_url text;
  v_description text;
  v_description_html text;
  v_emp_type text;
  v_content_hash text;
  v_ext_id text;
  v_portal_source text;
  v_final_notes text;
  v_notes text;
  v_evidence text;
  v_match_score numeric;
  v_matched_skills text[];
  v_missing_skills text[];
  v_extracted_skills text[];
  v_ats_analysis jsonb;
  v_answers jsonb;
  v_compensation jsonb;
  v_arrangements jsonb;
  v_location text;
  v_department text;
  is_portal boolean := false;
  v_postings text[];
  v_source text := COALESCE(p_fields->>'source', 'extension_observation');
BEGIN
  -- 1. Validate Actor and Candidate Access
  SELECT * INTO actor FROM public.profiles WHERE id = p_actor AND status = 'active';
  SELECT * INTO candidate FROM public.candidates WHERE id = p_candidate;
  IF actor.id IS NULL OR candidate.id IS NULL THEN
    RAISE EXCEPTION 'Active account and candidate required';
  END IF;
  IF NOT public.candidate_actor_can_access(p_actor, p_candidate) THEN
    RAISE EXCEPTION 'Candidate access denied';
  END IF;

  -- 2. Basic Field Extraction
  v_company := left(trim(COALESCE(p_fields->>'companyName', p_fields->>'company', '')), 200);
  v_title := left(trim(COALESCE(p_fields->>'jobTitle', p_fields->>'title', '')), 200);
  IF v_company = '' OR v_title = '' THEN
    RAISE EXCEPTION 'Company and job title are required';
  END IF;

  raw_job_url := left(COALESCE(p_fields->>'jobUrl', p_fields->>'job_url', ''), 2000);
  safe_job_url := NULLIF(trim(raw_job_url), '');

  v_portal_source := NULLIF(left(COALESCE(p_fields->>'portalSource', p_fields->>'portal_source', 'Outside Job'), 100), '');
  v_location := NULLIF(left(trim(COALESCE(p_fields->>'jobLocation', p_fields->>'location', '')), 200), '');
  v_department := NULLIF(left(trim(COALESCE(p_fields->>'department', '')), 100), '');
  v_emp_type := COALESCE(p_fields->>'employmentType', p_fields->>'employment_type', 'unknown');
  v_emp_type := CASE lower(v_emp_type)
    WHEN 'full-time' THEN 'permanent' WHEN 'part-time' THEN 'part_time' ELSE lower(v_emp_type) END;
  IF v_emp_type NOT IN ('contract', 'permanent', 'temporary', 'part_time', 'internship') THEN
    v_emp_type := 'unknown';
  END IF;

  v_notes := p_fields->>'notes';
  v_evidence := p_fields->>'evidence';
  v_final_notes := NULLIF(left(COALESCE(v_notes, v_evidence, 'Application captured by NextKin browser extension'), 1000), '');

  v_ats_analysis := NULLIF(p_fields->'atsAnalysis', 'null'::jsonb);
  v_answers := NULLIF(p_fields->'answers', 'null'::jsonb);
  v_compensation := NULLIF(p_fields->'compensation', 'null'::jsonb);
  v_arrangements := NULLIF(p_fields->'arrangements', 'null'::jsonb);

  IF (p_fields->>'matchScore') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
    v_match_score := (p_fields->>'matchScore')::numeric;
  ELSE
    v_match_score := NULL;
  END IF;

  IF jsonb_typeof(p_fields->'matchedSkills') = 'array' THEN
    SELECT COALESCE(array_agg(elem), '{}') INTO v_matched_skills FROM jsonb_array_elements_text(p_fields->'matchedSkills') AS elem;
  ELSE
    v_matched_skills := '{}';
  END IF;

  IF jsonb_typeof(p_fields->'missingSkills') = 'array' THEN
    SELECT COALESCE(array_agg(elem), '{}') INTO v_missing_skills FROM jsonb_array_elements_text(p_fields->'missingSkills') AS elem;
  ELSE
    v_missing_skills := '{}';
  END IF;

  IF jsonb_typeof(p_fields->'extractedSkills') = 'array' THEN
    SELECT COALESCE(array_agg(elem), '{}') INTO v_extracted_skills FROM jsonb_array_elements_text(p_fields->'extractedSkills') AS elem;
  ELSE
    v_extracted_skills := '{}';
  END IF;

  -- Lock the event identity and serialize job/submission lookup by posting.
  IF p_event_key IS NULL OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 1000
     OR v_source NOT IN ('extension_observation', 'recruiter_attestation') THEN
    RAISE EXCEPTION 'Invalid submission event';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_event_key::text, 0));
  IF jsonb_typeof(p_fields->'postingKeys') = 'array' THEN
    SELECT array_agg(value) INTO v_postings FROM jsonb_array_elements_text(p_fields->'postingKeys');
  ELSE
    v_postings := ARRAY[safe_job_url];
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    COALESCE(lower(safe_job_url), jsonb_build_array(lower(v_company), lower(v_title))::text), 1
  ));

  SELECT * INTO existing FROM public.extension_submission_events WHERE event_key = p_event_key;
  IF FOUND THEN
    IF existing.actor_id <> p_actor OR existing.candidate_id <> p_candidate THEN
      RAISE EXCEPTION 'Submission event key conflict';
    END IF;
    SELECT * INTO submission FROM public.job_submissions WHERE id = existing.submission_id;
    IF (existing.receipt_source IS NOT NULL AND existing.posting_url IS DISTINCT FROM safe_job_url)
       OR (existing.receipt_source IS NOT NULL AND existing.receipt_source <> v_source)
       OR (existing.receipt_source IS NULL AND lower(trim(safe_job_url)) IS DISTINCT FROM lower(trim(submission.job_url))) THEN
      RAISE EXCEPTION 'Submission event key conflict';
    END IF;
    IF submission.status = 'Draft' OR COALESCE(submission.capture_status, '') NOT IN ('submitted', 'confirmed') THEN
      UPDATE public.job_submissions SET
        status = CASE WHEN status = 'Draft' THEN 'Applied'::public.submission_status ELSE status END,
        capture_status = CASE WHEN capture_status = 'confirmed' THEN 'confirmed' ELSE 'submitted' END
      WHERE id = submission.id RETURNING * INTO submission;
    END IF;
    PERFORM public.link_application_receipt_outside_jobs(p_actor, p_candidate, submission.id, ARRAY[safe_job_url], existing.created_at);

    RETURN jsonb_build_object(
      'submission', to_jsonb(submission), 'duplicate', true,
      'code', 'IDEMPOTENT_SUBMISSION_EXISTS', 'replayed', true,
      'attempt', existing.attempt, 'observed_at', existing.created_at, 'intent_id', existing.intent_id
    );
  END IF;

  -- Adopt a receipt previously written by versions that used the event key as the row ID.
  SELECT * INTO existing_sub FROM public.job_submissions WHERE id = p_event_key;
  IF FOUND THEN
    IF existing_sub.candidate_id <> p_candidate OR existing_sub.job_url IS DISTINCT FROM safe_job_url THEN
      RAISE EXCEPTION 'Submission event key conflict';
    END IF;
    v_submission_id := existing_sub.id;
  END IF;

  -- 4. Check Portal Intent if provided
  IF p_fields ? 'intentId' AND p_fields->>'intentId' IS NOT NULL AND trim(p_fields->>'intentId') <> '' THEN
    v_intent_id := (p_fields->>'intentId')::uuid;
    SELECT * INTO v_intent FROM public.application_intents WHERE id = v_intent_id AND owner_id = p_actor AND candidate_id = p_candidate FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Intent access denied'; END IF;
    IF v_submission_id IS NOT NULL AND v_submission_id <> v_intent.submission_id THEN
      RAISE EXCEPTION 'Submission event key conflict';
    END IF;
    v_submission_id := v_intent.submission_id;
    UPDATE public.application_intents SET attempt = GREATEST(attempt, p_attempt) WHERE id = v_intent_id;
    INSERT INTO public.browser_capture_events(intent_id, event_key, status, attempt, source, evidence, url, observed_at)
    VALUES(
      v_intent_id, p_event_key, 'submitted', p_attempt,
      v_source,
      COALESCE(v_evidence, 'Application submitted'),
      safe_job_url, now()
    ) ON CONFLICT (intent_id, event_key) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'Submission event key conflict'; END IF;
  END IF;

  -- 5. Resolve or create Job record in public.jobs
  v_description := COALESCE(p_fields->>'jobDescription', p_fields->>'description', 'Job description captured from ' || v_company || ' career portal');
  v_description_html := COALESCE(p_fields->>'jobDescriptionHtml', p_fields->>'description_html', '');
  v_content_hash := md5(COALESCE(v_description, v_title || v_company));
  v_ext_id := COALESCE(p_fields->>'externalId', 'ext_' || md5(COALESCE(safe_job_url, v_company || v_title)));

  IF safe_job_url IS NOT NULL THEN
    SELECT id INTO v_job_id FROM public.jobs WHERE lower(trim(application_url)) = lower(trim(safe_job_url)) LIMIT 1;
  END IF;

  IF v_intent.id IS NOT NULL THEN
    v_job_id := v_intent.job_id;
  ELSIF v_job_id IS NULL AND safe_job_url IS NULL THEN
    SELECT id INTO v_job_id FROM public.jobs WHERE lower(trim(public.jobs.company)) = lower(trim(v_company)) AND lower(trim(public.jobs.title)) = lower(trim(v_title)) LIMIT 1;
  END IF;

  IF v_job_id IS NOT NULL THEN
    UPDATE public.jobs SET
      description = CASE WHEN length(public.jobs.description) < 50 AND length(v_description) >= 50 THEN v_description ELSE public.jobs.description END,
      description_html = CASE WHEN public.jobs.description_html = '' AND v_description_html <> '' THEN v_description_html ELSE public.jobs.description_html END,
      location = COALESCE(public.jobs.location, v_location),
      last_seen_at = now()
    WHERE id = v_job_id;
  ELSE
    INSERT INTO public.jobs (
      source_id, external_id, title, company, source_url, application_url,
      location, department, description, description_html, employment_type,
      content_hash, is_external, portal_source, state
    ) VALUES (
      NULL, v_ext_id, v_title, v_company,
      COALESCE(safe_job_url, 'https://careers.external.invalid/' || v_ext_id),
      COALESCE(safe_job_url, 'https://careers.external.invalid/' || v_ext_id),
      v_location, v_department,
      v_description, v_description_html, v_emp_type,
      v_content_hash, true, v_portal_source, 'active'
    ) RETURNING id INTO v_job_id;
  END IF;

  -- 6. Check for duplicate submission within 30 days
  SELECT EXISTS(
    SELECT 1 FROM public.job_submissions
    WHERE candidate_id = p_candidate
      AND lower(trim(company_name)) = lower(trim(v_company))
      AND lower(trim(job_title)) = lower(trim(v_title))
      AND submission_date >= today - 30
  ) INTO duplicate;

  -- 7. Find existing submission draft if not already resolved from intent
  IF v_submission_id IS NULL AND safe_job_url IS NOT NULL THEN
    SELECT id INTO v_submission_id FROM public.job_submissions
    WHERE candidate_id = p_candidate
      AND lower(trim(job_url)) = lower(trim(safe_job_url))
    ORDER BY created_at DESC LIMIT 1;
  END IF;

  -- 8. Write to job_submissions (Atomic Part 1)
  IF v_submission_id IS NOT NULL THEN
    UPDATE public.job_submissions SET
      status = CASE WHEN status = 'Draft' THEN 'Applied'::public.submission_status ELSE status END,
      capture_status = CASE WHEN capture_status = 'confirmed' THEN 'confirmed' ELSE 'submitted' END,
      submission_date = CASE WHEN status = 'Draft' THEN today ELSE submission_date END,
      notes = COALESCE(v_final_notes, notes),
      source_type = 'extension',
      job_id = COALESCE(job_id, v_job_id)
    WHERE id = v_submission_id
    RETURNING * INTO submission;
  ELSE
    INSERT INTO public.job_submissions(
      id, candidate_id, company_name, job_title, job_url, portal_source,
      job_location, job_id, status, capture_status, duplicate_flag,
      submission_date, notes, source_type
    ) VALUES (
      p_event_key, p_candidate, v_company, v_title, safe_job_url, v_portal_source,
      v_location, v_job_id, 'Applied', 'submitted', duplicate,
      today, v_final_notes, 'extension'
    ) RETURNING * INTO submission;
  END IF;

  -- 9. Record event in extension_submission_events
  INSERT INTO public.extension_submission_events(event_key, actor_id, candidate_id, submission_id, attempt, intent_id, posting_url, receipt_source)
  VALUES(p_event_key, p_actor, p_candidate, submission.id, p_attempt, v_intent_id, safe_job_url, v_source)
  RETURNING * INTO existing;

  -- 10. Write to outside_jobs (Atomic Part 2)
  IF safe_job_url IS NOT NULL THEN
    is_portal := (safe_job_url ~* '^https?://([^/]+\.)?(nextkinhr\.com|jobright-internal\.com)(/.*)?$');
  END IF;

  IF NOT is_portal AND v_intent_id IS NULL AND safe_job_url IS NOT NULL THEN
    INSERT INTO public.outside_jobs (
      candidate_id, submission_id, capture_owner_id, title, company,
      job_url, portal_source, location, department, employment_type,
      description, description_html, match_score, matched_skills,
      missing_skills, extracted_skills, ats_analysis, answers,
      status, applied_at, updated_at,
      external_id, application_url, compensation, arrangements
    ) VALUES (
      p_candidate,
      submission.id,
      p_actor,
      v_title,
      v_company,
      safe_job_url,
      v_portal_source,
      v_location,
      v_department,
      COALESCE(p_fields->>'employmentType', p_fields->>'employment_type', 'Full-time'),
      v_description,
      v_description_html,
      v_match_score,
      v_matched_skills,
      v_missing_skills,
      v_extracted_skills,
      v_ats_analysis,
      v_answers,
      'Applied',
      now(),
      now(),
      v_ext_id,
      safe_job_url,
      v_compensation,
      v_arrangements
    )
    ON CONFLICT (capture_owner_id, job_url) DO UPDATE SET
      submission_id = EXCLUDED.submission_id,
      candidate_id = EXCLUDED.candidate_id,
      status = 'Applied',
      applied_at = COALESCE(outside_jobs.applied_at, EXCLUDED.applied_at),
      updated_at = now(),
      title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE outside_jobs.title END,
      company = CASE WHEN EXCLUDED.company <> '' THEN EXCLUDED.company ELSE outside_jobs.company END,
      portal_source = COALESCE(EXCLUDED.portal_source, outside_jobs.portal_source),
      location = COALESCE(EXCLUDED.location, outside_jobs.location),
      department = COALESCE(EXCLUDED.department, outside_jobs.department),
      employment_type = COALESCE(EXCLUDED.employment_type, outside_jobs.employment_type),
      description = CASE WHEN length(COALESCE(EXCLUDED.description, '')) >= length(COALESCE(outside_jobs.description, '')) THEN EXCLUDED.description ELSE outside_jobs.description END,
      description_html = CASE WHEN length(COALESCE(EXCLUDED.description_html, '')) >= length(COALESCE(outside_jobs.description_html, '')) THEN EXCLUDED.description_html ELSE outside_jobs.description_html END,
      match_score = COALESCE(EXCLUDED.match_score, outside_jobs.match_score),
      matched_skills = CASE WHEN cardinality(EXCLUDED.matched_skills) > 0 THEN EXCLUDED.matched_skills ELSE outside_jobs.matched_skills END,
      missing_skills = CASE WHEN cardinality(EXCLUDED.missing_skills) > 0 THEN EXCLUDED.missing_skills ELSE outside_jobs.missing_skills END,
      extracted_skills = CASE WHEN cardinality(EXCLUDED.extracted_skills) > 0 THEN EXCLUDED.extracted_skills ELSE outside_jobs.extracted_skills END,
      ats_analysis = COALESCE(EXCLUDED.ats_analysis, outside_jobs.ats_analysis),
      answers = COALESCE(EXCLUDED.answers, outside_jobs.answers),
      compensation = COALESCE(EXCLUDED.compensation, outside_jobs.compensation),
      arrangements = COALESCE(EXCLUDED.arrangements, outside_jobs.arrangements);
  END IF;

  PERFORM public.link_application_receipt_outside_jobs(p_actor, p_candidate, submission.id, v_postings, existing.created_at);

  RETURN jsonb_build_object(
    'submission', to_jsonb(submission),
    'duplicate', duplicate,
    'code', null,
    'replayed', false,
    'job_id', v_job_id, 'attempt', existing.attempt,
    'observed_at', existing.created_at, 'intent_id', existing.intent_id
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.record_task_failure(p_task uuid, p_lease uuid, p_error text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE task background_tasks;BEGIN
  PERFORM check_task_lease(p_task,p_lease);SELECT * INTO task FROM background_tasks WHERE id=p_task;
  IF task.kind='resume_extract' THEN UPDATE candidate_documents SET status='failed',error=p_error WHERE task_id=p_task AND status IN('queued','processing','failed');END IF;
  IF task.kind='source_sync' THEN UPDATE job_sources SET health='stale',error=p_error,last_checked_at=now() WHERE id=(task.payload->>'sourceId')::uuid;
  UPDATE jobs SET state='stale' WHERE source_id=(task.payload->>'sourceId')::uuid AND state='active';END IF;
END;$function$;
CREATE OR REPLACE FUNCTION public.register_resume(p_actor uuid, p_document uuid, p_candidate uuid, p_expected integer, p_path text, p_filename text, p_hash text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE task uuid;actor public.profiles;candidate public.candidates;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';IF NOT FOUND THEN RAISE EXCEPTION 'Resume access denied';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('resume:'||COALESCE(p_candidate::text,p_actor::text),0));
  IF p_candidate IS NOT NULL THEN
    SELECT * INTO candidate FROM public.candidates WHERE id=p_candidate FOR UPDATE;
    IF NOT FOUND OR NOT public.candidate_actor_can_access(p_actor,p_candidate) OR candidate.version IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Candidate changed or access denied';END IF;
  END IF;
  IF split_part(p_path,'/',1)<>p_actor::text THEN RAISE EXCEPTION 'Invalid private object path';END IF;
  INSERT INTO public.candidate_documents(id,owner_id,candidate_id,candidate_version,object_path,filename,content_hash,consent_at) VALUES(p_document,p_actor,p_candidate,p_expected,p_path,p_filename,p_hash,now());
  task:=public.enqueue_task(p_actor,'resume_extract',jsonb_build_object('documentId',p_document),'resume:'||p_document||':v1');
  UPDATE public.candidate_documents SET task_id=task WHERE id=p_document;RETURN task;
END; $function$;
CREATE OR REPLACE FUNCTION public.reserve_ai_call(p_task uuid, p_lease uuid, p_model text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE quota integer;counted integer;target uuid;BEGIN
  PERFORM check_task_lease(p_task,p_lease);
  PERFORM pg_advisory_xact_lock(hashtextextended('ai-budget:'||(now() AT TIME ZONE 'UTC')::date::text,0));
  SELECT ai_daily_limit INTO quota FROM workspace_settings WHERE id=true;
  SELECT count(*) INTO counted FROM provider_usage WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  IF counted>=quota THEN RAISE EXCEPTION 'Daily AI budget exhausted';END IF;
  INSERT INTO provider_usage(task_id,model) VALUES(p_task,p_model) RETURNING id INTO target;RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.retry_task(p_actor uuid, p_task uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE task public.background_tasks;
BEGIN
 SELECT * INTO task FROM public.background_tasks WHERE id=p_task FOR UPDATE;
 IF NOT public.task_actor_can_access(p_actor,p_task) THEN RAISE EXCEPTION 'Task access denied'; END IF;
 IF task.status<>'failed' THEN RAISE EXCEPTION 'Only failed tasks can be retried'; END IF;
 IF task.kind='resume_extract' THEN
  PERFORM 1 FROM public.candidate_documents WHERE task_id=p_task AND status NOT IN ('deleted','confirmed') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Document unavailable'; END IF;
  UPDATE public.candidate_documents SET status='queued',error=NULL WHERE task_id=p_task;
 END IF;
 UPDATE public.background_tasks SET status='queued',attempts=0,available_at=now(),lease_token=NULL,lease_until=NULL,error=NULL,result=NULL WHERE id=p_task;
 RETURN p_task;
END; $function$;
CREATE OR REPLACE FUNCTION public.revoke_candidate_share(p_actor uuid, p_share uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE share public.candidate_shares;
BEGIN
  SELECT * INTO share FROM public.candidate_shares WHERE id = p_share;
  IF NOT FOUND THEN RETURN false; END IF;
  IF share.pushed_by <> p_actor THEN
    RETURN false;
  END IF;
  UPDATE public.candidate_shares SET revoked_at = now() WHERE id = p_share;
  RETURN true;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.safe_schedule_cron_job(p_job_name text, p_schedule text, p_command text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = p_job_name) THEN
    PERFORM cron.unschedule(p_job_name);
  END IF;
  PERFORM cron.schedule(p_job_name, p_schedule, p_command);
END;
$function$;
CREATE OR REPLACE FUNCTION public.save_application_answer_snapshot(p_actor uuid, p_intent uuid, p_submission uuid, p_candidate uuid, p_attempt integer, p_event_key uuid, p_portal text, p_url text, p_profile_version integer, p_answers jsonb, p_observed_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE prior public.application_answer_snapshots; next_revision integer; saved public.application_answer_snapshots;
BEGIN
 IF NOT public.candidate_actor_can_access(p_actor,p_candidate) THEN RAISE EXCEPTION 'Candidate access denied'; END IF;
 IF p_attempt<1 OR p_answers IS NULL OR jsonb_typeof(p_answers)<>'array' OR jsonb_array_length(p_answers)>100 THEN RAISE EXCEPTION 'Invalid answer snapshot'; END IF;
 IF p_intent IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.application_intents WHERE id=p_intent AND candidate_id=p_candidate AND submission_id=p_submission AND owner_id=p_actor) THEN RAISE EXCEPTION 'Application intent mismatch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.job_submissions WHERE id=p_submission AND candidate_id=p_candidate) THEN RAISE EXCEPTION 'Submission mismatch'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_submission::text||':'||p_attempt::text,0));
 SELECT * INTO prior FROM public.application_answer_snapshots WHERE submission_id=p_submission AND attempt=p_attempt AND event_key=p_event_key;
 IF FOUND THEN RETURN jsonb_build_object('id',prior.id,'revision',prior.revision,'answers',prior.answers); END IF;
 SELECT COALESCE(max(revision),0)+1 INTO next_revision FROM public.application_answer_snapshots WHERE submission_id=p_submission AND attempt=p_attempt;
 INSERT INTO public.application_answer_snapshots(intent_id,submission_id,candidate_id,actor_id,attempt,event_key,revision,portal,portal_url,profile_version,answers,observed_at)
 VALUES(p_intent,p_submission,p_candidate,p_actor,p_attempt,p_event_key,next_revision,left(p_portal,100),left(p_url,2000),p_profile_version,p_answers,p_observed_at)
 RETURNING * INTO saved;
 RETURN jsonb_build_object('id',saved.id,'revision',saved.revision,'answers',saved.answers);
END; $function$;
CREATE OR REPLACE FUNCTION public.save_application_receipt_resume(p_actor uuid, p_candidate uuid, p_submission uuid, p_event_key uuid, p_resume jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  submission public.job_submissions;
  archive_order bigint;
BEGIN
  IF NOT public.candidate_actor_can_access(p_actor, p_candidate)
     OR jsonb_typeof(p_resume) IS DISTINCT FROM 'object' OR p_resume ? 'base64' THEN
    RAISE EXCEPTION 'Invalid receipt resume';
  END IF;

  SELECT * INTO submission FROM public.job_submissions
    WHERE id = p_submission AND candidate_id = p_candidate FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission mismatch'; END IF;

  SELECT max(receipt_order) INTO archive_order FROM (
    SELECT COALESCE(event.receipt_order, 0) AS receipt_order FROM public.extension_submission_events event
      WHERE event.event_key = p_event_key AND event.submission_id = p_submission
        AND event.candidate_id = p_candidate AND event.actor_id = p_actor
    UNION ALL
    SELECT COALESCE(event.receipt_order, 0) FROM public.browser_capture_events event
      JOIN public.application_intents intent ON intent.id = event.intent_id
      WHERE event.event_key = p_event_key AND event.status = 'submitted'
        AND intent.submission_id = p_submission AND intent.candidate_id = p_candidate AND intent.owner_id = p_actor
  ) AS receipts;
  IF archive_order IS NULL THEN RAISE EXCEPTION 'Application receipt mismatch'; END IF;

  IF submission.applied_resume_event_key = p_event_key
     OR archive_order <= submission.applied_resume_receipt_order
     OR (archive_order = 0 AND submission.applied_resume IS NOT NULL
         AND submission.applied_resume <> 'null'::jsonb AND NOT (submission.applied_resume ? 'base64')) THEN
    RETURN submission.applied_resume;
  END IF;

  UPDATE public.job_submissions SET applied_resume = p_resume,
    applied_resume_event_key = p_event_key, applied_resume_receipt_order = archive_order
    WHERE id = p_submission;
  UPDATE public.outside_jobs SET applied_resume = p_resume
    WHERE submission_id = p_submission AND candidate_id = p_candidate AND capture_owner_id = p_actor;
  RETURN p_resume;
END;
$function$;
CREATE OR REPLACE FUNCTION public.save_candidate_profile(p_actor uuid, p_id uuid, p_expected integer, p_fields jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor public.profiles; prior public.candidates; incoming public.candidates; result uuid; cleaned_facts jsonb;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active' AND role IN ('candidate');
  IF NOT FOUND THEN RAISE EXCEPTION 'Active account required'; END IF;
  cleaned_facts := p_fields - 'user_id' - 'created_by' - 'version' - 'id' - 'resume_url'
    - 'demographics' - 'gender' - 'race' - 'race_ethnicity' - 'veteran' - 'veteran_status' - 'disability' - 'disability_status';
  SELECT * INTO incoming FROM jsonb_populate_record(NULL::public.candidates, cleaned_facts);
  IF incoming.full_name IS NULL OR length(trim(incoming.full_name)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Full name is required'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO prior FROM public.candidates WHERE id=p_id FOR UPDATE;
    IF NOT FOUND OR prior.user_id IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Candidate access denied'; END IF;
    IF p_expected IS DISTINCT FROM prior.version THEN RAISE EXCEPTION 'Profile changed; reload before saving'; END IF;
    result:=p_id;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text,0));
    IF EXISTS(SELECT 1 FROM public.candidates WHERE user_id=p_actor) THEN RAISE EXCEPTION 'Your profile already exists; edit it instead'; END IF;
    INSERT INTO public.candidates(full_name,user_id,created_by)
      VALUES(trim(incoming.full_name),p_actor,p_actor) RETURNING id INTO result;
  END IF;
  UPDATE public.candidates SET
    full_name=trim(incoming.full_name),email=incoming.email,phone=incoming.phone,linkedin_url=incoming.linkedin_url,
    current_city=incoming.current_city,current_state=incoming.current_state,full_address=incoming.full_address,visa_status=incoming.visa_status,
    work_authorization=COALESCE(incoming.work_authorization, cleaned_facts->>'work_authorization', incoming.visa_status),
    authorized_in_usa=incoming.authorized_in_usa,need_sponsorship_now=incoming.need_sponsorship_now,need_sponsorship_future=incoming.need_sponsorship_future,
    current_employer=incoming.current_employer,current_job_title=incoming.current_job_title,employment_status=incoming.employment_status,
    total_experience_years=incoming.total_experience_years,relevant_experience_years=incoming.relevant_experience_years,
    notice_period=incoming.notice_period,available_to_join=incoming.available_to_join,interview_availability=incoming.interview_availability,
    open_to_relocation=incoming.open_to_relocation,preferred_work_type=incoming.preferred_work_type,preferred_locations=incoming.preferred_locations,
    current_salary=incoming.current_salary,expected_salary=incoming.expected_salary,employment_types=incoming.employment_types,
    highest_qualification=incoming.highest_qualification,university_name=incoming.university_name,graduation_year=incoming.graduation_year,
    target_job_titles=incoming.target_job_titles,primary_skills=incoming.primary_skills,secondary_skills=incoming.secondary_skills,
    certifications=incoming.certifications,is_active_bench=COALESCE(incoming.is_active_bench,false),notes=incoming.notes,provenance_status='confirmed',
    employment_history=COALESCE(incoming.employment_history,'[]'::jsonb),education_history=COALESCE(incoming.education_history,'[]'::jsonb),
    evidence=COALESCE(incoming.evidence,'[]'::jsonb),confirmed_facts=cleaned_facts,
    version=version+1 WHERE id=result;
  RETURN result;
END; $function$;
CREATE OR REPLACE FUNCTION public.save_candidate_share(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text)
 RETURNS public.candidate_shares
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE existing public.candidate_shares;
BEGIN
  IF NOT public.candidate_actor_can_share(p_actor, p_candidate) THEN
    RAISE EXCEPTION 'Candidate not found or not assigned to this account.';
  END IF;
  IF NOT public.candidate_recipient_is_client(p_recipient, p_candidate) THEN
    RAISE EXCEPTION 'Recipient account is not a valid client for this candidate.';
  END IF;
  SELECT * INTO existing FROM public.candidate_shares
    WHERE candidate_id = p_candidate AND recipient_id = p_recipient;
  IF FOUND AND existing.revoked_at IS NOT NULL THEN
    UPDATE public.candidate_shares
      SET share_token = encode(gen_random_bytes(24), 'base64'), pushed_by = p_actor,
          label = p_label, revoked_at = NULL
      WHERE id = existing.id
      RETURNING * INTO existing;
    RETURN existing;
  END IF;
  INSERT INTO public.candidate_shares (candidate_id, recipient_id, pushed_by, label, share_token)
  VALUES (p_candidate, p_recipient, p_actor, p_label, encode(gen_random_bytes(24), 'base64'))
  ON CONFLICT (candidate_id, recipient_id) DO UPDATE SET pushed_by = EXCLUDED.pushed_by, label = EXCLUDED.label
  RETURNING * INTO existing;
  RETURN existing;
END;
$function$;
CREATE OR REPLACE FUNCTION public.save_job_requirements(p_task uuid, p_lease uuid, p_job uuid, p_version integer, p_data jsonb, p_model text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM check_task_lease(p_task,p_lease);
  PERFORM 1 FROM jobs WHERE id=p_job AND version=p_version FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job changed'; END IF;
  UPDATE job_requirements SET data=p_data,model=p_model WHERE job_id=p_job AND job_version=p_version AND task_id=p_task AND data IS NULL;
  IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM job_requirements WHERE job_id=p_job AND job_version=p_version AND data IS NOT NULL) THEN
    RAISE EXCEPTION 'Requirement claim lost';
  END IF;
END;$function$;
CREATE OR REPLACE FUNCTION public.save_job_snapshot(p_task uuid, p_lease uuid, p_source uuid, p_jobs jsonb, p_complete boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item jsonb; total integer;BEGIN
 PERFORM check_task_lease(p_task,p_lease);
 PERFORM 1 FROM job_sources WHERE id=p_source AND enabled FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Source no longer enabled';END IF;
 IF NOT EXISTS(SELECT 1 FROM background_tasks WHERE id=p_task AND kind='source_sync' AND payload->>'sourceId'=p_source::text) THEN RAISE EXCEPTION 'Invalid task source';END IF;
 IF EXISTS(SELECT 1 FROM source_sync_runs WHERE task_id=p_task) THEN RETURN jsonb_build_object('cached',true);END IF;
 IF jsonb_typeof(p_jobs)<>'array' THEN RAISE EXCEPTION 'Invalid jobs snapshot';END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_jobs) LOOP
 INSERT INTO jobs(source_id,external_id,title,company,source_url,application_url,location,department,description,description_html,employment_type,employment_evidence,arrangements,compensation,posted_at,closes_at,content_hash)
 VALUES(p_source,item->>'external_id',item->>'title',item->>'company',item->>'source_url',item->>'application_url',item->>'location',item->>'department',item->>'description',item->>'description_html',item->>'employment_type',item->>'employment_evidence',item->'arrangements',item->'compensation',NULLIF(item->>'posted_at','')::timestamptz,NULLIF(item->>'closes_at','')::timestamptz,item->>'content_hash')
 ON CONFLICT(source_id,external_id) DO UPDATE SET title=EXCLUDED.title,company=EXCLUDED.company,source_url=EXCLUDED.source_url,application_url=EXCLUDED.application_url,location=EXCLUDED.location,department=EXCLUDED.department,description=EXCLUDED.description,description_html=EXCLUDED.description_html,employment_type=EXCLUDED.employment_type,employment_evidence=EXCLUDED.employment_evidence,arrangements=EXCLUDED.arrangements,compensation=EXCLUDED.compensation,posted_at=EXCLUDED.posted_at,closes_at=EXCLUDED.closes_at,content_hash=EXCLUDED.content_hash,version=jobs.version+CASE WHEN jobs.content_hash<>EXCLUDED.content_hash THEN 1 ELSE 0 END,state='active',last_seen_at=now(),updated_at=CASE WHEN jobs.content_hash<>EXCLUDED.content_hash THEN now() ELSE jobs.updated_at END;
 END LOOP;
 IF p_complete THEN UPDATE jobs SET state='closed' WHERE source_id=p_source AND external_id NOT IN(SELECT value->>'external_id' FROM jsonb_array_elements(p_jobs));END IF;
 total:=jsonb_array_length(p_jobs);INSERT INTO source_sync_runs(source_id,task_id,complete,count) VALUES(p_source,p_task,p_complete,total);
 UPDATE job_sources SET last_checked_at=now(),last_success_at=CASE WHEN p_complete THEN now() ELSE last_success_at END,health=CASE WHEN p_complete THEN 'healthy' ELSE 'partial' END,error=CASE WHEN p_complete THEN NULL ELSE 'Incomplete snapshot; omitted jobs retained.' END WHERE id=p_source;
 RETURN jsonb_build_object('count',total,'complete',p_complete);END;$function$;
CREATE OR REPLACE FUNCTION public.save_recruiting_artifact(p_task uuid, p_lease uuid, p_candidate uuid, p_job uuid, p_cv integer, p_jv integer, p_data jsonb, p_model text, p_packet boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate public.candidates; job public.jobs; task public.background_tasks; target uuid; submission uuid; actor public.profiles;
BEGIN
  PERFORM public.check_task_lease(p_task,p_lease);
  SELECT * INTO task FROM public.background_tasks WHERE id=p_task;
  SELECT * INTO actor FROM public.profiles WHERE id=task.actor_id AND status='active';
  SELECT * INTO candidate FROM public.candidates WHERE id=p_candidate FOR UPDATE;
  SELECT * INTO job FROM public.jobs WHERE id=p_job FOR UPDATE;
  IF actor.id IS NULL OR candidate.version IS DISTINCT FROM p_cv OR job.version IS DISTINCT FROM p_jv OR candidate.provenance_status<>'confirmed' OR job.state='closed' THEN
    RAISE EXCEPTION 'Candidate or job changed; review and retry';
  END IF;
  IF task.payload->>'candidateId'<>p_candidate::text OR task.payload->>'jobId'<>p_job::text OR NOT public.candidate_actor_can_access(task.actor_id,p_candidate) THEN
    RAISE EXCEPTION 'Artifact access denied';
  END IF;
  IF p_packet THEN
    IF task.kind<>'packet_generate' THEN RAISE EXCEPTION 'Invalid packet task'; END IF;
    SELECT id INTO target FROM public.submission_packets WHERE task_id=p_task;
    IF target IS NOT NULL THEN RETURN target; END IF;
    INSERT INTO public.job_submissions(candidate_id,company_name,job_title,job_url,job_id,status,notes)
      VALUES(p_candidate,job.company,job.title,job.application_url,p_job,'Draft','Draft prepared; no external application submitted.') RETURNING id INTO submission;
    INSERT INTO public.submission_packets(candidate_id,job_id,candidate_version,job_version,data,submission_id,task_id)
      VALUES(p_candidate,p_job,p_cv,p_jv,p_data,submission,p_task) RETURNING id INTO target;
  ELSE
    IF task.kind<>'candidate_match' THEN RAISE EXCEPTION 'Invalid match task'; END IF;
    INSERT INTO public.candidate_matches(candidate_id,job_id,candidate_version,job_version,data,model)
      VALUES(p_candidate,p_job,p_cv,p_jv,p_data,p_model)
      ON CONFLICT(candidate_id,job_id,candidate_version,job_version,prompt_version) DO UPDATE SET data=candidate_matches.data RETURNING id INTO target;
  END IF;
  RETURN target;
END; $function$;
CREATE OR REPLACE FUNCTION public.save_resume_extraction(p_task uuid, p_lease uuid, p_document uuid, p_data jsonb, p_model text, p_prompt text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE document public.candidate_documents; BEGIN
  PERFORM check_task_lease(p_task,p_lease);
  SELECT * INTO document FROM candidate_documents WHERE id=p_document AND task_id=p_task AND status IN('queued','processing','failed','review') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Document is no longer awaiting extraction';END IF;
  INSERT INTO resume_extractions(document_id,data,model,prompt_version) VALUES(p_document,p_data,p_model,p_prompt) ON CONFLICT(document_id) DO NOTHING;
  UPDATE candidate_documents SET status='review',error=NULL WHERE id=p_document;
END; $function$;
CREATE OR REPLACE FUNCTION public.save_rtr_document(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid DEFAULT NULL::uuid, p_vendor_name text DEFAULT NULL::text, p_vendor_contact_name text DEFAULT NULL::text, p_vendor_contact_email text DEFAULT NULL::text, p_vendor_contact_phone text DEFAULT NULL::text, p_rtr_type text DEFAULT 'vendor_rtr'::text, p_rtr_status text DEFAULT 'received'::text, p_rtr_date date DEFAULT CURRENT_DATE, p_expiration_date date DEFAULT NULL::date, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    actor public.profiles;
    submission public.job_submissions;
    candidate public.candidates;
    rtr public.rtr_documents;
BEGIN
    SELECT * INTO actor FROM public.profiles WHERE id = p_actor AND status = 'active' AND role IN ('candidate');
    IF actor.id IS NULL THEN
        RAISE EXCEPTION 'Active candidate account required';
    END IF;

    SELECT * INTO submission FROM public.job_submissions WHERE id = p_submission FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Submission not found';
    END IF;

    IF submission.candidate_id IS DISTINCT FROM p_candidate THEN
        RAISE EXCEPTION 'Submission candidate mismatch';
    END IF;

    IF NOT public.candidate_actor_can_access(p_actor, p_candidate) THEN
        RAISE EXCEPTION 'Candidate access denied';
    END IF;

    INSERT INTO public.rtr_documents (
        submission_id, candidate_id,
        filename, mime_type, base64,
        vendor_id, vendor_name, vendor_contact_name, vendor_contact_email, vendor_contact_phone,
        rtr_type, rtr_status, rtr_date, expiration_date, notes, uploaded_by,
        hourly_rate, daily_rate, monthly_rate, annual_rate, currency
    ) VALUES (
        p_submission, p_candidate,
        left(p_filename, 255), left(p_mime_type, 100), p_base64,
        p_vendor_id, left(p_vendor_name, 200), left(p_vendor_contact_name, 200),
        left(p_vendor_contact_email, 255), left(p_vendor_contact_phone, 50),
        p_rtr_type, p_rtr_status, p_rtr_date, p_expiration_date, left(p_notes, 2000), p_actor,
        p_hourly_rate, p_daily_rate, p_monthly_rate, p_annual_rate, p_currency
    ) RETURNING * INTO rtr;

    UPDATE public.job_submissions
    SET rtr_document = jsonb_build_object(
        'id', rtr.id,
        'filename', rtr.filename,
        'mime_type', rtr.mime_type,
        'vendor_name', rtr.vendor_name,
        'rtr_type', rtr.rtr_type,
        'rtr_status', rtr.rtr_status,
        'rtr_date', rtr.rtr_date,
        'expiration_date', rtr.expiration_date,
        'created_at', rtr.created_at
    )
    WHERE id = p_submission;

    INSERT INTO public.audit_events (actor_id, action, subject_id, metadata)
    VALUES (p_actor, 'rtr_document_saved', rtr.id,
        jsonb_build_object(
            'submission_id', p_submission,
            'candidate_id', p_candidate,
            'filename', p_filename,
            'vendor_name', p_vendor_name,
            'rtr_type', p_rtr_type,
            'rtr_status', p_rtr_status
        )
    );

    RETURN jsonb_build_object(
        'id', rtr.id,
        'submission_id', rtr.submission_id,
        'candidate_id', rtr.candidate_id,
        'filename', rtr.filename,
        'vendor_name', rtr.vendor_name,
        'rtr_type', rtr.rtr_type,
        'rtr_status', rtr.rtr_status,
        'rtr_date', rtr.rtr_date,
        'expiration_date', rtr.expiration_date,
        'created_at', rtr.created_at
    );
END; $function$;
CREATE OR REPLACE FUNCTION public.save_rtr_document_extended(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text DEFAULT NULL::text, p_vendor_id uuid DEFAULT NULL::uuid, p_vendor_name text DEFAULT NULL::text, p_vendor_contact_name text DEFAULT NULL::text, p_vendor_contact_email text DEFAULT NULL::text, p_vendor_contact_phone text DEFAULT NULL::text, p_rtr_type text DEFAULT 'vendor_rtr'::text, p_rtr_status text DEFAULT 'received'::text, p_rtr_date date DEFAULT CURRENT_DATE, p_expiration_date date DEFAULT NULL::date, p_notes text DEFAULT NULL::text, p_hourly_rate numeric DEFAULT NULL::numeric, p_daily_rate numeric DEFAULT NULL::numeric, p_weekly_rate numeric DEFAULT NULL::numeric, p_monthly_rate numeric DEFAULT NULL::numeric, p_annual_rate numeric DEFAULT NULL::numeric, p_currency character DEFAULT 'USD'::bpchar)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    actor public.profiles;
    submission public.job_submissions;
    candidate public.candidates;
    rtr public.rtr_documents;
    primary_rate text;
    rate_type text;
BEGIN
    -- Verify actor is active staff
    SELECT * INTO actor FROM public.profiles WHERE id = p_actor AND status = 'active';
    IF actor.id IS NULL OR actor.role NOT IN ('recruiter', 'technical_recruiter', 'super_admin') THEN
        RAISE EXCEPTION 'Active recruiting staff required';
    END IF;

    -- Verify submission exists and matches candidate
    SELECT * INTO submission FROM public.job_submissions WHERE id = p_submission FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Submission not found';
    END IF;

    IF submission.candidate_id IS DISTINCT FROM p_candidate THEN
        RAISE EXCEPTION 'Submission candidate mismatch';
    END IF;

    -- Verify candidate access
    IF NOT public.candidate_actor_can_access(p_actor, p_candidate) THEN
        RAISE EXCEPTION 'Candidate access denied';
    END IF;

    -- Determine primary rate and type
    IF p_hourly_rate IS NOT NULL THEN
        primary_rate := p_hourly_rate::text;
        rate_type := 'hourly';
    ELSIF p_daily_rate IS NOT NULL THEN
        primary_rate := p_daily_rate::text;
        rate_type := 'daily';
    ELSIF p_weekly_rate IS NOT NULL THEN
        primary_rate := p_weekly_rate::text;
        rate_type := 'weekly';
    ELSIF p_monthly_rate IS NOT NULL THEN
        primary_rate := p_monthly_rate::text;
        rate_type := 'monthly';
    ELSIF p_annual_rate IS NOT NULL THEN
        primary_rate := p_annual_rate::text;
        rate_type := 'annual';
    END IF;

    -- Insert RTR document
    INSERT INTO public.rtr_documents (
        submission_id, candidate_id,
        filename, mime_type, base64,
        vendor_id, vendor_name, vendor_contact_name, vendor_contact_email, vendor_contact_phone,
        rtr_type, rtr_status, rtr_date, expiration_date, notes, uploaded_by,
        hourly_rate, daily_rate, weekly_rate, monthly_rate, annual_rate, currency
    ) VALUES (
        p_submission, p_candidate,
        left(p_filename, 255), left(p_mime_type, 100), p_base64,
        p_vendor_id, left(p_vendor_name, 200), left(p_vendor_contact_name, 200),
        left(p_vendor_contact_email, 255), left(p_vendor_contact_phone, 50),
        p_rtr_type, p_rtr_status, p_rtr_date, p_expiration_date, left(p_notes, 2000), p_actor,
        p_hourly_rate, p_daily_rate, p_weekly_rate, p_monthly_rate, p_annual_rate, p_currency
    ) RETURNING * INTO rtr;

    -- Update the job_submissions with the latest RTR document reference
    UPDATE public.job_submissions
    SET rtr_document = jsonb_build_object(
        'id', rtr.id,
        'filename', rtr.filename,
        'mime_type', rtr.mime_type,
        'vendor_name', rtr.vendor_name,
        'rtr_type', rtr.rtr_type,
        'rtr_status', rtr.rtr_status,
        'rtr_date', rtr.rtr_date,
        'expiration_date', rtr.expiration_date,
        'hourly_rate', rtr.hourly_rate,
        'daily_rate', rtr.daily_rate,
        'weekly_rate', rtr.weekly_rate,
        'monthly_rate', rtr.monthly_rate,
        'annual_rate', rtr.annual_rate,
        'currency', rtr.currency,
        'created_at', rtr.created_at
    )
    WHERE id = p_submission;

    -- Also update submitted_rate if it's still empty
    IF submission.submitted_rate IS NULL AND primary_rate IS NOT NULL THEN
        UPDATE public.job_submissions
        SET submitted_rate = primary_rate || CASE WHEN rate_type = 'hourly' THEN '/hr'
               WHEN rate_type = 'daily' THEN '/day'
               WHEN rate_type = 'weekly' THEN '/wk'
               WHEN rate_type = 'monthly' THEN '/mo'
               WHEN rate_type = 'annual' THEN '/yr'
               ELSE '' END
        WHERE id = p_submission;
    END IF;

    -- Audit log
    INSERT INTO public.audit_events (actor_id, action, subject_id, metadata)
    VALUES (p_actor, 'rtr_document_saved', rtr.id,
        jsonb_build_object(
            'submission_id', p_submission,
            'candidate_id', p_candidate,
            'filename', p_filename,
            'vendor_name', p_vendor_name,
            'rtr_type', p_rtr_type,
            'rtr_status', p_rtr_status,
            'rate_type', rate_type,
            'primary_rate', primary_rate
        )
    );

    RETURN jsonb_build_object(
        'id', rtr.id,
        'submission_id', rtr.submission_id,
        'candidate_id', rtr.candidate_id,
        'filename', rtr.filename,
        'mime_type', rtr.mime_type,
        'vendor_name', rtr.vendor_name,
        'rtr_type', rtr.rtr_type,
        'rtr_status', rtr.rtr_status,
        'rtr_date', rtr.rtr_date,
        'expiration_date', rtr.expiration_date,
        'hourly_rate', rtr.hourly_rate,
        'daily_rate', rtr.daily_rate,
        'weekly_rate', rtr.weekly_rate,
        'monthly_rate', rtr.monthly_rate,
        'annual_rate', rtr.annual_rate,
        'currency', rtr.currency,
        'created_at', rtr.created_at
    );
END; $function$;
CREATE OR REPLACE FUNCTION public.set_candidate_staff_assignment(p_actor uuid, p_candidate uuid, p_profile uuid, p_assignment_role text, p_assigned boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE expected_role text; current_id uuid; result_id uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='super_admin' AND status='active') THEN
    RAISE EXCEPTION 'Active administrator required';
  END IF;
  IF p_assignment_role NOT IN ('recruiter','technical_recruiter') THEN RAISE EXCEPTION 'Invalid assignment role'; END IF;
  expected_role:=p_assignment_role;
  IF NOT EXISTS(SELECT 1 FROM public.candidates WHERE id=p_candidate) THEN RAISE EXCEPTION 'Candidate not found'; END IF;
  SELECT id INTO current_id FROM public.candidate_staff_assignments
    WHERE candidate_id=p_candidate AND assignment_role=p_assignment_role AND ended_at IS NULL FOR UPDATE;
  IF p_assigned THEN
    IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_profile AND role::text=expected_role AND status='active') THEN
      RAISE EXCEPTION 'Select an active staff member with the requested role';
    END IF;
    IF current_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.candidate_staff_assignments WHERE id=current_id AND profile_id=p_profile) THEN
      RETURN current_id;
    END IF;
    IF current_id IS NOT NULL THEN UPDATE public.candidate_staff_assignments SET ended_at=now() WHERE id=current_id; END IF;
    INSERT INTO public.candidate_staff_assignments(candidate_id,profile_id,assignment_role,assigned_by)
      VALUES(p_candidate,p_profile,p_assignment_role,p_actor) RETURNING id INTO result_id;
  ELSE
    IF current_id IS NULL THEN RETURN NULL; END IF;
    IF p_profile IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.candidate_staff_assignments WHERE id=current_id AND profile_id=p_profile) THEN
      RAISE EXCEPTION 'Assignment changed; reload before removing it';
    END IF;
    UPDATE public.candidate_staff_assignments SET ended_at=now() WHERE id=current_id RETURNING id INTO result_id;
  END IF;
  IF p_assignment_role='recruiter' THEN
    UPDATE public.candidates SET assigned_recruiter_id=CASE WHEN p_assigned THEN p_profile ELSE NULL END WHERE id=p_candidate;
  ELSE
    UPDATE public.candidates SET assigned_technical_recruiter_id=CASE WHEN p_assigned THEN p_profile ELSE NULL END WHERE id=p_candidate;
  END IF;
  INSERT INTO public.audit_events(actor_id,action,subject_id,metadata)
    VALUES(p_actor,CASE WHEN p_assigned THEN 'candidate_staff_assigned' ELSE 'candidate_staff_unassigned' END,p_candidate,
      jsonb_build_object('profile_id',p_profile,'assignment_role',p_assignment_role,'assignment_id',result_id));
  RETURN result_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.set_staff_account_status(p_actor uuid, p_profile uuid, p_status public.account_status)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target public.profiles;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='super_admin' AND status='active') THEN RAISE EXCEPTION 'Active administrator required'; END IF;
 SELECT * INTO target FROM public.profiles WHERE id=p_profile FOR UPDATE;
 IF NOT FOUND OR target.role NOT IN ('recruiter','technical_recruiter') THEN RAISE EXCEPTION 'Choose a recruiter or technical recruiter account'; END IF;
 UPDATE public.profiles SET status=p_status WHERE id=p_profile;
 INSERT INTO public.audit_events(actor_id,action,subject_id,metadata) VALUES(p_actor,'profile_status_changed',p_profile,jsonb_build_object('from',target.status,'to',p_status));
END; $function$;
CREATE OR REPLACE FUNCTION public.task_actor_can_access(p_actor uuid, p_task uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor public.profiles; task public.background_tasks; document public.candidate_documents;
BEGIN
 SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO task FROM public.background_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 IF task.actor_id<>p_actor THEN RETURN false; END IF;
 IF task.kind='resume_extract' THEN
  SELECT * INTO document FROM public.candidate_documents WHERE task_id=p_task AND status<>'deleted';
  IF NOT FOUND THEN RETURN false; END IF;
  IF document.candidate_id IS NULL THEN RETURN document.owner_id=p_actor; END IF;
  RETURN public.candidate_actor_can_access(p_actor,document.candidate_id);
 ELSIF task.kind IN ('candidate_match','packet_generate','resume_tailor','application_answers') THEN
  IF task.payload ? 'candidateId' THEN
    RETURN public.candidate_actor_can_access(p_actor,(task.payload->>'candidateId')::uuid);
  END IF;
  RETURN true;
 ELSIF task.kind='source_sync' THEN
  RETURN true;
 ELSE
  RETURN false;
 END IF;
END; $function$;
CREATE OR REPLACE FUNCTION public.task_profile_can_read(p_task uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT public.task_actor_can_access(auth.uid(),p_task)
$function$;
CREATE OR REPLACE FUNCTION public.trigger_task_webhook()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  settings app_private.worker_settings%ROWTYPE;
BEGIN
  SELECT * INTO settings FROM app_private.worker_settings WHERE id AND enabled;
  IF NOT FOUND OR settings.webhook_url = '' OR settings.webhook_secret = '' THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url := settings.webhook_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', settings.webhook_secret
    ),
    body := jsonb_build_object(
      'type', TG_OP,
      'table', TG_TABLE_NAME,
      'record', row_to_json(NEW)
    ),
    timeout_milliseconds := 10000
  );
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_rtr_status(p_actor uuid, p_rtr_id uuid, p_rtr_status text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    actor public.profiles;
    rtr public.rtr_documents;
BEGIN
    SELECT * INTO actor FROM public.profiles WHERE id = p_actor AND status = 'active' AND role IN ('candidate');
    IF actor.id IS NULL THEN
        RAISE EXCEPTION 'Active candidate account required';
    END IF;

    SELECT * INTO rtr FROM public.rtr_documents WHERE id = p_rtr_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RTR document not found';
    END IF;

    IF NOT public.candidate_actor_can_access(p_actor, rtr.candidate_id) THEN
        RAISE EXCEPTION 'Candidate access denied';
    END IF;

    UPDATE public.rtr_documents
    SET rtr_status = p_rtr_status,
        notes = COALESCE(left(p_notes, 2000), rtr.notes),
        updated_at = now()
    WHERE id = p_rtr_id
    RETURNING * INTO rtr;

    UPDATE public.job_submissions
    SET rtr_document = jsonb_build_object(
        'id', rtr.id,
        'filename', rtr.filename,
        'mime_type', rtr.mime_type,
        'vendor_name', rtr.vendor_name,
        'rtr_type', rtr.rtr_type,
        'rtr_status', rtr.rtr_status,
        'rtr_date', rtr.rtr_date,
        'expiration_date', rtr.expiration_date,
        'created_at', rtr.created_at
    )
    WHERE id = rtr.submission_id;

    INSERT INTO public.audit_events (actor_id, action, subject_id, metadata)
    VALUES (p_actor, 'rtr_status_updated', rtr.id,
        jsonb_build_object('old_status', rtr.rtr_status, 'new_status', p_rtr_status, 'notes', p_notes)
    );

    RETURN jsonb_build_object('id', rtr.id, 'rtr_status', rtr.rtr_status, 'updated_at', rtr.updated_at);
END; $function$;
CREATE OR REPLACE FUNCTION public.workspace_metrics(p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor public.profiles; result jsonb;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id=p_actor AND status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Account access denied'; END IF;
  SELECT jsonb_build_object(
    'candidates',(SELECT count(*) FROM public.candidates c WHERE public.candidate_actor_can_access(p_actor,c.id)),
    'submissions',(SELECT count(*) FROM public.job_submissions s WHERE public.candidate_actor_can_access(p_actor,s.candidate_id)),
    'confirmed',(SELECT count(*) FROM public.job_submissions s WHERE s.capture_status='confirmed' AND public.candidate_actor_can_access(p_actor,s.candidate_id)),
    'contractJobs',(SELECT count(*) FROM public.jobs WHERE state<>'closed' AND employment_type='contract'),
    'activity',COALESCE((SELECT jsonb_agg(row_to_json(activity)) FROM (
      SELECT s.submission_date::text AS date,count(*) AS submissions FROM public.job_submissions s
      WHERE s.submission_date>=current_date-30 AND public.candidate_actor_can_access(p_actor,s.candidate_id)
      GROUP BY s.submission_date ORDER BY s.submission_date) activity),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END; $function$;
ALTER TABLE "app_private"."worker_settings" ALTER COLUMN "id" SET DEFAULT true;
ALTER TABLE "app_private"."worker_settings" ALTER COLUMN "enabled" SET DEFAULT false;
ALTER TABLE "app_private"."worker_settings" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "private"."user_ai_provider_secrets" ALTER COLUMN "encryption_version" SET DEFAULT 1;
ALTER TABLE "private"."user_ai_provider_secrets" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "private"."user_ai_provider_secrets" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."application_answer_snapshots" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."application_answer_snapshots" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."application_intents" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."application_intents" ALTER COLUMN "attempt" SET DEFAULT 0;
ALTER TABLE "public"."application_intents" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."audit_events" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."audit_events" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."audit_events" ALTER COLUMN "metadata" SET DEFAULT '{}'::jsonb;
ALTER TABLE "public"."background_tasks" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."background_tasks" ALTER COLUMN "status" SET DEFAULT 'queued'::text;
ALTER TABLE "public"."background_tasks" ALTER COLUMN "attempts" SET DEFAULT 0;
ALTER TABLE "public"."background_tasks" ALTER COLUMN "available_at" SET DEFAULT now();
ALTER TABLE "public"."background_tasks" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."background_tasks" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."browser_capture_events" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."browser_capture_events" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."browser_capture_events" ALTER COLUMN "receipt_order" SET DEFAULT nextval('public.application_receipt_order'::regclass);
ALTER TABLE "public"."candidate_documents" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."candidate_documents" ALTER COLUMN "status" SET DEFAULT 'queued'::text;
ALTER TABLE "public"."candidate_documents" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."candidate_matches" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."candidate_matches" ALTER COLUMN "prompt_version" SET DEFAULT 'match-v1'::text;
ALTER TABLE "public"."candidate_matches" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."candidate_shares" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."candidate_shares" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."candidates" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."candidates" ALTER COLUMN "is_active_bench" SET DEFAULT false;
ALTER TABLE "public"."candidates" ALTER COLUMN "created_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."candidates" ALTER COLUMN "updated_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."candidates" ALTER COLUMN "version" SET DEFAULT 1;
ALTER TABLE "public"."candidates" ALTER COLUMN "provenance_status" SET DEFAULT 'legacy_unconfirmed'::text;
ALTER TABLE "public"."candidates" ALTER COLUMN "confirmed_facts" SET DEFAULT '{}'::jsonb;
ALTER TABLE "public"."candidates" ALTER COLUMN "employment_history" SET DEFAULT '[]'::jsonb;
ALTER TABLE "public"."candidates" ALTER COLUMN "education_history" SET DEFAULT '[]'::jsonb;
ALTER TABLE "public"."candidates" ALTER COLUMN "evidence" SET DEFAULT '[]'::jsonb;
ALTER TABLE "public"."demographic_preferences" ALTER COLUMN "enabled" SET DEFAULT false;
ALTER TABLE "public"."demographic_preferences" ALTER COLUMN "answers" SET DEFAULT '{}'::jsonb;
ALTER TABLE "public"."demographic_preferences" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."demographic_preferences" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."email_confirmation_events" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."email_confirmation_events" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."email_connections" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."email_connections" ALTER COLUMN "status" SET DEFAULT 'connected'::text;
ALTER TABLE "public"."email_connections" ALTER COLUMN "sender_domains" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."email_connections" ALTER COLUMN "sync_after" SET DEFAULT (now() - '7 days'::interval);
ALTER TABLE "public"."email_connections" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."email_receipts" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."email_receipts" ALTER COLUMN "recipients" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."email_receipts" ALTER COLUMN "disposition" SET DEFAULT 'needs_review'::text;
ALTER TABLE "public"."email_receipts" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "context" SET DEFAULT ''::text;
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "metrics" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "skills" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "source_ref" SET DEFAULT ''::text;
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."experience_atoms" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."experience_employments" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."experience_employments" ALTER COLUMN "kind" SET DEFAULT 'job'::text;
ALTER TABLE "public"."experience_employments" ALTER COLUMN "location" SET DEFAULT ''::text;
ALTER TABLE "public"."experience_employments" ALTER COLUMN "is_current" SET DEFAULT false;
ALTER TABLE "public"."experience_employments" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."experience_employments" ALTER COLUMN "summary" SET DEFAULT ''::text;
ALTER TABLE "public"."experience_employments" ALTER COLUMN "link" SET DEFAULT ''::text;
ALTER TABLE "public"."experience_employments" ALTER COLUMN "stack" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."experience_employments" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."extension_credentials" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."extension_credentials" ALTER COLUMN "expires_at" SET DEFAULT (now() + '30 days'::interval);
ALTER TABLE "public"."extension_credentials" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."extension_submission_events" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."extension_submission_events" ALTER COLUMN "receipt_order" SET DEFAULT nextval('public.application_receipt_order'::regclass);
ALTER TABLE "public"."job_requirements" ALTER COLUMN "prompt_version" SET DEFAULT 'requirements-v1'::text;
ALTER TABLE "public"."job_requirements" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."job_sources" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."job_sources" ALTER COLUMN "enabled" SET DEFAULT true;
ALTER TABLE "public"."job_sources" ALTER COLUMN "health" SET DEFAULT 'not_connected'::text;
ALTER TABLE "public"."job_sources" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."job_submissions" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."job_submissions" ALTER COLUMN "submission_date" SET DEFAULT CURRENT_DATE;
ALTER TABLE "public"."job_submissions" ALTER COLUMN "status" SET DEFAULT 'Draft'::public.submission_status;
ALTER TABLE "public"."job_submissions" ALTER COLUMN "duplicate_flag" SET DEFAULT false;
ALTER TABLE "public"."job_submissions" ALTER COLUMN "created_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."job_submissions" ALTER COLUMN "updated_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."job_submissions" ALTER COLUMN "source_type" SET DEFAULT 'portal'::text;
ALTER TABLE "public"."jobs" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."jobs" ALTER COLUMN "description_html" SET DEFAULT ''::text;
ALTER TABLE "public"."jobs" ALTER COLUMN "version" SET DEFAULT 1;
ALTER TABLE "public"."jobs" ALTER COLUMN "state" SET DEFAULT 'active'::text;
ALTER TABLE "public"."jobs" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."jobs" ALTER COLUMN "last_seen_at" SET DEFAULT now();
ALTER TABLE "public"."jobs" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."jobs" ALTER COLUMN "is_external" SET DEFAULT false;
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "job_url" SET DEFAULT ''::text;
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "matched_skills" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "missing_skills" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "extracted_skills" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "status" SET DEFAULT 'Discovered'::text;
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."outside_jobs" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."portal_job_captures" ALTER COLUMN "captured_at" SET DEFAULT now();
ALTER TABLE "public"."profiles" ALTER COLUMN "role" SET DEFAULT 'candidate'::public.app_role;
ALTER TABLE "public"."profiles" ALTER COLUMN "status" SET DEFAULT 'active'::public.account_status;
ALTER TABLE "public"."profiles" ALTER COLUMN "created_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."profiles" ALTER COLUMN "updated_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE "public"."profiles" ALTER COLUMN "contacts" SET DEFAULT '{}'::jsonb;
ALTER TABLE "public"."provider_usage" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."provider_usage" ALTER COLUMN "status" SET DEFAULT 'reserved'::text;
ALTER TABLE "public"."provider_usage" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."resume_extractions" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."resume_extractions" ALTER COLUMN "schema_version" SET DEFAULT '1'::text;
ALTER TABLE "public"."resume_extractions" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "rtr_type" SET DEFAULT 'vendor_rtr'::text;
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "rtr_status" SET DEFAULT 'received'::text;
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "rtr_date" SET DEFAULT CURRENT_DATE;
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "currency" SET DEFAULT 'USD'::bpchar;
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."rtr_documents" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."screening_answer_bank" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."screening_answer_bank" ALTER COLUMN "provenance" SET DEFAULT 'candidate'::text;
ALTER TABLE "public"."screening_answer_bank" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."screening_answer_bank" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."screening_answers" ALTER COLUMN "desired_salary_amount" SET DEFAULT NULL::numeric;
ALTER TABLE "public"."screening_answers" ALTER COLUMN "desired_salary_currency" SET DEFAULT NULL::bpchar;
ALTER TABLE "public"."screening_answers" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."screening_answers" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."source_sync_runs" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."source_sync_runs" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."submission_packets" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."submission_packets" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "mode" SET DEFAULT 'server'::text;
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "provider" SET DEFAULT 'server'::text;
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "routing" SET DEFAULT 'server'::text;
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "credential_source" SET DEFAULT 'server'::text;
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "config_version" SET DEFAULT 1;
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."user_ai_provider_configs" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."user_ai_provider_secrets" ALTER COLUMN "encryption_version" SET DEFAULT 1;
ALTER TABLE "public"."user_ai_provider_secrets" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."user_ai_provider_secrets" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."user_profiles" ALTER COLUMN "seniorities" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."user_profiles" ALTER COLUMN "excluded_skills" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."user_profiles" ALTER COLUMN "excluded_sources" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."user_profiles" ALTER COLUMN "excluded_companies" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."user_profiles" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."user_profiles" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."user_profiles" ALTER COLUMN "job_languages" SET DEFAULT '{}'::text[];
ALTER TABLE "public"."vendors" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "public"."vendors" ALTER COLUMN "data" SET DEFAULT '{}'::jsonb;
ALTER TABLE "public"."vendors" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "public"."vendors" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "public"."workspace_settings" ALTER COLUMN "id" SET DEFAULT true;
ALTER TABLE "public"."workspace_settings" ALTER COLUMN "ai_daily_limit" SET DEFAULT 100;
ALTER TABLE "public"."workspace_settings" ALTER COLUMN "source_sync_minutes" SET DEFAULT 30;
ALTER TABLE "public"."workspace_settings" ALTER COLUMN "updated_at" SET DEFAULT now();

-- Constraints, indexes, and table settings
ALTER TABLE "app_private"."worker_settings" ADD CONSTRAINT "worker_settings_id_check" CHECK ((id = true));
ALTER TABLE "app_private"."worker_settings" ADD CONSTRAINT "worker_settings_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_encryption_version_check" CHECK ((encryption_version >= 1));
ALTER TABLE "private"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_answers_check" CHECK (((jsonb_typeof(answers) = 'array'::text) AND (jsonb_array_length(answers) <= 100)));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_attempt_check" CHECK ((attempt >= 1));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_check" CHECK (((intent_id IS NOT NULL) OR (submission_id IS NOT NULL)));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_portal_check" CHECK ((length(portal) <= 100));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_portal_url_check" CHECK ((length(portal_url) <= 2000));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_revision_check" CHECK ((revision >= 1));
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_submission_id_attempt_event_ke_key" UNIQUE (submission_id, attempt, event_key);
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_owner_id_candidate_id_job_id_key" UNIQUE (owner_id, candidate_id, job_id);
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."audit_events" ADD CONSTRAINT "audit_events_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."background_tasks" ADD CONSTRAINT "background_tasks_kind_check" CHECK ((kind = ANY (ARRAY['resume_extract'::text, 'source_sync'::text, 'candidate_match'::text, 'packet_generate'::text, 'resume_tailor'::text, 'application_answers'::text])));
ALTER TABLE "public"."background_tasks" ADD CONSTRAINT "background_tasks_kind_idempotency_key_key" UNIQUE (kind, idempotency_key);
ALTER TABLE "public"."background_tasks" ADD CONSTRAINT "background_tasks_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."background_tasks" ADD CONSTRAINT "background_tasks_status_check" CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text])));
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_attempt_check" CHECK ((attempt >= 1));
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_evidence_check" CHECK ((length(evidence) <= 1000));
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_intent_id_event_key_key" UNIQUE (intent_id, event_key);
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_source_check" CHECK ((source = ANY (ARRAY['extension_observation'::text, 'recruiter_attestation'::text])));
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_status_check" CHECK ((status = ANY (ARRAY['in_progress'::text, 'submit_attempted'::text, 'submitted'::text, 'failed'::text])));
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_object_path_key" UNIQUE (object_path);
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_status_check" CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'review'::text, 'confirmed'::text, 'failed'::text, 'deleted'::text])));
ALTER TABLE "public"."candidate_matches" ADD CONSTRAINT "candidate_matches_candidate_id_job_id_candidate_version_job_key" UNIQUE (candidate_id, job_id, candidate_version, job_version, prompt_version);
ALTER TABLE "public"."candidate_matches" ADD CONSTRAINT "candidate_matches_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."candidate_shares" ADD CONSTRAINT "candidate_shares_candidate_id_recipient_id_key" UNIQUE (candidate_id, recipient_id);
ALTER TABLE "public"."candidate_shares" ADD CONSTRAINT "candidate_shares_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."candidates" ADD CONSTRAINT "candidates_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."candidates" ADD CONSTRAINT "candidates_provenance_status_check" CHECK ((provenance_status = ANY (ARRAY['legacy_unconfirmed'::text, 'confirmed'::text])));
ALTER TABLE "public"."demographic_preferences" ADD CONSTRAINT "demographic_preferences_answers_check" CHECK ((jsonb_typeof(answers) = 'object'::text));
ALTER TABLE "public"."demographic_preferences" ADD CONSTRAINT "demographic_preferences_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_evidence_source_check" CHECK ((evidence_source = ANY (ARRAY['mailbox_receipt'::text, 'recruiter_review'::text, 'candidate_review'::text])));
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_receipt_id_key" UNIQUE (receipt_id);
ALTER TABLE "public"."email_connections" ADD CONSTRAINT "email_connections_owner_id_provider_mailbox_email_key" UNIQUE (owner_id, provider, mailbox_email);
ALTER TABLE "public"."email_connections" ADD CONSTRAINT "email_connections_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."email_connections" ADD CONSTRAINT "email_connections_provider_check" CHECK ((provider = 'gmail'::text));
ALTER TABLE "public"."email_connections" ADD CONSTRAINT "email_connections_status_check" CHECK ((status = ANY (ARRAY['connected'::text, 'reconnect_required'::text, 'disconnected'::text])));
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_body_text_check" CHECK ((length(body_text) <= 50000));
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_disposition_check" CHECK ((disposition = ANY (ARRAY['needs_review'::text, 'confirmed'::text, 'dismissed'::text])));
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_owner_id_message_key_key" UNIQUE (owner_id, message_key);
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_source_check" CHECK ((source = ANY (ARRAY['connected_mailbox'::text, 'manual_import'::text])));
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_claim_check" CHECK (((length(TRIM(BOTH FROM claim)) >= 1) AND (length(TRIM(BOTH FROM claim)) <= 400)));
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_context_check" CHECK ((length(context) <= 1200));
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_provenance_check" CHECK ((provenance = ANY (ARRAY['cv_import'::text, 'stated_in_chat'::text, 'manual'::text, 'agent_inferred'::text])));
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_skills_check" CHECK ((cardinality(skills) <= 40));
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_source_ref_check" CHECK ((length(source_ref) <= 200));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_kind_check" CHECK ((kind = ANY (ARRAY['job'::text, 'project'::text])));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_end_month_check" CHECK (((period_end_month IS NULL) OR ((period_end_month >= 1) AND (period_end_month <= 12))));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_end_month_needs_year_check" CHECK (((period_end_month IS NULL) OR (period_end_year IS NOT NULL)));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_end_year_check" CHECK (((period_end_year IS NULL) OR ((period_end_year >= 1900) AND (period_end_year <= 2100))));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_start_month_check" CHECK (((period_start_month IS NULL) OR ((period_start_month >= 1) AND (period_start_month <= 12))));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_start_month_needs_year_check" CHECK (((period_start_month IS NULL) OR (period_start_year IS NOT NULL)));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_period_start_year_check" CHECK (((period_start_year IS NULL) OR ((period_start_year >= 1900) AND (period_start_year <= 2100))));
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_stack_cap_check" CHECK ((cardinality(stack) <= 80));
ALTER TABLE "public"."extension_credentials" ADD CONSTRAINT "extension_credentials_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."extension_credentials" ADD CONSTRAINT "extension_credentials_token_hash_key" UNIQUE (token_hash);
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_attempt_check" CHECK ((attempt >= 1));
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_pkey" PRIMARY KEY (event_key);
ALTER TABLE "public"."job_requirements" ADD CONSTRAINT "job_requirements_pkey" PRIMARY KEY (job_id, job_version, prompt_version);
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_board_slug_check" CHECK ((board_slug ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$'::text));
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_health_check" CHECK ((health = ANY (ARRAY['not_connected'::text, 'healthy'::text, 'partial'::text, 'stale'::text])));
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_provider_board_slug_key" UNIQUE (provider, board_slug);
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_provider_check" CHECK ((provider = ANY (ARRAY['greenhouse'::text, 'ashby'::text, 'lever'::text, 'smartrecruiters'::text, 'breezy'::text, 'remoteok'::text, 'external'::text, 'manual'::text])));
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_capture_status_check" CHECK ((capture_status = ANY (ARRAY['started'::text, 'in_progress'::text, 'submit_attempted'::text, 'submitted'::text, 'confirmed'::text, 'failed'::text])));
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_source_type_check" CHECK ((source_type = ANY (ARRAY['portal'::text, 'extension'::text])));
ALTER TABLE "public"."jobs" ADD CONSTRAINT "jobs_employment_type_check" CHECK ((employment_type = ANY (ARRAY['contract'::text, 'permanent'::text, 'temporary'::text, 'part_time'::text, 'internship'::text, 'unknown'::text])));
ALTER TABLE "public"."jobs" ADD CONSTRAINT "jobs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."jobs" ADD CONSTRAINT "jobs_source_id_external_id_key" UNIQUE (source_id, external_id);
ALTER TABLE "public"."jobs" ADD CONSTRAINT "jobs_state_check" CHECK ((state = ANY (ARRAY['active'::text, 'closed'::text, 'stale'::text])));
ALTER TABLE "public"."outside_jobs" ADD CONSTRAINT "outside_jobs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."portal_job_captures" ADD CONSTRAINT "portal_job_captures_pkey" PRIMARY KEY (owner_id, job_id);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_candidate_contacts_object_check" CHECK (((candidate_contacts IS NULL) OR (jsonb_typeof(candidate_contacts) = 'object'::text)));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_contacts_object_check" CHECK ((jsonb_typeof(contacts) = 'object'::text));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_photo_object_key_check" CHECK (((photo_object_key IS NULL) OR (photo_object_key = ('photos/'::text || (id)::text))));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_resume_extract_status_check" CHECK (((resume_extract_status IS NULL) OR (resume_extract_status = ANY (ARRAY['pending'::text, 'ok'::text, 'failed'::text]))));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_resume_object_key_check" CHECK (((resume_object_key IS NULL) OR (resume_object_key = ('resumes/'::text || (id)::text))));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_resume_structured_object_check" CHECK (((resume_structured IS NULL) OR (jsonb_typeof(resume_structured) = 'object'::text)));
ALTER TABLE "public"."provider_usage" ADD CONSTRAINT "provider_usage_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."resume_extractions" ADD CONSTRAINT "resume_extractions_document_id_key" UNIQUE (document_id);
ALTER TABLE "public"."resume_extractions" ADD CONSTRAINT "resume_extractions_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_rtr_status_check" CHECK ((rtr_status = ANY (ARRAY['received'::text, 'signed'::text, 'expired'::text, 'rejected'::text])));
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_rtr_type_check" CHECK ((rtr_type = ANY (ARRAY['vendor_rtr'::text, 'client_rtr'::text, 'direct_rtr'::text])));
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_answer_check" CHECK (((char_length(answer) >= 1) AND (char_length(answer) <= 2000)));
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_provenance_check" CHECK ((provenance = ANY (ARRAY['candidate'::text, 'agent_inferred'::text])));
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_question_check" CHECK (((length(TRIM(BOTH FROM question)) >= 1) AND (length(TRIM(BOTH FROM question)) <= 3000)));
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_topic_check" CHECK (((length(TRIM(BOTH FROM topic)) >= 1) AND (length(TRIM(BOTH FROM topic)) <= 500)));
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "uq_screening_answer_bank_user_topic" UNIQUE (user_id, topic);
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_desired_salary_amount_check" CHECK (((desired_salary_amount IS NULL) OR ((desired_salary_amount)::numeric > (0)::numeric)));
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_desired_salary_currency_check" CHECK (((desired_salary_currency IS NULL) OR (desired_salary_currency ~ '^[A-Z]{3}$'::text)));
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_desired_salary_period_check" CHECK (((desired_salary_period IS NULL) OR (desired_salary_period = ANY (ARRAY['year'::text, 'month'::text, 'day'::text, 'hour'::text]))));
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_notice_period_days_check" CHECK (((notice_period_days IS NULL) OR (notice_period_days >= 0)));
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."source_sync_runs" ADD CONSTRAINT "source_sync_runs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."source_sync_runs" ADD CONSTRAINT "source_sync_runs_task_id_key" UNIQUE (task_id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_task_id_key" UNIQUE (task_id);
ALTER TABLE "public"."user_ai_provider_configs" ADD CONSTRAINT "user_ai_provider_configs_config_version_check" CHECK ((config_version >= 1));
ALTER TABLE "public"."user_ai_provider_configs" ADD CONSTRAINT "user_ai_provider_configs_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_encryption_version_check" CHECK ((encryption_version >= 1));
ALTER TABLE "public"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_excluded_companies_check" CHECK ((cardinality(excluded_companies) <= 200));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_excluded_skills_check" CHECK ((cardinality(excluded_skills) <= 200));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_excluded_sources_check" CHECK ((cardinality(excluded_sources) <= 200));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_job_languages_cap" CHECK ((cardinality(job_languages) <= 200));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_location_preferences_check" CHECK ((jsonb_typeof(location_preferences) = 'object'::text));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_seniorities_check" CHECK ((seniorities <@ ARRAY['intern'::text, 'junior'::text, 'middle'::text, 'senior'::text, 'lead'::text, 'staff'::text, 'principal'::text, 'c_level'::text]));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_skills_cap_chk" CHECK ((cardinality(skills) <= 200));
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_specializations_card_chk" CHECK ((cardinality(specializations) <= 10));
ALTER TABLE "public"."vendors" ADD CONSTRAINT "vendors_name_check" CHECK ((length(TRIM(BOTH FROM name)) > 0));
ALTER TABLE "public"."vendors" ADD CONSTRAINT "vendors_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."workspace_settings" ADD CONSTRAINT "workspace_settings_ai_daily_limit_check" CHECK (((ai_daily_limit >= 1) AND (ai_daily_limit <= 10000)));
ALTER TABLE "public"."workspace_settings" ADD CONSTRAINT "workspace_settings_id_check" CHECK (id);
ALTER TABLE "public"."workspace_settings" ADD CONSTRAINT "workspace_settings_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."workspace_settings" ADD CONSTRAINT "workspace_settings_source_sync_minutes_check" CHECK ((source_sync_minutes = ANY (ARRAY[15, 30, 60])));
ALTER TABLE "private"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE CASCADE;
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_intent_id_fkey" FOREIGN KEY (intent_id) REFERENCES public.application_intents(id) ON DELETE CASCADE;
ALTER TABLE "public"."application_answer_snapshots" ADD CONSTRAINT "application_answer_snapshots_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE CASCADE;
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id);
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id);
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."application_intents" ADD CONSTRAINT "application_intents_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE RESTRICT;
ALTER TABLE "public"."audit_events" ADD CONSTRAINT "audit_events_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."background_tasks" ADD CONSTRAINT "background_tasks_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."browser_capture_events" ADD CONSTRAINT "browser_capture_events_intent_id_fkey" FOREIGN KEY (intent_id) REFERENCES public.application_intents(id);
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE SET NULL;
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."candidate_documents" ADD CONSTRAINT "candidate_documents_task_id_fkey" FOREIGN KEY (task_id) REFERENCES public.background_tasks(id);
ALTER TABLE "public"."candidate_matches" ADD CONSTRAINT "candidate_matches_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id);
ALTER TABLE "public"."candidate_matches" ADD CONSTRAINT "candidate_matches_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id);
ALTER TABLE "public"."candidate_shares" ADD CONSTRAINT "candidate_shares_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE CASCADE;
ALTER TABLE "public"."candidate_shares" ADD CONSTRAINT "candidate_shares_pushed_by_fkey" FOREIGN KEY (pushed_by) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."candidate_shares" ADD CONSTRAINT "candidate_shares_recipient_id_fkey" FOREIGN KEY (recipient_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."candidates" ADD CONSTRAINT "candidates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.profiles(id);
ALTER TABLE "public"."candidates" ADD CONSTRAINT "candidates_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE "public"."demographic_preferences" ADD CONSTRAINT "demographic_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_receipt_id_fkey" FOREIGN KEY (receipt_id) REFERENCES public.email_receipts(id) ON DELETE CASCADE;
ALTER TABLE "public"."email_confirmation_events" ADD CONSTRAINT "email_confirmation_events_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE RESTRICT;
ALTER TABLE "public"."email_connections" ADD CONSTRAINT "email_connections_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE SET NULL;
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_connection_id_fkey" FOREIGN KEY (connection_id) REFERENCES public.email_connections(id) ON DELETE SET NULL;
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."email_receipts" ADD CONSTRAINT "email_receipts_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE SET NULL;
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_employment_id_fkey" FOREIGN KEY (employment_id) REFERENCES public.experience_employments(id) ON DELETE CASCADE;
ALTER TABLE "public"."experience_atoms" ADD CONSTRAINT "experience_atoms_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."experience_employments" ADD CONSTRAINT "experience_employments_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."extension_credentials" ADD CONSTRAINT "extension_credentials_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES public.profiles(id);
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id);
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_intent_id_fkey" FOREIGN KEY (intent_id) REFERENCES public.application_intents(id) ON DELETE SET NULL;
ALTER TABLE "public"."extension_submission_events" ADD CONSTRAINT "extension_submission_events_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id);
ALTER TABLE "public"."job_requirements" ADD CONSTRAINT "job_requirements_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id);
ALTER TABLE "public"."job_requirements" ADD CONSTRAINT "job_requirements_task_id_fkey" FOREIGN KEY (task_id) REFERENCES public.background_tasks(id);
ALTER TABLE "public"."job_sources" ADD CONSTRAINT "job_sources_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE CASCADE;
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id);
ALTER TABLE "public"."job_submissions" ADD CONSTRAINT "job_submissions_vendor_id_fkey" FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE SET NULL;
ALTER TABLE "public"."jobs" ADD CONSTRAINT "jobs_source_id_fkey" FOREIGN KEY (source_id) REFERENCES public.job_sources(id);
ALTER TABLE "public"."outside_jobs" ADD CONSTRAINT "outside_jobs_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE SET NULL;
ALTER TABLE "public"."outside_jobs" ADD CONSTRAINT "outside_jobs_capture_owner_id_fkey" FOREIGN KEY (capture_owner_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."outside_jobs" ADD CONSTRAINT "outside_jobs_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE SET NULL;
ALTER TABLE "public"."portal_job_captures" ADD CONSTRAINT "portal_job_captures_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE;
ALTER TABLE "public"."portal_job_captures" ADD CONSTRAINT "portal_job_captures_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."provider_usage" ADD CONSTRAINT "provider_usage_task_id_fkey" FOREIGN KEY (task_id) REFERENCES public.background_tasks(id);
ALTER TABLE "public"."resume_extractions" ADD CONSTRAINT "resume_extractions_document_id_fkey" FOREIGN KEY (document_id) REFERENCES public.candidate_documents(id) ON DELETE CASCADE;
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id) ON DELETE CASCADE;
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id) ON DELETE CASCADE;
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_uploaded_by_fkey" FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE "public"."rtr_documents" ADD CONSTRAINT "rtr_documents_vendor_id_fkey" FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE SET NULL;
ALTER TABLE "public"."screening_answer_bank" ADD CONSTRAINT "screening_answer_bank_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."screening_answers" ADD CONSTRAINT "screening_answers_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."source_sync_runs" ADD CONSTRAINT "source_sync_runs_source_id_fkey" FOREIGN KEY (source_id) REFERENCES public.job_sources(id);
ALTER TABLE "public"."source_sync_runs" ADD CONSTRAINT "source_sync_runs_task_id_fkey" FOREIGN KEY (task_id) REFERENCES public.background_tasks(id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_candidate_id_fkey" FOREIGN KEY (candidate_id) REFERENCES public.candidates(id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_job_id_fkey" FOREIGN KEY (job_id) REFERENCES public.jobs(id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_submission_id_fkey" FOREIGN KEY (submission_id) REFERENCES public.job_submissions(id);
ALTER TABLE "public"."submission_packets" ADD CONSTRAINT "submission_packets_task_id_fkey" FOREIGN KEY (task_id) REFERENCES public.background_tasks(id);
ALTER TABLE "public"."user_ai_provider_configs" ADD CONSTRAINT "user_ai_provider_configs_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."user_ai_provider_secrets" ADD CONSTRAINT "user_ai_provider_secrets_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."user_profiles" ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX answer_snapshots_candidate_submission ON public.application_answer_snapshots USING btree (candidate_id, submission_id, created_at DESC);
CREATE INDEX idx_application_intents_owner_job ON public.application_intents USING btree (owner_id, job_id, created_at DESC);
CREATE INDEX task_ready ON public.background_tasks USING btree (status, available_at);
CREATE INDEX document_owner_created ON public.candidate_documents USING btree (owner_id, created_at DESC);
CREATE INDEX idx_candidate_documents_candidate_created ON public.candidate_documents USING btree (candidate_id, created_at DESC) WHERE (status <> 'deleted'::text);
CREATE INDEX idx_candidate_matches_candidate_job ON public.candidate_matches USING btree (candidate_id, job_id);
CREATE INDEX idx_candidate_shares_active ON public.candidate_shares USING btree (recipient_id, candidate_id) WHERE (revoked_at IS NULL);
CREATE INDEX idx_candidate_shares_recipient ON public.candidate_shares USING btree (recipient_id, created_at DESC);
CREATE INDEX idx_candidates_created_at_id ON public.candidates USING btree (created_at DESC, id);
CREATE INDEX idx_candidates_email_lower ON public.candidates USING btree (lower(TRIM(BOTH FROM email))) WHERE (email IS NOT NULL);
CREATE INDEX idx_candidates_full_name ON public.candidates USING btree (full_name);
CREATE INDEX idx_candidates_is_active_bench ON public.candidates USING btree (is_active_bench);
CREATE INDEX idx_candidates_user_id ON public.candidates USING btree (user_id);
CREATE INDEX idx_email_connections_created ON public.email_connections USING btree (created_at DESC);
CREATE INDEX email_receipts_owner_created ON public.email_receipts USING btree (owner_id, created_at DESC);
CREATE INDEX idx_email_receipts_candidate_id ON public.email_receipts USING btree (candidate_id) WHERE (candidate_id IS NOT NULL);
CREATE INDEX idx_email_receipts_disposition_created ON public.email_receipts USING btree (disposition, created_at DESC, id);
CREATE INDEX idx_email_receipts_submission_id ON public.email_receipts USING btree (submission_id) WHERE (submission_id IS NOT NULL);
CREATE UNIQUE INDEX experience_atoms_user_claim_key ON public.experience_atoms USING btree (user_id, claim_key);
CREATE INDEX experience_atoms_user_employment_idx ON public.experience_atoms USING btree (user_id, employment_id);
CREATE INDEX experience_employments_user_idx ON public.experience_employments USING btree (user_id, is_current DESC, period_start_year DESC NULLS LAST, period_start_month DESC NULLS LAST);
CREATE INDEX idx_ext_events_candidate ON public.extension_submission_events USING btree (candidate_id, created_at DESC);
CREATE INDEX idx_ext_events_key ON public.extension_submission_events USING btree (event_key);
CREATE INDEX idx_job_sources_provider ON public.job_sources USING btree (provider);
CREATE INDEX idx_job_submissions_candidate_date ON public.job_submissions USING btree (candidate_id, submission_date DESC);
CREATE INDEX idx_job_submissions_candidate_feed ON public.job_submissions USING btree (candidate_id, submission_date DESC, created_at DESC);
CREATE INDEX idx_job_submissions_candidate_id ON public.job_submissions USING btree (candidate_id);
CREATE INDEX idx_job_submissions_company_name ON public.job_submissions USING btree (company_name);
CREATE INDEX idx_job_submissions_created_at ON public.job_submissions USING btree (created_at DESC);
CREATE INDEX idx_job_submissions_job_id ON public.job_submissions USING btree (job_id) WHERE (job_id IS NOT NULL);
CREATE INDEX idx_job_submissions_portal_source ON public.job_submissions USING btree (portal_source) WHERE (portal_source IS NOT NULL);
CREATE INDEX idx_job_submissions_recent ON public.job_submissions USING btree (id DESC);
CREATE INDEX idx_job_submissions_source_type ON public.job_submissions USING btree (source_type);
CREATE INDEX idx_job_submissions_status ON public.job_submissions USING btree (status);
CREATE INDEX idx_job_submissions_submission_date ON public.job_submissions USING btree (submission_date DESC);
CREATE INDEX idx_jobs_active_feed ON public.jobs USING btree (posted_at DESC NULLS LAST, id) WHERE (state <> 'closed'::text);
CREATE INDEX idx_jobs_active_posted_at ON public.jobs USING btree (posted_at DESC NULLS LAST, id) WHERE (state <> 'closed'::text);
CREATE INDEX idx_jobs_company_lower ON public.jobs USING btree (lower(TRIM(BOTH FROM company)));
CREATE INDEX idx_jobs_employment_type ON public.jobs USING btree (employment_type) WHERE (employment_type IS NOT NULL);
CREATE INDEX idx_jobs_is_external ON public.jobs USING btree (is_external);
CREATE INDEX idx_jobs_portal_source ON public.jobs USING btree (lower(TRIM(BOTH FROM portal_source))) WHERE (portal_source IS NOT NULL);
CREATE INDEX idx_jobs_source_id ON public.jobs USING btree (source_id) WHERE (source_id IS NOT NULL);
CREATE INDEX idx_jobs_state_created ON public.jobs USING btree (state, created_at DESC);
CREATE INDEX idx_jobs_title_lower ON public.jobs USING btree (lower(TRIM(BOTH FROM title)));
CREATE UNIQUE INDEX jobs_external_url_idx ON public.jobs USING btree (lower(TRIM(BOTH FROM application_url))) WHERE (is_external = true);
CREATE INDEX outside_jobs_candidate ON public.outside_jobs USING btree (candidate_id, created_at DESC);
CREATE UNIQUE INDEX outside_jobs_capture_owner_url ON public.outside_jobs USING btree (capture_owner_id, job_url);
CREATE INDEX idx_rtr_candidate_date ON public.rtr_documents USING btree (candidate_id, created_at DESC);
CREATE INDEX idx_rtr_documents_candidate ON public.rtr_documents USING btree (candidate_id);
CREATE INDEX idx_rtr_documents_candidate_id ON public.rtr_documents USING btree (candidate_id);
CREATE INDEX idx_rtr_documents_rtr_date ON public.rtr_documents USING btree (rtr_date DESC);
CREATE INDEX idx_rtr_documents_rtr_status ON public.rtr_documents USING btree (rtr_status);
CREATE INDEX idx_rtr_documents_status ON public.rtr_documents USING btree (rtr_status);
CREATE INDEX idx_rtr_documents_submission ON public.rtr_documents USING btree (submission_id);
CREATE INDEX idx_rtr_documents_submission_id ON public.rtr_documents USING btree (submission_id);
CREATE INDEX idx_rtr_documents_vendor ON public.rtr_documents USING btree (vendor_id);
CREATE INDEX idx_rtr_submission_id ON public.rtr_documents USING btree (submission_id) WHERE (submission_id IS NOT NULL);
CREATE INDEX idx_screening_answer_bank_user_provenance ON public.screening_answer_bank USING btree (user_id, provenance);
CREATE INDEX idx_screening_answer_bank_user_updated ON public.screening_answer_bank USING btree (user_id, updated_at DESC);
ALTER TABLE "private"."user_ai_provider_secrets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."application_answer_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."application_intents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."background_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."browser_capture_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."candidate_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."candidate_matches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."candidate_shares" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."candidates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."demographic_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."email_confirmation_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."email_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."email_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."experience_atoms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."experience_employments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."extension_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."extension_submission_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."job_requirements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."job_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."job_submissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."job_submissions" REPLICA IDENTITY FULL;
ALTER TABLE "public"."jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."outside_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."outside_jobs" REPLICA IDENTITY FULL;
ALTER TABLE "public"."portal_job_captures" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."provider_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."resume_extractions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rtr_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."screening_answer_bank" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."screening_answers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."source_sync_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."submission_packets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_ai_provider_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_ai_provider_secrets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."vendors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workspace_settings" ENABLE ROW LEVEL SECURITY;

-- Storage bucket definitions
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('candidate-resumes', 'candidate-resumes', false, 10485760, ARRAY['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('photos', 'photos', false, 8388608, ARRAY['image/jpeg', 'image/png', 'image/webp']) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('recruiting-documents', 'recruiting-documents', false, 10485760, ARRAY['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('resumes', 'resumes', false, 10485760, ARRAY['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain']) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Policies and triggers
CREATE POLICY "user_ai_provider_secrets_service_role" ON "private"."user_ai_provider_secrets" AS PERMISSIVE FOR ALL TO "service_role" USING (true) WITH CHECK (true);
CREATE POLICY "answer_snapshot_reads" ON "public"."application_answer_snapshots" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM public.application_intents i
  WHERE ((i.id = application_answer_snapshots.intent_id) AND (i.owner_id = auth.uid())))));
CREATE POLICY "intent_reads" ON "public"."application_intents" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((owner_id = auth.uid()));
CREATE POLICY "admin_audit" ON "public"."audit_events" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((actor_id = auth.uid()));
CREATE POLICY "own_tasks" ON "public"."background_tasks" AS PERMISSIVE FOR SELECT TO "authenticated" USING (public.task_profile_can_read(id));
CREATE POLICY "event_reads" ON "public"."browser_capture_events" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM public.application_intents i
  WHERE ((i.id = browser_capture_events.intent_id) AND (i.owner_id = auth.uid())))));
CREATE POLICY "private_documents" ON "public"."candidate_documents" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((status <> 'deleted'::text) AND ((owner_id = auth.uid()) OR app_private.can_read_candidate_application(candidate_id))));
CREATE POLICY "match_reads" ON "public"."candidate_matches" AS PERMISSIVE FOR SELECT TO "authenticated" USING (app_private.can_read_candidate_application(candidate_id));
CREATE POLICY "candidate_shares_delete" ON "public"."candidate_shares" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((pushed_by = auth.uid()));
CREATE POLICY "candidate_shares_insert" ON "public"."candidate_shares" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (((pushed_by = auth.uid()) AND public.candidate_actor_can_share(auth.uid(), candidate_id)));
CREATE POLICY "candidate_shares_pusher_select" ON "public"."candidate_shares" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((pushed_by = auth.uid()));
CREATE POLICY "candidate_shares_recipient_select" ON "public"."candidate_shares" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((recipient_id = auth.uid()) AND (revoked_at IS NULL)));
CREATE POLICY "candidate_shares_update" ON "public"."candidate_shares" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((pushed_by = auth.uid()));
CREATE POLICY "candidate_owner_insert" ON "public"."candidates" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "candidate_owner_reads" ON "public"."candidates" AS PERMISSIVE FOR SELECT TO "authenticated" USING (app_private.can_read_candidate_application(id));
CREATE POLICY "candidate_owner_update" ON "public"."candidates" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "demographic_preferences_delete" ON "public"."demographic_preferences" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "demographic_preferences_insert" ON "public"."demographic_preferences" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "demographic_preferences_select" ON "public"."demographic_preferences" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "demographic_preferences_update" ON "public"."demographic_preferences" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "own_confirmation_events" ON "public"."email_confirmation_events" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((actor_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.status = 'active'::public.account_status) AND (profiles.role = 'candidate'::public.app_role))))));
CREATE POLICY "own_email_connections" ON "public"."email_connections" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((owner_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.status = 'active'::public.account_status) AND (profiles.role = 'candidate'::public.app_role))))));
CREATE POLICY "own_email_receipts" ON "public"."email_receipts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((owner_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.status = 'active'::public.account_status) AND (profiles.role = 'candidate'::public.app_role))))));
CREATE POLICY "experience_atoms_delete" ON "public"."experience_atoms" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_atoms_insert" ON "public"."experience_atoms" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_atoms_select" ON "public"."experience_atoms" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_atoms_update" ON "public"."experience_atoms" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_employments_delete" ON "public"."experience_employments" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_employments_insert" ON "public"."experience_employments" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_employments_select" ON "public"."experience_employments" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "experience_employments_update" ON "public"."experience_employments" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "credential_reads" ON "public"."extension_credentials" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((owner_id = auth.uid()));
CREATE POLICY "requirement_reads" ON "public"."job_requirements" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((public.get_current_role() = 'candidate'::public.app_role) AND (data IS NOT NULL)));
CREATE POLICY "source_reads" ON "public"."job_sources" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "candidate_submission_reads" ON "public"."job_submissions" AS PERMISSIVE FOR SELECT TO "authenticated" USING (app_private.can_read_candidate_application(candidate_id));
CREATE POLICY "job_reads" ON "public"."jobs" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "candidate_outside_jobs" ON "public"."outside_jobs" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((app_private.can_read_candidate_application(candidate_id) AND ((capture_owner_id = ( SELECT auth.uid() AS uid)) OR ((capture_owner_id IS NULL) AND (EXISTS ( SELECT 1
   FROM public.candidates candidate
  WHERE ((candidate.id = outside_jobs.candidate_id) AND (candidate.user_id = ( SELECT auth.uid() AS uid)))))))));
CREATE POLICY "candidate_own_profile_insert" ON "public"."profiles" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (((id = ( SELECT auth.uid() AS uid)) AND (role = 'candidate'::public.app_role) AND (status = 'active'::public.account_status) AND (NULLIF(( SELECT (auth.jwt() ->> 'email'::text)), ''::text) IS NOT NULL) AND (lower(email) = lower(( SELECT (auth.jwt() ->> 'email'::text))))));
CREATE POLICY "scoped_profiles" ON "public"."profiles" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((id = auth.uid()));
CREATE POLICY "admin_usage" ON "public"."provider_usage" AS PERMISSIVE FOR SELECT TO "authenticated" USING (false);
CREATE POLICY "private_extractions" ON "public"."resume_extractions" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM public.candidate_documents document
  WHERE ((document.id = resume_extractions.document_id) AND ((document.owner_id = auth.uid()) OR app_private.can_read_candidate_application(document.candidate_id))))));
CREATE POLICY "rtr_candidate_read" ON "public"."rtr_documents" AS PERMISSIVE FOR SELECT TO "authenticated" USING (app_private.can_read_candidate_application(candidate_id));
CREATE POLICY "rtr_documents_candidate_access" ON "public"."rtr_documents" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM public.candidates
  WHERE ((candidates.id = rtr_documents.candidate_id) AND (candidates.user_id = auth.uid())))));
CREATE POLICY "screening_answer_bank_delete" ON "public"."screening_answer_bank" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answer_bank_insert" ON "public"."screening_answer_bank" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answer_bank_select" ON "public"."screening_answer_bank" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answer_bank_update" ON "public"."screening_answer_bank" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answers_delete" ON "public"."screening_answers" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answers_insert" ON "public"."screening_answers" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answers_select" ON "public"."screening_answers" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "screening_answers_update" ON "public"."screening_answers" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "sync_reads" ON "public"."source_sync_runs" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "packet_reads" ON "public"."submission_packets" AS PERMISSIVE FOR SELECT TO "authenticated" USING (app_private.can_read_candidate_application(candidate_id));
CREATE POLICY "user_ai_provider_configs_delete" ON "public"."user_ai_provider_configs" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((user_id = auth.uid()));
CREATE POLICY "user_ai_provider_configs_insert" ON "public"."user_ai_provider_configs" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "user_ai_provider_configs_select" ON "public"."user_ai_provider_configs" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((user_id = auth.uid()));
CREATE POLICY "user_ai_provider_configs_update" ON "public"."user_ai_provider_configs" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "user_profiles_delete" ON "public"."user_profiles" AS PERMISSIVE FOR DELETE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "user_profiles_insert" ON "public"."user_profiles" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "user_profiles_select" ON "public"."user_profiles" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "user_profiles_update" ON "public"."user_profiles" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
DROP POLICY IF EXISTS "private_resume_reads" ON "storage"."objects";
CREATE POLICY "private_resume_reads" ON "storage"."objects" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((bucket_id = 'candidate-resumes'::text) AND public.candidate_resume_object_can_access(name)));
DROP POLICY IF EXISTS "user_photo_files_delete" ON "storage"."objects";
CREATE POLICY "user_photo_files_delete" ON "storage"."objects" AS PERMISSIVE FOR DELETE TO "authenticated" USING (((bucket_id = 'photos'::text) AND (name = ('photos/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_photo_files_insert" ON "storage"."objects";
CREATE POLICY "user_photo_files_insert" ON "storage"."objects" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (((bucket_id = 'photos'::text) AND (name = ('photos/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_photo_files_select" ON "storage"."objects";
CREATE POLICY "user_photo_files_select" ON "storage"."objects" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((bucket_id = 'photos'::text) AND (name = ('photos/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_photo_files_update" ON "storage"."objects";
CREATE POLICY "user_photo_files_update" ON "storage"."objects" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (((bucket_id = 'photos'::text) AND (name = ('photos/'::text || (( SELECT auth.uid() AS uid))::text)))) WITH CHECK (((bucket_id = 'photos'::text) AND (name = ('photos/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_resume_files_delete" ON "storage"."objects";
CREATE POLICY "user_resume_files_delete" ON "storage"."objects" AS PERMISSIVE FOR DELETE TO "authenticated" USING (((bucket_id = 'resumes'::text) AND (name = ('resumes/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_resume_files_insert" ON "storage"."objects";
CREATE POLICY "user_resume_files_insert" ON "storage"."objects" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (((bucket_id = 'resumes'::text) AND (name = ('resumes/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_resume_files_select" ON "storage"."objects";
CREATE POLICY "user_resume_files_select" ON "storage"."objects" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((bucket_id = 'resumes'::text) AND (name = ('resumes/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP POLICY IF EXISTS "user_resume_files_update" ON "storage"."objects";
CREATE POLICY "user_resume_files_update" ON "storage"."objects" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (((bucket_id = 'resumes'::text) AND (name = ('resumes/'::text || (( SELECT auth.uid() AS uid))::text)))) WITH CHECK (((bucket_id = 'resumes'::text) AND (name = ('resumes/'::text || (( SELECT auth.uid() AS uid))::text))));
DROP TRIGGER IF EXISTS "on_auth_user_created" ON "auth"."users";
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
CREATE TRIGGER trg_user_ai_provider_secrets_updated_at BEFORE UPDATE ON private.user_ai_provider_secrets FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_background_task_webhook AFTER INSERT OR UPDATE OF status ON public.background_tasks FOR EACH ROW WHEN ((new.status = 'queued'::text)) EXECUTE FUNCTION public.dispatch_background_task_webhook();
CREATE TRIGGER guard_candidate_fields BEFORE INSERT OR UPDATE ON public.candidates FOR EACH ROW EXECUTE FUNCTION public.guard_candidate_fields();
CREATE TRIGGER trg_candidates_updated_at BEFORE UPDATE ON public.candidates FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_demographic_preferences_updated_at BEFORE UPDATE ON public.demographic_preferences FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_experience_atoms_updated_at BEFORE UPDATE ON public.experience_atoms FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_experience_employments_updated_at BEFORE UPDATE ON public.experience_employments FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER guard_confirmation_fields BEFORE INSERT OR UPDATE ON public.job_submissions FOR EACH ROW EXECUTE FUNCTION public.guard_confirmation_fields();
CREATE TRIGGER promote_confirmed_draft BEFORE UPDATE ON public.job_submissions FOR EACH ROW EXECUTE FUNCTION public.promote_confirmed_draft();
CREATE TRIGGER trg_check_duplicate_submission BEFORE INSERT OR UPDATE ON public.job_submissions FOR EACH ROW EXECUTE FUNCTION public.check_duplicate_submission();
CREATE TRIGGER trg_job_submissions_updated_at BEFORE UPDATE ON public.job_submissions FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER advance_job_content_version BEFORE UPDATE ON public.jobs FOR EACH ROW EXECUTE FUNCTION public.advance_job_content_version();
CREATE TRIGGER guard_profile_privileges BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileges();
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_rtr_documents_updated_at BEFORE UPDATE ON public.rtr_documents FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_screening_answer_bank_updated_at BEFORE UPDATE ON public.screening_answer_bank FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_screening_answers_updated_at BEFORE UPDATE ON public.screening_answers FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_user_ai_provider_configs_updated_at BEFORE UPDATE ON public.user_ai_provider_configs FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER trg_user_profiles_normalize BEFORE INSERT OR UPDATE ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.normalize_user_profile_fields();
CREATE TRIGGER trg_user_profiles_updated_at BEFORE UPDATE ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Privileges
REVOKE ALL ON SCHEMA "app_private" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT USAGE ON SCHEMA "app_private" TO "service_role";
REVOKE ALL ON SCHEMA "private" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT CREATE ON SCHEMA "private" TO "service_role";
GRANT USAGE ON SCHEMA "private" TO "service_role";
REVOKE ALL ON SCHEMA "public" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT USAGE ON SCHEMA "public" TO PUBLIC;
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "service_role";
REVOKE ALL ON TABLE "app_private"."worker_settings" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "app_private"."worker_settings" TO "service_role";
REVOKE ALL ON TABLE "private"."user_ai_provider_secrets" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "private"."user_ai_provider_secrets" TO "service_role";
REVOKE ALL ON TABLE "public"."application_answer_snapshots" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_answer_snapshots" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_answer_snapshots" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_answer_snapshots" TO "service_role";
REVOKE ALL ON TABLE "public"."application_intents" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_intents" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_intents" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."application_intents" TO "service_role";
REVOKE ALL ON SEQUENCE "public"."application_receipt_order" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."application_receipt_order" TO "anon";
GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."application_receipt_order" TO "authenticated";
GRANT SELECT, UPDATE, USAGE ON SEQUENCE "public"."application_receipt_order" TO "service_role";
REVOKE ALL ON TABLE "public"."audit_events" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."audit_events" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."audit_events" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."audit_events" TO "service_role";
REVOKE ALL ON TABLE "public"."background_tasks" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."background_tasks" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."background_tasks" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."background_tasks" TO "service_role";
REVOKE ALL ON TABLE "public"."browser_capture_events" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."browser_capture_events" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."browser_capture_events" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."browser_capture_events" TO "service_role";
REVOKE ALL ON TABLE "public"."candidate_documents" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_documents" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_documents" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_documents" TO "service_role";
REVOKE ALL ON TABLE "public"."candidate_matches" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_matches" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_matches" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_matches" TO "service_role";
REVOKE ALL ON TABLE "public"."candidate_shares" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_shares" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_shares" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidate_shares" TO "service_role";
REVOKE ALL ON TABLE "public"."candidates" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidates" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidates" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."candidates" TO "service_role";
REVOKE ALL ON TABLE "public"."demographic_preferences" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."demographic_preferences" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."demographic_preferences" TO "service_role";
REVOKE ALL ON TABLE "public"."email_confirmation_events" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_confirmation_events" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_confirmation_events" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_confirmation_events" TO "service_role";
REVOKE ALL ON TABLE "public"."email_connections" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_connections" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_connections" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_connections" TO "service_role";
REVOKE ALL ON TABLE "public"."email_receipts" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_receipts" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_receipts" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."email_receipts" TO "service_role";
REVOKE ALL ON TABLE "public"."experience_atoms" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."experience_atoms" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."experience_atoms" TO "service_role";
REVOKE ALL ON TABLE "public"."experience_employments" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."experience_employments" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."experience_employments" TO "service_role";
REVOKE ALL ON TABLE "public"."extension_credentials" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_credentials" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_credentials" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_credentials" TO "service_role";
REVOKE ALL ON TABLE "public"."extension_submission_events" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_submission_events" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_submission_events" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."extension_submission_events" TO "service_role";
REVOKE ALL ON TABLE "public"."job_requirements" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_requirements" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_requirements" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_requirements" TO "service_role";
REVOKE ALL ON TABLE "public"."job_sources" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_sources" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_sources" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_sources" TO "service_role";
REVOKE ALL ON TABLE "public"."job_submissions" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_submissions" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_submissions" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."job_submissions" TO "service_role";
REVOKE ALL ON TABLE "public"."jobs" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."jobs" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."jobs" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."jobs" TO "service_role";
REVOKE ALL ON TABLE "public"."outside_jobs" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."outside_jobs" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."outside_jobs" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."outside_jobs" TO "service_role";
REVOKE ALL ON TABLE "public"."portal_job_captures" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."portal_job_captures" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."portal_job_captures" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."portal_job_captures" TO "service_role";
REVOKE ALL ON TABLE "public"."profiles" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."profiles" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."profiles" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."profiles" TO "service_role";
REVOKE ALL ON TABLE "public"."provider_usage" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."provider_usage" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."provider_usage" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."provider_usage" TO "service_role";
REVOKE ALL ON TABLE "public"."resume_extractions" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."resume_extractions" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."resume_extractions" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."resume_extractions" TO "service_role";
REVOKE ALL ON TABLE "public"."rtr_documents" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."rtr_documents" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."rtr_documents" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."rtr_documents" TO "service_role";
REVOKE ALL ON TABLE "public"."screening_answer_bank" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."screening_answer_bank" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."screening_answer_bank" TO "service_role";
REVOKE ALL ON TABLE "public"."screening_answers" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."screening_answers" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."screening_answers" TO "service_role";
REVOKE ALL ON TABLE "public"."source_sync_runs" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."source_sync_runs" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."source_sync_runs" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."source_sync_runs" TO "service_role";
REVOKE ALL ON TABLE "public"."submission_packets" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."submission_packets" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."submission_packets" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."submission_packets" TO "service_role";
REVOKE ALL ON TABLE "public"."user_ai_provider_configs" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_ai_provider_configs" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_ai_provider_configs" TO "service_role";
REVOKE ALL ON TABLE "public"."user_ai_provider_secrets" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_ai_provider_secrets" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_ai_provider_secrets" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_ai_provider_secrets" TO "service_role";
REVOKE ALL ON TABLE "public"."user_profiles" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_profiles" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."user_profiles" TO "service_role";
REVOKE ALL ON TABLE "public"."vendors" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."vendors" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."vendors" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."vendors" TO "service_role";
REVOKE ALL ON TABLE "public"."workspace_settings" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."workspace_settings" TO "anon";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."workspace_settings" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."workspace_settings" TO "service_role";
GRANT SELECT ("created_at") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("id") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("last_error") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("last_synced_at") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("mailbox_email") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("owner_id") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("provider") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("sender_domains") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("status") ON TABLE "public"."email_connections" TO "authenticated";
GRANT SELECT ("created_at") ON TABLE "public"."extension_credentials" TO "authenticated";
GRANT SELECT ("expires_at") ON TABLE "public"."extension_credentials" TO "authenticated";
GRANT SELECT ("id") ON TABLE "public"."extension_credentials" TO "authenticated";
GRANT SELECT ("owner_id") ON TABLE "public"."extension_credentials" TO "authenticated";
GRANT SELECT ("revoked_at") ON TABLE "public"."extension_credentials" TO "authenticated";
REVOKE ALL ON FUNCTION "app_private"."can_read_candidate_application"(p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "app_private"."can_read_candidate_application"(p_candidate uuid) TO "authenticated";
REVOKE ALL ON FUNCTION "public"."advance_job_content_version"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."advance_job_content_version"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."candidate_actor_can_access"(p_actor uuid, p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."candidate_actor_can_access"(p_actor uuid, p_candidate uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."candidate_actor_can_share"(p_actor uuid, p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."candidate_actor_can_share"(p_actor uuid, p_candidate uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."candidate_actor_can_share"(p_actor uuid, p_candidate uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."candidate_recipient_is_client"(p_recipient uuid, p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."candidate_recipient_is_client"(p_recipient uuid, p_candidate uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."candidate_recipient_is_client"(p_recipient uuid, p_candidate uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."candidate_recipient_is_client"(p_recipient uuid, p_candidate uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."candidate_recipient_is_client"(p_recipient uuid, p_candidate uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."candidate_resume_object_can_access"(p_object_path text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."candidate_resume_object_can_access"(p_object_path text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."candidate_resume_object_can_access"(p_object_path text) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."candidate_resume_object_can_access"(p_object_path text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."candidate_resume_object_can_access"(p_object_path text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."candidate_staff_can_access"(p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."candidate_staff_can_access"(p_candidate uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."candidate_staff_can_access"(p_candidate uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."candidate_staff_can_access"(p_candidate uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."candidate_staff_can_access"(p_candidate uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."check_duplicate_submission"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."check_duplicate_submission"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."check_duplicate_submission"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."check_duplicate_submission"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."check_duplicate_submission"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."check_task_lease"(p_task uuid, p_lease uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."check_task_lease"(p_task uuid, p_lease uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."claim_email_sync"(p_connection uuid, p_owner uuid, p_lease uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."claim_email_sync"(p_connection uuid, p_owner uuid, p_lease uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."claim_email_sync"(p_connection uuid, p_owner uuid, p_lease uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."claim_email_sync"(p_connection uuid, p_owner uuid, p_lease uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."claim_job_requirements"(p_task uuid, p_lease uuid, p_job uuid, p_version integer) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."claim_job_requirements"(p_task uuid, p_lease uuid, p_job uuid, p_version integer) TO "service_role";
REVOKE ALL ON FUNCTION "public"."claim_specific_task"(p_task uuid, p_lease uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."claim_specific_task"(p_task uuid, p_lease uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."claim_specific_task"(p_task uuid, p_lease uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."claim_specific_task"(p_task uuid, p_lease uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."claim_task"(p_lease uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."claim_task"(p_lease uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."claim_task"(p_lease uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."claim_task"(p_lease uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."confirm_email_receipt"(p_owner uuid, p_receipt uuid, p_candidate uuid, p_company text, p_title text, p_submission uuid, p_manual boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."confirm_email_receipt"(p_owner uuid, p_receipt uuid, p_candidate uuid, p_company text, p_title text, p_submission uuid, p_manual boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."confirm_resume"(p_actor uuid, p_document uuid, p_expected integer, p_fields jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."confirm_resume"(p_actor uuid, p_document uuid, p_expected integer, p_fields jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."create_application_intent"(p_actor uuid, p_candidate uuid, p_job uuid, p_submission uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."create_application_intent"(p_actor uuid, p_candidate uuid, p_job uuid, p_submission uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."cron_enqueue_stale_source_syncs"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cron_enqueue_stale_source_syncs"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."cron_recover_stuck_background_tasks"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cron_recover_stuck_background_tasks"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."dispatch_background_task_webhook"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."dispatch_background_task_webhook"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."eligible_email_connections"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."eligible_email_connections"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."email_candidate_access"(p_owner uuid, p_candidate uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."email_candidate_access"(p_owner uuid, p_candidate uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."enqueue_source_sync"(p_actor uuid, p_source uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."enqueue_source_sync"(p_actor uuid, p_source uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."enqueue_task"(p_actor uuid, p_kind text, p_payload jsonb, p_key text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."enqueue_task"(p_actor uuid, p_kind text, p_payload jsonb, p_key text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."finish_task"(p_task uuid, p_lease uuid, p_result jsonb, p_error text, p_transient boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."finish_task"(p_task uuid, p_lease uuid, p_result jsonb, p_error text, p_transient boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."get_current_role"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."get_current_role"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."get_current_role"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."get_current_role"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."get_current_role"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."guard_candidate_fields"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."guard_candidate_fields"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."guard_candidate_fields"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."guard_candidate_fields"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."guard_candidate_fields"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."guard_confirmation_fields"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."guard_confirmation_fields"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."guard_confirmation_fields"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."guard_confirmation_fields"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."guard_confirmation_fields"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."guard_experience_append_only"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."guard_experience_append_only"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."guard_experience_append_only"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."guard_experience_append_only"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."guard_experience_append_only"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."guard_profile_privileges"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."guard_profile_privileges"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."guard_profile_privileges"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."guard_profile_privileges"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."guard_profile_privileges"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."handle_new_user"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."handle_updated_at"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."handle_updated_at"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."handle_updated_at"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."handle_updated_at"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."handle_updated_at"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."heartbeat_task"(p_task uuid, p_lease uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."heartbeat_task"(p_task uuid, p_lease uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."import_public_vendors"(p_entries jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."import_public_vendors"(p_entries jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."ingest_mailbox_receipt"(p_owner uuid, p_connection uuid, p_lease uuid, p_key text, p_payload jsonb, p_confirm boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."ingest_mailbox_receipt"(p_owner uuid, p_connection uuid, p_lease uuid, p_key text, p_payload jsonb, p_confirm boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."link_application_receipt_outside_jobs"(p_actor uuid, p_candidate uuid, p_submission uuid, p_postings text[], p_observed timestamp with time zone) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."link_application_receipt_outside_jobs"(p_actor uuid, p_candidate uuid, p_submission uuid, p_postings text[], p_observed timestamp with time zone) TO "service_role";
REVOKE ALL ON FUNCTION "public"."normalize_user_profile_fields"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."normalize_user_profile_fields"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."normalize_user_profile_fields"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."normalize_user_profile_fields"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."normalize_user_profile_fields"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."promote_confirmed_draft"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."promote_confirmed_draft"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."promote_confirmed_draft"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."promote_confirmed_draft"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."promote_confirmed_draft"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."record_application_observation"(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone, p_postings text[]) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_application_observation"(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone, p_postings text[]) TO "service_role";
REVOKE ALL ON FUNCTION "public"."record_application_submission"(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_application_submission"(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."record_browser_event"(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_browser_event"(p_actor uuid, p_intent uuid, p_key uuid, p_status text, p_attempt integer, p_source text, p_evidence text, p_url text, p_observed timestamp with time zone) TO "service_role";
REVOKE ALL ON FUNCTION "public"."record_extension_submission"(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_extension_submission"(p_actor uuid, p_candidate uuid, p_event_key uuid, p_attempt integer, p_fields jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."record_task_failure"(p_task uuid, p_lease uuid, p_error text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_task_failure"(p_task uuid, p_lease uuid, p_error text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."register_resume"(p_actor uuid, p_document uuid, p_candidate uuid, p_expected integer, p_path text, p_filename text, p_hash text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."register_resume"(p_actor uuid, p_document uuid, p_candidate uuid, p_expected integer, p_path text, p_filename text, p_hash text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."reserve_ai_call"(p_task uuid, p_lease uuid, p_model text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."reserve_ai_call"(p_task uuid, p_lease uuid, p_model text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."retry_task"(p_actor uuid, p_task uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."retry_task"(p_actor uuid, p_task uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."revoke_candidate_share"(p_actor uuid, p_share uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."revoke_candidate_share"(p_actor uuid, p_share uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."revoke_candidate_share"(p_actor uuid, p_share uuid) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."revoke_candidate_share"(p_actor uuid, p_share uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."revoke_candidate_share"(p_actor uuid, p_share uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."rls_auto_enable"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."rls_auto_enable"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."rls_auto_enable"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."rls_auto_enable"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."safe_schedule_cron_job"(p_job_name text, p_schedule text, p_command text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."safe_schedule_cron_job"(p_job_name text, p_schedule text, p_command text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_application_answer_snapshot"(p_actor uuid, p_intent uuid, p_submission uuid, p_candidate uuid, p_attempt integer, p_event_key uuid, p_portal text, p_url text, p_profile_version integer, p_answers jsonb, p_observed_at timestamp with time zone) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_application_answer_snapshot"(p_actor uuid, p_intent uuid, p_submission uuid, p_candidate uuid, p_attempt integer, p_event_key uuid, p_portal text, p_url text, p_profile_version integer, p_answers jsonb, p_observed_at timestamp with time zone) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_application_receipt_resume"(p_actor uuid, p_candidate uuid, p_submission uuid, p_event_key uuid, p_resume jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_application_receipt_resume"(p_actor uuid, p_candidate uuid, p_submission uuid, p_event_key uuid, p_resume jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_candidate_profile"(p_actor uuid, p_id uuid, p_expected integer, p_fields jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_candidate_profile"(p_actor uuid, p_id uuid, p_expected integer, p_fields jsonb) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_candidate_share"(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_candidate_share"(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."save_candidate_share"(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."save_candidate_share"(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."save_candidate_share"(p_actor uuid, p_candidate uuid, p_recipient uuid, p_label text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_job_requirements"(p_task uuid, p_lease uuid, p_job uuid, p_version integer, p_data jsonb, p_model text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_job_requirements"(p_task uuid, p_lease uuid, p_job uuid, p_version integer, p_data jsonb, p_model text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_job_snapshot"(p_task uuid, p_lease uuid, p_source uuid, p_jobs jsonb, p_complete boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_job_snapshot"(p_task uuid, p_lease uuid, p_source uuid, p_jobs jsonb, p_complete boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_recruiting_artifact"(p_task uuid, p_lease uuid, p_candidate uuid, p_job uuid, p_cv integer, p_jv integer, p_data jsonb, p_model text, p_packet boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_recruiting_artifact"(p_task uuid, p_lease uuid, p_candidate uuid, p_job uuid, p_cv integer, p_jv integer, p_data jsonb, p_model text, p_packet boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_resume_extraction"(p_task uuid, p_lease uuid, p_document uuid, p_data jsonb, p_model text, p_prompt text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_resume_extraction"(p_task uuid, p_lease uuid, p_document uuid, p_data jsonb, p_model text, p_prompt text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_rtr_document"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."save_rtr_document_extended"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text, p_hourly_rate numeric, p_daily_rate numeric, p_weekly_rate numeric, p_monthly_rate numeric, p_annual_rate numeric, p_currency character) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document_extended"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text, p_hourly_rate numeric, p_daily_rate numeric, p_weekly_rate numeric, p_monthly_rate numeric, p_annual_rate numeric, p_currency character) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document_extended"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text, p_hourly_rate numeric, p_daily_rate numeric, p_weekly_rate numeric, p_monthly_rate numeric, p_annual_rate numeric, p_currency character) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."save_rtr_document_extended"(p_actor uuid, p_submission uuid, p_candidate uuid, p_filename text, p_mime_type text, p_base64 text, p_vendor_id uuid, p_vendor_name text, p_vendor_contact_name text, p_vendor_contact_email text, p_vendor_contact_phone text, p_rtr_type text, p_rtr_status text, p_rtr_date date, p_expiration_date date, p_notes text, p_hourly_rate numeric, p_daily_rate numeric, p_weekly_rate numeric, p_monthly_rate numeric, p_annual_rate numeric, p_currency character) TO "service_role";
REVOKE ALL ON FUNCTION "public"."set_candidate_staff_assignment"(p_actor uuid, p_candidate uuid, p_profile uuid, p_assignment_role text, p_assigned boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."set_candidate_staff_assignment"(p_actor uuid, p_candidate uuid, p_profile uuid, p_assignment_role text, p_assigned boolean) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."set_candidate_staff_assignment"(p_actor uuid, p_candidate uuid, p_profile uuid, p_assignment_role text, p_assigned boolean) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."set_candidate_staff_assignment"(p_actor uuid, p_candidate uuid, p_profile uuid, p_assignment_role text, p_assigned boolean) TO "service_role";
REVOKE ALL ON FUNCTION "public"."set_staff_account_status"(p_actor uuid, p_profile uuid, p_status public.account_status) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."set_staff_account_status"(p_actor uuid, p_profile uuid, p_status public.account_status) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."set_staff_account_status"(p_actor uuid, p_profile uuid, p_status public.account_status) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."set_staff_account_status"(p_actor uuid, p_profile uuid, p_status public.account_status) TO "service_role";
REVOKE ALL ON FUNCTION "public"."task_actor_can_access"(p_actor uuid, p_task uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."task_actor_can_access"(p_actor uuid, p_task uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."task_profile_can_read"(p_task uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."task_profile_can_read"(p_task uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."task_profile_can_read"(p_task uuid) TO "service_role";
REVOKE ALL ON FUNCTION "public"."trigger_task_webhook"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."trigger_task_webhook"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."trigger_task_webhook"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."trigger_task_webhook"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."trigger_task_webhook"() TO "service_role";
REVOKE ALL ON FUNCTION "public"."update_rtr_status"(p_actor uuid, p_rtr_id uuid, p_rtr_status text, p_notes text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."update_rtr_status"(p_actor uuid, p_rtr_id uuid, p_rtr_status text, p_notes text) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."update_rtr_status"(p_actor uuid, p_rtr_id uuid, p_rtr_status text, p_notes text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."update_rtr_status"(p_actor uuid, p_rtr_id uuid, p_rtr_status text, p_notes text) TO "service_role";
REVOKE ALL ON FUNCTION "public"."workspace_metrics"(p_actor uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."workspace_metrics"(p_actor uuid) TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM PUBLIC, "anon", "authenticated", "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "service_role";

-- Realtime and default configuration
DO $baseline$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
END $baseline$;
ALTER PUBLICATION supabase_realtime ADD TABLE public.job_submissions, public.outside_jobs;
-- Set environment-specific worker credentials and recreate the email-sync schedule after provisioning.
INSERT INTO app_private.worker_settings (id, webhook_url, webhook_secret, enabled)
VALUES (true, '', '', false) ON CONFLICT (id) DO NOTHING;
SELECT cron.schedule('recover-stuck-background-tasks', '*/5 * * * *', 'SELECT public.cron_recover_stuck_background_tasks();');
SELECT cron.schedule('sync-stale-job-sources', '*/30 * * * *', 'SELECT public.cron_enqueue_stale_source_syncs();');

COMMIT;
