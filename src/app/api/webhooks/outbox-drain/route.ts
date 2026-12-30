import { NextResponse } from 'next/server';
import { database } from '@/lib/db/admin';
import { dispatchOutboxEvent, type OutboxEventRow } from '@/lib/outbox/handlers';
import { getConfiguredWebhookSecrets, isAuthorizedWebhookRequest } from '@/lib/webhooks/auth';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

// pg_cron wake-up calls send `{}` (or an empty body); optional fields are tolerated.
const OUTBOX_SCHEMA = z
  .object({
    eventType: z.string().min(1).optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export async function POST(request: Request) {
  const validSecrets = getConfiguredWebhookSecrets();
  if (validSecrets.length === 0) {
    return NextResponse.json({ error: 'Outbox webhook is not configured.' }, { status: 503 });
  }
  if (!isAuthorizedWebhookRequest(request, validSecrets)) {
    return NextResponse.json({ error: 'Unauthorized webhook.' }, { status: 401 });
  }

  let body: unknown = {};
  try {
    const raw = await request.text();
    body = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parse = OUTBOX_SCHEMA.safeParse(body);
  if (!parse.success) {
    return NextResponse.json({ error: 'Invalid outbox drain payload.' }, { status: 400 });
  }

  const db = database();

  // Claim a batch of pending events (default limit 20).
  const { data: claimed, error: claimError } = await db.rpc('outbox_claim_batch', {
    p_limit: 20,
  });

  if (claimError) {
    console.error('outbox-drain claim error:', claimError.message);
    return NextResponse.json({ error: 'Failed to claim outbox events.' }, { status: 500 });
  }

  if (!claimed || !Array.isArray(claimed) || claimed.length === 0) {
    return NextResponse.json({ ok: true, claimed: 0, completed: 0, failed: 0 });
  }

  let completed = 0;
  let failed = 0;

  // Process each claimed event through its handler, then mark complete.
  for (const row of claimed as OutboxEventRow[]) {
    try {
      // Dispatch to handler (no-op for unknown event types).
      await dispatchOutboxEvent(row, db);

      // Mark the event as done (published_at set) — fenced by lease_token.
      const { data: acked, error: completeError } = await db.rpc('outbox_complete', {
        p_id: row.id,
        p_ok: true,
        p_error: null,
        p_lease_token: row.lease_token ?? null,
      });

      if (completeError) {
        console.error(`outbox_complete error for id=${row.id}:`, completeError.message);
        failed += 1;
        continue;
      }
      if (acked === false) {
        console.warn(`outbox_complete fenced/stale lease for id=${row.id}`);
        failed += 1;
        continue;
      }
      completed += 1;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'dispatch error';
      console.error(`Error processing outbox event id=${row.id}:`, message);

      // Mark as failed with capped attempts, jittered backoff, and lease fencing.
      try {
        await db.rpc('outbox_complete', {
          p_id: row.id,
          p_ok: false,
          p_error: message,
          p_lease_token: row.lease_token ?? null,
        });
      } catch {
        // best-effort only.
      }
      failed += 1;
    }
  }

  return NextResponse.json({ ok: true, claimed: claimed.length, completed, failed });
}