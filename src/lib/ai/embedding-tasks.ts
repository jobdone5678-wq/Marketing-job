/**
 * Background handlers that compute pgvector embeddings for candidate-owned
 * Answer Bank entries and Experience Bank atoms. Enqueued by DB triggers, so
 * the user's save never waits on the embedding provider.
 */
import type { BackgroundTask } from '../tasks/types';
import { embedTexts, embeddingConfig } from './embeddings';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TaskOptions {
  db?: any;
  fetchFn?: typeof fetch;
}

async function resolveDb(options?: TaskOptions): Promise<any> {
  if (options?.db) return options.db;
  const { database } = await import('../db/admin');
  return database();
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new Error(`Invalid ${field} in embedding task.`);
  }
  return value;
}

async function checkLease(db: any, task: BackgroundTask): Promise<void> {
  const { error } = await db.rpc('check_task_lease', {
    p_task: task.id,
    p_lease: task.lease_token,
  });
  if (error) throw new Error('The task lease expired. The queue will retry this embedding.');
}

function isFresh(row: any): boolean {
  if (!row?.embedded_at || !row?.updated_at) return false;
  return new Date(row.embedded_at).getTime() >= new Date(row.updated_at).getTime();
}

export async function embedAnswerBank(
  task: BackgroundTask,
  options?: TaskOptions,
): Promise<{ embedded: boolean; id?: string; reason?: string }> {
  const payload = task.payload as { answerBankId?: unknown; userId?: unknown };
  const id = requireUuid(payload.answerBankId, 'answerBankId');
  const userId = requireUuid(payload.userId, 'userId');
  const db = await resolveDb(options);

  const { data, error } = await db
    .from('screening_answer_bank')
    .select('id, user_id, question, answer, provenance, embedded_at, updated_at')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  // Only candidate-approved answers are candidate truth; inferred drafts stay out.
  if (!data || data.provenance !== 'candidate') return { embedded: false, reason: 'not_eligible' };
  if (isFresh(data)) return { embedded: false, reason: 'fresh' };

  await checkLease(db, task);
  // Embed the current stored question, not the payload captured at enqueue time.
  const [vector] = await embedTexts([String(data.question)], { fetchFn: options?.fetchFn });
  await checkLease(db, task);
  const { error: saveError } = await db.rpc('set_answer_bank_embedding', {
    p_id: id,
    p_user_id: userId,
    p_embedding: JSON.stringify(vector),
    p_model: embeddingConfig().model,
  });
  if (saveError) throw saveError;
  return { embedded: true, id };
}

export async function embedExperienceAtom(
  task: BackgroundTask,
  options?: TaskOptions,
): Promise<{ embedded: boolean; id?: string; reason?: string }> {
  const payload = task.payload as { atomId?: unknown; userId?: unknown };
  const id = requireUuid(payload.atomId, 'atomId');
  const userId = requireUuid(payload.userId, 'userId');
  const db = await resolveDb(options);

  const { data, error } = await db
    .from('experience_atoms')
    .select('id, user_id, claim, context, skills, provenance, embedded_at, updated_at')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !['cv_import', 'stated_in_chat', 'manual'].includes(data.provenance)) {
    return { embedded: false, reason: 'not_eligible' };
  }
  if (isFresh(data)) return { embedded: false, reason: 'fresh' };

  const text = [
    String(data.claim ?? ''),
    String(data.context ?? ''),
    (Array.isArray(data.skills) ? data.skills : []).join(' '),
  ]
    .filter(Boolean)
    .join(' ');

  await checkLease(db, task);
  const [vector] = await embedTexts([text], { fetchFn: options?.fetchFn });
  await checkLease(db, task);
  const { error: saveError } = await db.rpc('set_experience_atom_embedding', {
    p_id: id,
    p_user_id: userId,
    p_embedding: JSON.stringify(vector),
    p_model: embeddingConfig().model,
  });
  if (saveError) throw saveError;
  return { embedded: true, id };
}
