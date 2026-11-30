type ApprovedAnswer = {
  approved: true;
  answer: string;
  question?: string;
  updatedAt?: string;
};

export interface ReusableApprovedAnswer {
  question: string;
  answer: string;
  provenance: 'candidate';
}

export function approvedSavedAnswers(value: unknown): Record<string, ApprovedAnswer> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const approved = Object.entries(value).filter((entry): entry is [string, ApprovedAnswer] => {
    const answer = entry[1] as Partial<ApprovedAnswer> | null;
    return answer?.approved === true && typeof answer.answer === 'string' && !!answer.answer.trim();
  });

  return Object.fromEntries(approved);
}

/**
 * Approved answers persisted by /generate-answer, expressed in the shape
 * `findReusableAnswer` consumes so they can ground /autofill/plan and /choose.
 * An entry without its original question cannot be matched to a portal field.
 */
export function approvedAnswerEntries(value: unknown): ReusableApprovedAnswer[] {
  return Object.values(approvedSavedAnswers(value))
    .filter(
      (entry): entry is ApprovedAnswer & { question: string } =>
        typeof entry.question === 'string' && !!entry.question.trim(),
    )
    .map((entry) => ({
      question: entry.question.trim(),
      answer: entry.answer.trim(),
      provenance: 'candidate' as const,
    }));
}
