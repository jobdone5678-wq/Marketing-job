/**
 * Dead-letter queue primitives for background tasks that have failed beyond recovery.
 *
 * All functions are best-effort: when `db.rpc` is absent (PGlite / unit tests)
 * they no-op so existing tests continue to pass without modification.
 */

export type DeadLetterRecord = {
  id?: string;
  task_id: string;
  kind: string;
  attempts: number;
  error: string | null;
  failed_at: string;
  replayed_at: string | null;
};

/**
 * List the most recent dead letters (ordered by failed_at DESC, id DESC).
 * Returns [] when db has no .rpc or the RPC returns an error.
 */
export async function listDeadLetters(
  db: unknown,
  {
    limit = 50,
    cursorFailedAt = null,
    cursorId = null,
    onlyUnreplayed = false,
  }: {
    limit?: number;
    cursorFailedAt?: string | null;
    cursorId?: string | null;
    onlyUnreplayed?: boolean;
  } = {}
): Promise<DeadLetterRecord[]> {
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      return [];
    }
    const { data, error } = await client.rpc('list_dead_letters', {
      p_limit: limit,
      p_cursor_failed_at: cursorFailedAt,
      p_cursor_id: cursorId,
      p_only_unreplayed: onlyUnreplayed,
    });
    if (error) return [];
    const rows = Array.isArray(data) ? data : (data ? [data] : []);
    return rows.map((r: any) => ({
      ...(typeof r.id === 'string' ? { id: r.id } : {}),
      task_id: r.task_id,
      kind: r.kind,
      attempts: r.attempts ?? 0,
      error: r.error ?? null,
      failed_at: r.failed_at ?? '',
      replayed_at: r.replayed_at ?? null,
    }));
  } catch {
    return [];
  }
}

/**
 * Replay a dead letter: reset the background task status to 'queued',
 * clear attempts to 0, clear error / lease, and stamp replayed_at on the
 * dead-letter row (idempotent: re-running on an already-replayed row is safe).
 */
export async function replayDeadLetter(
  db: unknown,
  taskId: string
): Promise<boolean> {
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      return false;
    }
    const { data, error } = await client.rpc('replay_dead_letter', { p_task_id: taskId });
    if (error) return false;
    return data === true;
  } catch {
    return false;
  }
}

/**
 * Simple predicate: check whether a given envelope looks like a dead-letter
 * row (has the expected shape).  Used by callers that inspect raw DB rows
 * instead of going through the RPCs.
 */
export function isDeadLetterEnvelope(obj: unknown): obj is DeadLetterRecord {
  if (typeof obj !== 'object' || obj === null) return false;
  const candidate = obj as Record<string, unknown>;
  return (
    typeof candidate.task_id === 'string' &&
    typeof candidate.kind === 'string' &&
    typeof candidate.attempts === 'number' &&
    (candidate.error === null || typeof candidate.error === 'string') &&
    typeof candidate.failed_at === 'string' &&
    (candidate.replayed_at === null || typeof candidate.replayed_at === 'string')
  );
}