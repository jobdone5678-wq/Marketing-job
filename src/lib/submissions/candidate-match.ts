import type { CandidateOption } from '@/lib/candidate/candidates';

function cleanCandidateQuery(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
}

export function findCandidateMatch(
  extractedName: string | null | undefined,
  list: CandidateOption[]
): CandidateOption | null {
  if (!extractedName?.trim() || !list.length) return null;
  const query = cleanCandidateQuery(extractedName);
  if (!query) return null;

  const exact = list.find((c) => cleanCandidateQuery(c.full_name) === query);
  if (exact) return exact;

  const sub = list.find(
    (c) =>
      cleanCandidateQuery(c.full_name).includes(query) ||
      query.includes(cleanCandidateQuery(c.full_name))
  );
  if (sub) return sub;

  const qWords = query.split(/\s+/).filter((w) => w.length > 1);
  if (qWords.length === 0) return null;

  let bestCand: CandidateOption | null = null;
  let maxMatchedWords = 0;

  for (const candidate of list) {
    const cWords = cleanCandidateQuery(candidate.full_name)
      .split(/\s+/)
      .filter((w) => w.length > 1);
    const matched = qWords.filter((qw) =>
      cWords.some(
        (cw) =>
          cw === qw ||
          (cw.length >= 3 && qw.length >= 3 && (cw.startsWith(qw) || qw.startsWith(cw)))
      )
    ).length;

    if (matched > maxMatchedWords) {
      maxMatchedWords = matched;
      bestCand = candidate;
    }
  }

  return bestCand;
}
