-- Atomic RTR deletion RPC: clears linked submission metadata and deletes rtr_documents
-- inside a single PostgreSQL transaction, verifying candidate ownership and checking
-- that the submission still points to the agreement being deleted.

CREATE OR REPLACE FUNCTION public.delete_rtr_agreement(
  p_actor uuid,
  p_agreement_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor public.profiles;
  v_is_admin boolean := false;
  v_agreement_id text := btrim(COALESCE(p_agreement_id, ''));
  v_clean_id text;
  v_doc_uuid uuid := NULL;
  v_sub_uuid uuid := NULL;
  v_has_rtr_doc_col boolean := false;
  v_doc public.rtr_documents;
  v_doc_found boolean := false;
  v_target_candidate uuid;
  v_sub public.job_submissions;
  v_cand_sub public.job_submissions;
  v_sub_found boolean := false;
  v_sub_rtr_doc jsonb := NULL;
  v_tag_raw text;
  v_tag_json jsonb := NULL;
  v_doc_id text;
  v_tag_id text;
  v_points_to_agreement boolean := false;
  v_cleaned_notes text;
  v_deleted_doc boolean := false;
  v_cleared_sub boolean := false;
  v_cleared_sub_id uuid := NULL;
BEGIN
  IF p_actor IS NULL OR v_agreement_id = '' THEN
    RAISE EXCEPTION 'RTR document not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = p_actor AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate access denied.' USING ERRCODE = '42501';
  END IF;

  v_is_admin := v_actor.role::text IN (
    'admin',
    'staff',
    'superadmin',
    'super_admin',
    'recruiter',
    'technical_recruiter'
  );

  v_clean_id := regexp_replace(v_agreement_id, '^sub-', '');
  IF v_agreement_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_doc_uuid := v_agreement_id::uuid;
  END IF;
  IF v_clean_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_sub_uuid := v_clean_id::uuid;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'job_submissions'
      AND column_name = 'rtr_document'
  ) INTO v_has_rtr_doc_col;

  -- 1. Lock the dedicated agreement row if it exists.
  IF v_doc_uuid IS NOT NULL THEN
    SELECT * INTO v_doc
    FROM public.rtr_documents
    WHERE id = v_doc_uuid
    FOR UPDATE;
    IF FOUND THEN
      v_doc_found := true;
      v_target_candidate := v_doc.candidate_id;
    END IF;
  END IF;

  IF v_doc_found THEN
    IF NOT (
      v_is_admin
      OR public.candidate_actor_can_access(p_actor, v_doc.candidate_id)
      OR EXISTS (
        SELECT 1 FROM public.candidates c
        WHERE c.id = v_doc.candidate_id AND c.user_id IS NULL
      )
    ) THEN
      RAISE EXCEPTION 'Candidate access denied.' USING ERRCODE = '42501';
    END IF;

    IF v_doc.submission_id IS NOT NULL THEN
      SELECT * INTO v_sub
      FROM public.job_submissions
      WHERE id = v_doc.submission_id
        AND candidate_id = v_doc.candidate_id
      FOR UPDATE;
      IF FOUND THEN
        v_sub_found := true;
      END IF;
    END IF;
  ELSE
    -- 2. Metadata-only agreements stored on job_submissions (sub-<id>, submission id, notes tag, or rtr_document jsonb).
    IF v_sub_uuid IS NOT NULL THEN
      SELECT * INTO v_sub
      FROM public.job_submissions
      WHERE id = v_sub_uuid
      FOR UPDATE;
      IF FOUND THEN
        IF NOT (
          v_is_admin
          OR public.candidate_actor_can_access(p_actor, v_sub.candidate_id)
          OR EXISTS (
            SELECT 1 FROM public.candidates c
            WHERE c.id = v_sub.candidate_id AND c.user_id IS NULL
          )
        ) THEN
          RAISE EXCEPTION 'Candidate access denied.' USING ERRCODE = '42501';
        END IF;
        v_sub_found := true;
        v_target_candidate := v_sub.candidate_id;
      END IF;
    END IF;

    IF NOT v_sub_found AND v_agreement_id !~ '^sub-' THEN
      FOR v_cand_sub IN
        SELECT s.*
        FROM public.job_submissions s
        WHERE (
          v_is_admin
          OR public.candidate_actor_can_access(p_actor, s.candidate_id)
          OR EXISTS (
            SELECT 1 FROM public.candidates c
            WHERE c.id = s.candidate_id AND c.user_id IS NULL
          )
        )
        AND s.notes IS NOT NULL
        AND position(v_agreement_id IN s.notes) > 0
        ORDER BY s.created_at DESC NULLS LAST
        FOR UPDATE
      LOOP
        v_tag_raw := btrim(COALESCE(substring(v_cand_sub.notes FROM '<!--\s*RTR_METADATA:(.*?)-->'), ''));
        v_tag_json := NULL;
        IF v_tag_raw <> '' THEN
          BEGIN
            v_tag_json := v_tag_raw::jsonb;
          EXCEPTION WHEN OTHERS THEN
            v_tag_json := NULL;
          END;
        END IF;
        IF NULLIF(btrim(COALESCE(v_tag_json->>'id', '')), '') = v_agreement_id THEN
          v_sub := v_cand_sub;
          v_sub_found := true;
          v_target_candidate := v_sub.candidate_id;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF NOT v_sub_found AND v_has_rtr_doc_col AND v_agreement_id !~ '^sub-' THEN
      EXECUTE $q$
        SELECT s.*
        FROM public.job_submissions s
        WHERE (
          $1
          OR public.candidate_actor_can_access($2, s.candidate_id)
          OR EXISTS (
            SELECT 1 FROM public.candidates c
            WHERE c.id = s.candidate_id AND c.user_id IS NULL
          )
        )
        AND s.rtr_document IS NOT NULL
        AND s.rtr_document->>'id' = $3
        ORDER BY s.created_at DESC NULLS LAST
        LIMIT 1
        FOR UPDATE
      $q$
      INTO v_sub
      USING v_is_admin, p_actor, v_agreement_id;

      IF v_sub.id IS NOT NULL THEN
        v_sub_found := true;
        v_target_candidate := v_sub.candidate_id;
      END IF;
    END IF;

    IF NOT v_sub_found THEN
      RAISE EXCEPTION 'RTR document not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- 3. Confirm the linked submission still points to this agreement before clearing its metadata.
  IF v_sub_found THEN
    v_sub_rtr_doc := NULL;
    IF v_has_rtr_doc_col THEN
      EXECUTE 'SELECT rtr_document FROM public.job_submissions WHERE id = $1'
      INTO v_sub_rtr_doc
      USING v_sub.id;
    END IF;

    v_tag_raw := btrim(COALESCE(substring(v_sub.notes FROM '<!--\s*RTR_METADATA:(.*?)-->'), ''));
    v_tag_json := NULL;
    IF v_tag_raw <> '' THEN
      BEGIN
        v_tag_json := v_tag_raw::jsonb;
      EXCEPTION WHEN OTHERS THEN
        v_tag_json := NULL;
      END;
    END IF;

    v_doc_id := NULLIF(btrim(COALESCE(v_sub_rtr_doc->>'id', '')), '');
    v_tag_id := NULLIF(btrim(COALESCE(v_tag_json->>'id', '')), '');

    IF v_doc_id = v_agreement_id OR v_tag_id = v_agreement_id THEN
      v_points_to_agreement := true;
    ELSIF v_doc_found AND v_doc_id IS NULL AND v_tag_id IS NULL AND (v_tag_json IS NOT NULL OR v_sub_rtr_doc IS NOT NULL) THEN
      v_points_to_agreement := true;
    ELSIF NOT v_doc_found
      AND v_sub_uuid IS NOT NULL
      AND v_sub.id = v_sub_uuid
      AND (v_tag_json IS NOT NULL OR v_sub_rtr_doc IS NOT NULL)
      AND COALESCE(v_doc_id, v_agreement_id) IN (v_agreement_id, 'sub-' || v_sub.id::text)
      AND COALESCE(v_tag_id, v_agreement_id) IN (v_agreement_id, 'sub-' || v_sub.id::text) THEN
      v_points_to_agreement := true;
    END IF;

    IF NOT v_doc_found AND NOT v_points_to_agreement THEN
      RAISE EXCEPTION 'RTR document not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_points_to_agreement THEN
      v_cleaned_notes := NULLIF(
        btrim(
          regexp_replace(
            regexp_replace(COALESCE(v_sub.notes, ''), '<!--\s*RTR_METADATA:.*?-->', '', 'g'),
            E'\n{3,}',
            E'\n\n',
            'g'
          ),
          E' \t\r\n'
        ),
        ''
      );

      IF v_has_rtr_doc_col THEN
        EXECUTE 'UPDATE public.job_submissions SET notes = $1, rtr_document = NULL WHERE id = $2 AND candidate_id = $3'
        USING v_cleaned_notes, v_sub.id, v_target_candidate;
      ELSE
        UPDATE public.job_submissions
        SET notes = v_cleaned_notes
        WHERE id = v_sub.id AND candidate_id = v_target_candidate;
      END IF;

      v_cleared_sub := true;
      v_cleared_sub_id := v_sub.id;
    END IF;
  END IF;

  -- 4. Delete the dedicated agreement row inside the same transaction.
  IF v_doc_found THEN
    DELETE FROM public.rtr_documents
    WHERE id = v_doc.id
      AND candidate_id = v_target_candidate;
    v_deleted_doc := true;
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'agreement_id', v_agreement_id,
    'deleted_document', v_deleted_doc,
    'cleared_submission', v_cleared_sub,
    'submission_id', v_cleared_sub_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_rtr_agreement(uuid, text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION public.delete_rtr_agreement(uuid, text) TO "authenticated";
GRANT EXECUTE ON FUNCTION public.delete_rtr_agreement(uuid, text) TO "service_role";
