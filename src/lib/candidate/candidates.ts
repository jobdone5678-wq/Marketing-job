import { api } from '@/lib/shared/api-client';
import type { Candidate } from '@/types/database';

export type CandidateOption = Pick<Candidate, 'id' | 'full_name' | 'visa_status'>;

export async function getCandidateOptions(): Promise<CandidateOption[]> {
  const options: CandidateOption[] = [];
  for (let page = 0; ; page++) {
    const data = await api<{ candidates: CandidateOption[]; hasMore: boolean }>(
      `/api/candidates?view=options&page=${page}&limit=500&count=none`
    );
    options.push(...data.candidates);
    if (!data.hasMore) return options;
  }
}

export async function getCandidateById(id: string) {
  return (await api<{ candidate: Candidate }>(`/api/candidates/${id}`)).candidate;
}
