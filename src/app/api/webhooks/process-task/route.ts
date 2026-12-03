import { NextResponse } from 'next/server';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { aiConfiguration } from '@/lib/ai/config';
import { claimAndExecuteTask } from '@/lib/tasks/run-task';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEFERRED_AI_KINDS = new Set([
  'candidate_match',
  'packet_generate',
  'resume_tailor',
  'application_answers',
]);

function getConfiguredWebhookSecrets(): string[] {
  return [
    process.env.WEBHOOK_SECRET,
    process.env.SUPABASE_WEBHOOK_SECRET,
    process.env.EMAIL_SYNC_SECRET,
  ]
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
    return NextResponse.json({ error: 'Task webhook is not configured.' }, { status: 503 });
  }
  if (!isAuthorizedWebhookRequest(request, validSecrets)) {
    return NextResponse.json({ error: 'Unauthorized webhook.' }, { status: 401 });
  }

  let targetTaskId: unknown;
  try {
    const body = await request.json();
    if (body?.table && !['background_tasks', 'candidate_documents'].includes(body.table)) {
      return NextResponse.json({ error: 'Provide a valid task identifier.' }, { status: 400 });
    }
    targetTaskId = body?.record?.task_id || body?.record?.id || body?.taskId || body?.id;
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

    const outcome = await claimAndExecuteTask(db, parsedTaskId.data, {
      fallbackErrorMessage: 'Task processing failed. Check server configuration and retry.',
      isTransient: (error) => error instanceof CaptureError && error.status === 502,
    });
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
