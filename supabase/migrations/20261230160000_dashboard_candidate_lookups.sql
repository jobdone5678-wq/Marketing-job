-- The existing normalized email index does not serve exact legacy lookups.
CREATE INDEX IF NOT EXISTS candidates_unclaimed_email_idx
  ON public.candidates (email) WHERE user_id IS NULL AND email IS NOT NULL;

CREATE INDEX IF NOT EXISTS rtr_documents_candidate_agreement_date_idx
  ON public.rtr_documents (candidate_id, rtr_date DESC);
