-- 20261127000100_pgvector_semantic_answer_retrieval.sql
-- Supabase pgvector retrieval for candidate-approved Answer Bank entries and
-- tailorable Experience Bank atoms. Embeddings are produced asynchronously by
-- background_tasks -> pg_net -> /api/webhooks/process-task; saving a candidate
-- answer or experience atom never waits on an embedding provider.
--
-- Every retrieval RPC is owner-scoped: an authenticated caller may only query
-- their own rows, and the service-role worker may query on their behalf.

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector SCHEMA extensions;
SET search_path = public, extensions;

-- 1536 matches text-embedding-3-small (the default embedding model).
ALTER TABLE public.screening_answer_bank
  ADD COLUMN IF NOT EXISTS question_embedding vector(1536),
  ADD COLUMN IF NOT EXISTS embedding_model text,
  ADD COLUMN IF NOT EXISTS embedded_at timestamptz;

ALTER TABLE public.experience_atoms
  ADD COLUMN IF NOT EXISTS atom_embedding vector(1536),
  ADD COLUMN IF NOT EXISTS embedding_model text,
  ADD COLUMN IF NOT EXISTS embedded_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_screening_answer_bank_embedding_hnsw
  ON public.screening_answer_bank USING hnsw (question_embedding vector_cosine_ops)
  WHERE question_embedding IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_experience_atoms_embedding_hnsw
  ON public.experience_atoms USING hnsw (atom_embedding vector_cosine_ops)
  WHERE atom_embedding IS NOT NULL;

-- A changed question/answer (or claim/context) invalidates the old vector so a
-- stale embedding cannot keep answering a question the candidate edited.
CREATE OR REPLACE FUNCTION public.invalidate_answer_bank_embedding()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NEW.question IS DISTINCT FROM OLD.question OR NEW.answer IS DISTINCT FROM OLD.answer THEN
    NEW.question_embedding := NULL;
    NEW.embedding_model := NULL;
    NEW.embedded_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_answer_bank_embedding_invalidate ON public.screening_answer_bank;
CREATE TRIGGER trg_answer_bank_embedding_invalidate
  BEFORE UPDATE ON public.screening_answer_bank
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_answer_bank_embedding();

CREATE OR REPLACE FUNCTION public.invalidate_experience_atom_embedding()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NEW.claim IS DISTINCT FROM OLD.claim
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.skills IS DISTINCT FROM OLD.skills THEN
    NEW.atom_embedding := NULL;
    NEW.embedding_model := NULL;
    NEW.embedded_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_experience_atom_embedding_invalidate ON public.experience_atoms;
CREATE TRIGGER trg_experience_atom_embedding_invalidate
  BEFORE UPDATE ON public.experience_atoms
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_experience_atom_embedding();

-- Allow the two internal embedding kinds on the shared task queue.
ALTER TABLE public.background_tasks DROP CONSTRAINT IF EXISTS background_tasks_kind_check;
ALTER TABLE public.background_tasks ADD CONSTRAINT background_tasks_kind_check
  CHECK (kind IN (
    'resume_extract', 'source_sync', 'candidate_match', 'packet_generate',
    'resume_tailor', 'application_answers', 'embed_answer_bank', 'embed_experience_atom'
  ));

