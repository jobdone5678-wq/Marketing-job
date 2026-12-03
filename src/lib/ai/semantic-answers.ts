/**
 * pgvector retrieval of candidate-approved Answer Bank entries.
 *
 * Semantic similarity is a RETRIEVAL HINT only: every returned answer is routed
 * through buildVerifiedFacts + validateGroundedAnswer like any other answer-bank
 * entry. Retrieval is best-effort — a missing embedding key or unavailable RPC
 * degrades to no semantic hits rather than failing autofill.
 */
import { embedTexts } from './embeddings';

export interface SemanticAnswerHit {
  id?: string;
  question: string;
  answer: string;
  similarity: number;
}

export interface SemanticRetrievalOptions {
  db?: any;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  threshold?: number;
  limit?: number;
  maxLabels?: number;
}

export async function retrieveSemanticAnswers(
  actorId: string,
  labels: string[],
  options?: SemanticRetrievalOptions,
): Promise<Map<string, SemanticAnswerHit>> {
  const hits = new Map<string, SemanticAnswerHit>();
  if (process.env.SEMANTIC_ANSWER_RETRIEVAL === 'false' || !labels.length) return hits;

  try {
    const timeout = AbortSignal.timeout(2000);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const db = options?.db ?? (await import('../db/admin')).database();
    const unique = [...new Set(labels.map((label) => String(label).trim()).filter(Boolean))].slice(
      0,
      options?.maxLabels ?? 12,
    );
    if (!unique.length) return hits;

    const vectors = await embedTexts(unique, {
      fetchFn: options?.fetchFn,
      signal,
    });
    const threshold = options?.threshold ?? Number(process.env.SEMANTIC_SIMILARITY_THRESHOLD ?? 0.35);
    const limit = options?.limit ?? 2;

    await Promise.all(
      unique.map(async (label, index) => {
        const query = db.rpc('match_candidate_answers', {
          p_user_id: actorId,
          p_query_embedding: JSON.stringify(vectors[index]),
          p_threshold: threshold,
          p_limit: limit,
        });
        const { data, error } = await (typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query);
        if (error || !Array.isArray(data) || !data.length) return;
        const best = data[0] as {
          id?: string;
          question?: string;
          answer?: string;
          similarity?: number;
        };
        if (typeof best?.answer !== 'string' || !best.answer.trim()) return;
        hits.set(label, {
          ...(best.id ? { id: String(best.id) } : {}),
          question: typeof best.question === 'string' ? best.question : label,
          answer: best.answer,
          similarity: Number.isFinite(Number(best.similarity)) ? Number(best.similarity) : 0,
        });
      }),
    );
  } catch {
    // Best-effort enhancement: candidate truth still flows through the exact
    // answer bank, saved answers, and deterministic profile facts.
  }
  return hits;
}
