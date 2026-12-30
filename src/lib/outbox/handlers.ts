/**
 * Outbox handlers: per-event-type dispatch logic.
 *
 * Unknown event types complete as "ok" (log only) so there is no poison loop.
 * Minimal initial handlers; add more as the product evolves.
 */

import { database } from '@/lib/db/admin';

export type OutboxEventRow = {
  id: number;
  event_type: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'processing' | 'done' | 'failed';
  attempts: number;
  available_at: string;
  lease_token?: string | null;
  lease_until?: string | null;
  last_error?: string | null;
};

/**
 * Resolve the handler for a given event type.  Unknown types resolve to an
 * no-op "log only" handler so the drain loop never crashes on a new event.
 */
export function getOutboxHandler(eventType: string): ((payload: Record<string, unknown>, db: ReturnType<typeof database>) => Promise<void>) | null {
  const handlers: Record<string, (payload: Record<string, unknown>, db: ReturnType<typeof database>) => Promise<void>> = {
    // Minimal initial handler: application.submitted logs only; extend later.
    'application.submitted': async (_payload, _db) => {
      // no-op: the event was already consumed by the extension auto-submit path.
    },
  };

  return handlers[eventType] ?? null;
}

/**
 * Dispatch a single outbox event row to its handler.
 * Unknown event types are treated as successful (no-op) so the drain loop
 * never poisons on an unrecognised event.
 */
export async function dispatchOutboxEvent(
  row: OutboxEventRow,
  db: ReturnType<typeof database>
): Promise<void> {
  const handler = getOutboxHandler(row.event_type);
  if (handler) {
    await handler(row.payload, db);
  } else {
    // Unknown event type: best-effort log-only so the loop never blocks.
    // Could optionally write to an audit log here.
    // No throw: the drain loop must not crash on unknown types.
  }
}