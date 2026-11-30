/**
 * Server-side embedding client for pgvector retrieval.
 *
 * Embeddings are infrastructure, not candidate BYOK traffic: a single server
 * credential computes vectors for owner-scoped Answer Bank / Experience Bank
 * rows. Retrieval is always owner-filtered in Postgres and embeddings never
 * bypass validateGroundedAnswer.
 */
import { resolveDefaultServerAiConfig } from './server-ai-config';

export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
const DEFAULT_MODEL = 'text-embedding-3-small';

export interface EmbeddingConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  dimensions: number;
}

export function embeddingConfig(): EmbeddingConfig {
  const fallback = resolveDefaultServerAiConfig();
  // Embeddings use a dedicated credential: a chat key must never be silently
  // reused for a different model/provider endpoint.
  const apiKey = process.env.EMBEDDING_API_KEY?.trim() || '';
  const baseUrl = (process.env.EMBEDDING_BASE_URL?.trim() || fallback.baseUrl).replace(/\/+$/, '');
  let model = process.env.EMBEDDING_MODEL?.trim() || DEFAULT_MODEL;
  if (baseUrl.includes('ai-gateway.vercel.sh') && !model.includes('/')) model = `openai/${model}`;
  const configured = Number(process.env.EMBEDDING_DIMENSIONS?.trim() || DEFAULT_EMBEDDING_DIMENSIONS);
  const dimensions =
    Number.isFinite(configured) && configured > 0 ? Math.trunc(configured) : DEFAULT_EMBEDDING_DIMENSIONS;
  return { apiKey, baseUrl, model, dimensions };
}

export interface EmbedOptions {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

/** Embeds all inputs in a single provider request, preserving input order. */
export async function embedTexts(inputs: string[], options?: EmbedOptions): Promise<number[][]> {
  const config = embeddingConfig();
  if (!config.apiKey) {
    throw new Error('EMBEDDING_API_KEY is required for semantic retrieval.');
  }
  if (inputs.length === 0) return [];

  const fetchFn = options?.fetchFn ?? fetch;
  const response = await fetchFn(`${config.baseUrl}/embeddings`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: config.model, input: inputs }),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    throw new Error(`Embedding provider returned HTTP ${response.status}.`);
  }
  const body = (await response.json()) as { data?: Array<{ index?: number; embedding?: unknown }> };
  const rows = Array.isArray(body?.data) ? body.data : [];
  const vectors: number[][] = new Array(inputs.length);
  for (const row of rows) {
    const index = Number(row?.index);
    const raw = row?.embedding;
    if (!Number.isInteger(index) || index < 0 || index >= inputs.length || !Array.isArray(raw)) continue;
    if (raw.length !== config.dimensions) {
      throw new Error(
        `Embedding provider returned ${raw.length} dimensions; expected ${config.dimensions}.`,
      );
    }
    if (raw.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error('Embedding provider returned a non-finite vector.');
    }
    vectors[index] = raw as number[];
  }
  if (vectors.some((vector) => !Array.isArray(vector))) {
    throw new Error('Embedding provider did not return a vector for every input.');
  }
  return vectors;
}
