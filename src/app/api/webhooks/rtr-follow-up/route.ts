import { NextResponse } from 'next/server';
import { database } from '@/lib/db/admin';
import { createHash, timingSafeEqual } from 'node:crypto';
import { deliverFollowUp, type ClaimedFollowUp } from '@/lib/rtr/follow-up-service';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Kept small so a batch comfortably finishes inside the 60s function budget;
// the cron re-fires every 15 minutes to drain any remainder.
const MAX_BATCH = 10;

// Mirrors the auth used by /api/webhooks/process-task so the same bearer secret
// (WEBHOOK_SECRET / SUPABASE_WEBHOOK_SECRET) authorizes the pg_cron dispatcher.
function getConfiguredWebhookSecrets(): string[] {
  return [process.env.WEBHOOK_SECRET, process.env.SUPABASE_WEBHOOK_SECRET]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value && value.length >= 16));
}

function isAuthorizedWebhookRequest(request: Request, validSecrets: string[]): boolean {
  const header = request.headers.get('authorization') || request.headers.get('x-webhook-secret');
  const supplied = header?.replace(/^Bearer\s+/i, '') || '';
  if (!supplied) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const suppliedDigest = digest(supplied);
  return validSecrets.some((secret) => timingSafeEqual(suppliedDigest, digest(secret)));
}

export async function POST(request: Request) {
  const validSecrets = getConfiguredWebhookSecrets();
  if (validSecrets.length === 0) {
    return NextResponse.json({ error: 'RTR follow-up webhook is not configured.' }, { status: 503 });
  }
  if (!isAuthorizedWebhookRequest(request, validSecrets)) {
    return NextResponse.json({ error: 'Unauthorized webhook.' }, { status: 401 });
  }

  const db = database();

  // Atomically claim and reschedule the due agreements (SKIP LOCKED inside the
  // RPC prevents overlapping runs from double-sending).
  const { data, error } = await db.rpc('claim_due_rtr_follow_ups', { p_limit: MAX_BATCH });
  if (error) {
    return NextResponse.json(
      { error: 'Failed to claim due follow-ups.', detail: error.message },
      { status: 500 },
    );
  }

  const rows = (Array.isArray(data) ? data : []) as ClaimedFollowUp[];
  if (rows.length === 0) {
    return NextResponse.json({ claimed: 0, delivered: [] });
  }

  const delivered = [];
  for (const row of rows) {
    try {
      delivered.push(await deliverFollowUp(db, row));
    } catch (err) {
      delivered.push({
        rtrId: row.rtr_id,
        emailSent: false,
        pushSent: 0,
        pushPruned: 0,
        warnings: [err instanceof Error ? err.message : 'delivery_failed'],
      });
    }
  }

  const emailCount = delivered.filter((d) => d.emailSent).length;
  const pushCount = delivered.reduce((sum, d) => sum + d.pushSent, 0);

  return NextResponse.json({
    claimed: rows.length,
    emailsSent: emailCount,
    pushSent: pushCount,
    delivered,
  });
}
