import { extensionRoute, cors } from '@/lib/capture/server';
import {
  extensionResumeActor,
  resumeRequestBody,
} from '@/lib/extension-answers/candidate-context';
import { requestScreening, answerTaskStatus } from '@/lib/extension-answers/service';
import { checkRateLimit } from '@/lib/shared/rate-limit';
import { CaptureError } from '@/lib/db/admin';

function enforceRateLimit(actorId: string): void {
  const limit = checkRateLimit(`answer-drafts:${actorId}`, { windowMs: 60000, max: 30 });
  if (!limit.allowed) throw new CaptureError('Rate limit exceeded. Please wait a moment.', 429);
}

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }));
}

export async function POST(request: Request) {
  return extensionRoute(request, async () => {
    const actor = await extensionResumeActor(request);
    enforceRateLimit(actor.id);
    return requestScreening(actor, await resumeRequestBody(request));
  });
}

export async function GET(request: Request) {
  return extensionRoute(request, async () => {
    const actor = await extensionResumeActor(request);
    enforceRateLimit(actor.id);
    return answerTaskStatus(actor, new URL(request.url).searchParams.get('taskId') || '');
  });
}
