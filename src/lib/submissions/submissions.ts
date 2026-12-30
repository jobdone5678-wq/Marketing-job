import { createClient } from '@/lib/supabase/client';
import { cachedFetchJson, invalidateClientCache } from '@/lib/shared/client-cache';
import { submissionStore } from '@/lib/submissions/submission-store';
import type { JobSubmissionFormData, SubmissionStatus } from '@/types/database';

const SUBMISSIONS_FRESH_MS = 10_000;
const SUBMISSIONS_STALE_MS = 60_000;

export const getSubmissions = (candidateId?: string) =>
  cachedFetchJson(
    `submissions:${candidateId ?? 'all'}`,
    () => submissionStore(createClient()).getSubmissions(candidateId),
    { freshMs: SUBMISSIONS_FRESH_MS, staleMs: SUBMISSIONS_STALE_MS }
  );
export const getSubmissionById = (id: string) =>
  submissionStore(createClient()).getSubmissionById(id);
// The optional candidate argument is retained for existing callers; database joins supply candidate data.
export const createSubmission = async (data: JobSubmissionFormData, _candidate?: unknown) => {
  void _candidate;
  try {
    return await submissionStore(createClient()).createSubmission(data);
  } finally {
    invalidateClientCache('submissions:');
  }
};
export const updateSubmission = async (id: string, updates: Partial<JobSubmissionFormData>) => {
  try {
    return await submissionStore(createClient()).updateSubmission(id, updates);
  } finally {
    invalidateClientCache('submissions:');
  }
};
export const updateSubmissionStatus = async (
  id: string,
  status: SubmissionStatus,
  notes?: string,
  details?: { interview_time?: string; interview_mode?: string; interview_meeting_link?: string }
) => {
  try {
    return await submissionStore(createClient()).updateSubmissionStatus(
      id,
      status,
      notes,
      details
    );
  } finally {
    invalidateClientCache('submissions:');
  }
};
export const deleteSubmission = async (id: string) => {
  try {
    return await submissionStore(createClient()).deleteSubmission(id);
  } finally {
    invalidateClientCache('submissions:');
  }
};
export const checkDuplicate = (candidateId: string, companyName: string) =>
  submissionStore(createClient()).checkDuplicate(candidateId, companyName);
