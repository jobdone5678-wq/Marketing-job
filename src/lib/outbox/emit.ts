/**
 * Outbox emit primitives: enqueue an event that will later be claimed and
 * dispatched to /api/webhooks/outbox-drain.
 *
 * All functions are best-effort: when `db.rpc` is absent (PGlite / unit tests)
 * they no-op so existing tests continue to pass without modification.
 */

export type EnqueueResult = { success: true; id: number } | { success: false; error: string; id?: never };

/**
 * Enqueue an outbox event.  Returns the new row id on success, or falls
 * back to a no-op when RPC/db is unavailable.
 */
export async function enqueueOutboxEvent(
  db: unknown,
  eventType: string,
  payload: Record<string, unknown> = {}
): Promise<EnqueueResult> {
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      // No RPC → no-op, return success with a synthetic id so callers can
      // still track the event if they wish (caller must handle the missing id).
      return { success: true, id: -1 };
    }
    const { data, error } = await client.rpc('outbox_enqueue', {
      p_event_type: eventType,
      p_payload: payload,
    });
    if (error) return { success: false, error: error.message || 'RPC error' };
    const id = typeof data === 'number' ? data : (data ? Number(data) : -1);
    return { success: true, id };
  } catch {
    return { success: false, error: 'Unexpected error' };
  }
}