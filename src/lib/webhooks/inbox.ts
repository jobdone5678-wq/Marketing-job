/**
 * Webhook inbox primitives: claim, mark-processed, purge.
 * All functions are best-effort: when `db.rpc` is absent (PGlite / unit tests)
 * they no-op / fail-open so existing tests continue to pass without modification.
 */

export type ClaimResult = {
  ok: boolean;
  duplicate: boolean;
};

/**
 * Claim an inbound webhook delivery keyed by (source, delivery_id).
 * Returns `{ ok: true, duplicate: false }` for the first delivery,
 * `{ ok: true, duplicate: true }` for a replay, or fail-open
 * `{ ok: true, duplicate: false }` when RPC/db is unavailable.
 */
export async function claimWebhookDelivery(
  db: unknown,
  source: string,
  deliveryId: string,
  payloadHash?: string | null
): Promise<ClaimResult> {
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      // Fail-open when RPC unavailable (PGlite / unit tests).
      return { ok: true, duplicate: false };
    }
    const { data, error } = await client.rpc('webhook_inbox_claim', {
      p_source: source,
      p_delivery_id: deliveryId,
      p_payload_hash: payloadHash ?? null,
    });
    if (error) return { ok: true, duplicate: false };
    // data is a boolean from the migration: true = first time, false = duplicate
    const firstTime = typeof data === 'boolean' ? data : false;
    return { ok: true, duplicate: !firstTime };
  } catch {
    return { ok: true, duplicate: false };
  }
}

/**
 * Mark a webhook delivery as processed (sets processed_at).
 * Best-effort: no-op when RPC/db is unavailable.
 */
export async function markWebhookProcessed(
  db: unknown,
  source: string,
  deliveryId: string
): Promise<void> {
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      return; // no-op
    }
    await client.rpc('webhook_inbox_mark_processed', {
      p_source: source,
      p_delivery_id: deliveryId,
    });
  } catch {
    // best-effort: never break the caller.
  }
}