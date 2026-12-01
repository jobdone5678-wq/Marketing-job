ALTER TABLE public.job_sources
  ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE public.job_sources
  DROP CONSTRAINT IF EXISTS job_sources_created_by_fkey,
  ADD CONSTRAINT job_sources_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
