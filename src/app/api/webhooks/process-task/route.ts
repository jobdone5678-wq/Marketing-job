import { NextResponse } from 'next/server';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { aiConfiguration } from '@/lib/ai/config';
import { claimAndExecuteTask } from '@/lib/tasks/run-task';
import { z } from 'zod';
import { getConfiguredWebhookSecrets, isAuthorizedWebhookRequest } from '@/lib/webhooks/auth';
import { claimWebhookDelivery, markWebhookProcessed } from '@/lib/webhooks/inbox';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEFERRED_AI_KINDS = new Set([
  'candidate_match',
  'packet_generate',
  'resume_tailor',
  'application_answers',
]);

export async function POST(request: Request) {
  const validSecrets = getConfiguredWebhookSecrets();
  if (validSecrets.length === 0) {
    return NextResponse.json({ error: 'Task webhook is not configured.' }, { status: 503 });
  }
  if (!isAuthorizedWebhookRequest(request, validSecrets)) {
    return NextResponse.json({ error: 'Unauthorized webhook.' }, { status: 401 });
  }

  let targetTaskId: unknown;
  let bodyDeliveryId: unknown;
  try {
    const body = await request.json();
    if (body?.table && !['background_tasks', 'candidate_documents'].includes(body.table)) {
      return NextResponse.json({ error: 'Provide a valid task identifier.' }, { status: 400 });
    }
    targetTaskId = body?.record?.task_id || body?.record?.id || body?.taskId || body?.id;
    bodyDeliveryId = body?.deliveryId;
  } catch {
    return NextResponse.json({ error: 'Provide a valid task identifier.' }, { status: 400 });
  }

  const parsedTaskId = z.uuid().safeParse(targetTaskId);
  if (!parsedTaskId.success) {
    return NextResponse.json({ error: 'Provide a valid task identifier.' }, { status: 400 });
  }

  try {
    const db = database();
    const { data: target, error: targetError } = await db
      .from('background_tasks')
      .select('id,kind')
      .eq('id', parsedTaskId.data)
      .maybeSingle();
    checkDb(targetError);
    if (!target) {
      return NextResponse.json({ success: true, taskId: parsedTaskId.data, status: 'not_claimed' });
    }
    // A Vercel deployment without AI credentials must leave AI work for the configured durable worker.
    if (DEFERRED_AI_KINDS.has(target.kind) && !aiConfiguration().configured) {
      return NextResponse.json({
        success: true,
        taskId: parsedTaskId.data,
        status: 'deferred_to_worker',
      });
    }

    // Deduplicate only when the caller supplies a per-delivery ID. Never key by
    // taskId, because retries, lease recoveries, and DLQ replays share taskId.
    const rawDeliveryId =
      request.headers.get('x-webhook-delivery-id') ||
      request.headers.get('x-idempotency-key') ||
      (typeof bodyDeliveryId === 'string' ? bodyDeliveryId : '');
    const deliveryId = rawDeliveryId.trim();
    if (deliveryId) {
      const webhookClaim = await claimWebhookDelivery(db, 'process-task', deliveryId, null);
      if (webhookClaim.duplicate) {
        return NextResponse.json({ success: true, taskId: parsedTaskId.data, status: 'duplicate' });
      }
    }

    const outcome = await claimAndExecuteTask(db, parsedTaskId.data, {
      fallbackErrorMessage: 'Task processing failed. Check server configuration and retry.',
      isTransient: (error) => error instanceof CaptureError && error.status === 502,
    });
    if (deliveryId) {
      await markWebhookProcessed(db, 'process-task', deliveryId);
    }
    if (!outcome.claimed) {
      return NextResponse.json({ success: true, taskId: parsedTaskId.data, status: 'not_claimed' });
    }
    if (outcome.status === 'failed') {
      return NextResponse.json(
        { error: outcome.message, taskId: outcome.task.id },
        { status: 422 }
      );
    }
    return NextResponse.json({ success: true, taskId: outcome.task.id, kind: outcome.task.kind });
  } catch (error) {
    console.error(
      'POST /api/webhooks/process-task failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return NextResponse.json(
      { error: 'Task could not be finalized. The queue will recover unfinished work.' },
      { status: 500 }
    );
  }
}