-- Enqueue embedding work without failing the user's write. The task key carries
-- a content hash so an edited answer gets a new task, while replaying the same
-- save is idempotent.
CREATE OR REPLACE FUNCTION public.enqueue_answer_bank_embedding()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NEW.provenance <> 'candidate' THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.enqueue_task(
      p_actor := NEW.user_id,
      p_kind := 'embed_answer_bank',
      p_payload := jsonb_build_object(
        'answerBankId', NEW.id,
        'userId', NEW.user_id,
        'text', NEW.question
      ),
      p_key := 'embed_answer_bank:' || NEW.id::text || ':' ||
               md5(COALESCE(NEW.question, '') || '|' || COALESCE(NEW.answer, ''))
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Could not enqueue answer-bank embedding (non-fatal): %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_answer_bank_embedding_enqueue ON public.screening_answer_bank;
CREATE TRIGGER trg_answer_bank_embedding_enqueue
  AFTER INSERT OR UPDATE OF question, answer, provenance ON public.screening_answer_bank
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_answer_bank_embedding();

CREATE OR REPLACE FUNCTION public.enqueue_experience_atom_embedding()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NEW.provenance NOT IN ('cv_import', 'stated_in_chat', 'manual') THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.enqueue_task(
      p_actor := NEW.user_id,
      p_kind := 'embed_experience_atom',
      p_payload := jsonb_build_object(
        'atomId', NEW.id,
        'userId', NEW.user_id,
        'text', NEW.claim || ' ' || COALESCE(NEW.context, '') || ' ' ||
                array_to_string(COALESCE(NEW.skills, '{}'::text[]), ' ')
      ),
      p_key := 'embed_experience_atom:' || NEW.id::text || ':' ||
               md5(NEW.claim || '|' || COALESCE(NEW.context, '') || '|' ||
                   array_to_string(COALESCE(NEW.skills, '{}'::text[]), ','))
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Could not enqueue experience embedding (non-fatal): %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_experience_atom_embedding_enqueue ON public.experience_atoms;
CREATE TRIGGER trg_experience_atom_embedding_enqueue
  AFTER INSERT OR UPDATE OF claim, context, skills, provenance ON public.experience_atoms
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_experience_atom_embedding();

-- Shared ownership test. Service-role workers act on behalf of a candidate;
-- authenticated callers must be that candidate.
CREATE OR REPLACE FUNCTION public.pgvector_actor_allowed(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT p_user_id = auth.uid()
      OR current_setting('request.jwt.claim.role', true) = 'service_role'
      OR current_user = 'service_role';
$$;

REVOKE ALL ON FUNCTION public.pgvector_actor_allowed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pgvector_actor_allowed(uuid) TO service_role;

-- Query embeddings arrive as JSON strings from PostgREST; cast inside Postgres.
CREATE OR REPLACE FUNCTION public.match_candidate_answers(
  p_user_id uuid,
  p_query_embedding text,
  p_threshold double precision DEFAULT 0.35,
  p_limit integer DEFAULT 3
) RETURNS TABLE (id uuid, topic text, question text, answer text, similarity double precision)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_query vector(1536) := p_query_embedding::vector(1536);
BEGIN
  IF NOT public.pgvector_actor_allowed(p_user_id) THEN
    RAISE EXCEPTION 'Candidate not authorized for this embedding query';
  END IF;

  RETURN QUERY
  SELECT b.id, b.topic, b.question, b.answer,
         (1 - (b.question_embedding <=> v_query))::double precision AS similarity
  FROM public.screening_answer_bank b
  WHERE b.user_id = p_user_id
    AND b.provenance = 'candidate'
    AND b.question_embedding IS NOT NULL
    AND (1 - (b.question_embedding <=> v_query)) >= greatest(p_threshold, 0)
  ORDER BY b.question_embedding <=> v_query
  LIMIT least(greatest(p_limit, 1), 10);
END;
$$;

CREATE OR REPLACE FUNCTION public.match_candidate_experience(
  p_user_id uuid,
  p_query_embedding text,
  p_threshold double precision DEFAULT 0.35,
  p_limit integer DEFAULT 3
) RETURNS TABLE (id uuid, claim text, skills text[], similarity double precision)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_query vector(1536) := p_query_embedding::vector(1536);
BEGIN
  IF NOT public.pgvector_actor_allowed(p_user_id) THEN
    RAISE EXCEPTION 'Candidate not authorized for this embedding query';
  END IF;

  RETURN QUERY
  SELECT a.id, a.claim, a.skills,
         (1 - (a.atom_embedding <=> v_query))::double precision AS similarity
  FROM public.experience_atoms a
  WHERE a.user_id = p_user_id
    AND a.provenance IN ('cv_import', 'stated_in_chat', 'manual')
    AND a.atom_embedding IS NOT NULL
    AND (1 - (a.atom_embedding <=> v_query)) >= greatest(p_threshold, 0)
  ORDER BY a.atom_embedding <=> v_query
  LIMIT least(greatest(p_limit, 1), 10);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_answer_bank_embedding(
  p_id uuid, p_user_id uuid, p_embedding text, p_model text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NOT public.pgvector_actor_allowed(p_user_id) THEN
    RAISE EXCEPTION 'Candidate not authorized for this embedding write';
  END IF;
  UPDATE public.screening_answer_bank
  SET question_embedding = p_embedding::vector(1536),
      embedding_model = p_model,
      embedded_at = now()
  WHERE id = p_id AND user_id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_experience_atom_embedding(
  p_id uuid, p_user_id uuid, p_embedding text, p_model text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions, pg_temp AS $$
BEGIN
  IF NOT public.pgvector_actor_allowed(p_user_id) THEN
    RAISE EXCEPTION 'Candidate not authorized for this embedding write';
  END IF;
  UPDATE public.experience_atoms
  SET atom_embedding = p_embedding::vector(1536),
      embedding_model = p_model,
      embedded_at = now()
  WHERE id = p_id AND user_id = p_user_id;
END;
$$;

-- Backfill rows that were saved before this migration. The triggers only cover
-- future writes; the queue makes the backfill asynchronous and non-blocking.
DO $$
DECLARE
  v_answer record;
  v_atom record;
BEGIN
  FOR v_answer IN
    SELECT id, user_id, question, answer FROM public.screening_answer_bank
    WHERE provenance = 'candidate' AND question_embedding IS NULL
  LOOP
    BEGIN
      PERFORM public.enqueue_task(
        p_actor := v_answer.user_id,
        p_kind := 'embed_answer_bank',
        p_payload := jsonb_build_object(
          'answerBankId', v_answer.id, 'userId', v_answer.user_id, 'text', v_answer.question
        ),
        p_key := 'embed_answer_bank:' || v_answer.id::text || ':' ||
                 md5(v_answer.question || '|' || v_answer.answer)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Could not backfill answer embedding (non-fatal): %', SQLERRM;
    END;
  END LOOP;

  FOR v_atom IN
    SELECT id, user_id, claim, context, skills FROM public.experience_atoms
    WHERE provenance IN ('cv_import', 'stated_in_chat', 'manual') AND atom_embedding IS NULL
  LOOP
    BEGIN
      PERFORM public.enqueue_task(
        p_actor := v_atom.user_id,
        p_kind := 'embed_experience_atom',
        p_payload := jsonb_build_object(
          'atomId', v_atom.id, 'userId', v_atom.user_id,
          'text', v_atom.claim || ' ' || COALESCE(v_atom.context, '') || ' ' ||
                  array_to_string(COALESCE(v_atom.skills, '{}'::text[]), ' ')
        ),
        p_key := 'embed_experience_atom:' || v_atom.id::text || ':' ||
                 md5(v_atom.claim || '|' || COALESCE(v_atom.context, '') || '|' ||
                     array_to_string(COALESCE(v_atom.skills, '{}'::text[]), ','))
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Could not backfill experience embedding (non-fatal): %', SQLERRM;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.match_candidate_answers(uuid, text, double precision, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.match_candidate_experience(uuid, text, double precision, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_answer_bank_embedding(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_experience_atom_embedding(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_candidate_answers(uuid, text, double precision, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.match_candidate_experience(uuid, text, double precision, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_answer_bank_embedding(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_experience_atom_embedding(uuid, uuid, text, text) TO service_role;

COMMIT;
