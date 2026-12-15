-- Expand rtr_type CHECK to accept new employment-type values (w2, c2c, full_time)
-- while keeping legacy values so existing rows remain valid.
ALTER TABLE public.rtr_documents
  DROP CONSTRAINT IF EXISTS rtr_documents_rtr_type_check;

ALTER TABLE public.rtr_documents
  ADD CONSTRAINT rtr_documents_rtr_type_check
  CHECK (rtr_type = ANY (ARRAY[
    'vendor_rtr'::text, 'client_rtr'::text, 'direct_rtr'::text,
    'w2'::text, 'c2c'::text, 'full_time'::text
  ]));

-- Add follow_up_days column for follow-up reminders (nullable, integer days between follow-ups)
ALTER TABLE public.rtr_documents
  ADD COLUMN IF NOT EXISTS follow_up_days integer;

COMMENT ON COLUMN public.rtr_documents.follow_up_days IS 'Follow-up reminder interval in days (e.g. 1 or 3). NULL means no follow-up.';
