import { protectedRoute } from '@/lib/http/protected-route';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { aiConfiguration } from '@/lib/ai/config';
import { withAIExecutionWindow } from '@/lib/ai/execution-window';
import { handleTask } from '@/lib/tasks/handlers';
import { claimAndExecuteTask } from '@/lib/tasks/run-task';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

const PROCESSABLE_KINDS = new Set([
  'resume_extract',
  'candidate_match',
  'packet_generate',
  'resume_tailor',
  'application_answers',
]);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return protectedRoute(request, async (actor) => {
    const { id } = await context.params;
    if (!z.uuid().safeParse(id).success) throw new CaptureError('Invalid task identifier.');
    const db = database();
    const { data: allowed, error: accessError } = await db.rpc('task_actor_can_access', {
      p_actor: actor.id,
      p_task: id,
    });
    checkDb(accessError);
    if (!allowed) throw new CaptureError('Task not found.', 404);
    const { data: target, error } = await db
      .from('background_tasks')
      .select('id,actor_id,kind,status')
      .eq('id', id)
      .maybeSingle();
    checkDb(error);
    if (!target || target.actor_id !== actor.id) throw new CaptureError('Task not found.', 404);
    if (!PROCESSABLE_KINDS.has(target.kind)) {
      throw new CaptureError('This task requires the background worker.', 409);
    }
    // resume_extract uses local deterministic parsing - no AI required
    if (!aiConfiguration().configured && target.kind !== 'resume_extract') {
      return {
        taskId: id,
        status: 'waiting_for_worker',
        message:
          'AI is waiting for a configured processing worker. Ask your administrator to check the AI endpoint, model and worker settings.',
      };
    }

    const outcome = await claimAndExecuteTask(db, id, {
      run: (task) => withAIExecutionWindow(45000, () => handleTask(task)),
      fallbackErrorMessage: 'AI processing failed. Check the provider endpoint and model, then retry.',
    });
    if (!outcome.claimed) return { taskId: id, status: 'not_claimed' };
    if (outcome.status === 'failed') {
      throw new CaptureError(outcome.message, outcome.errorStatus);
    }
    return { taskId: id, status: 'succeeded' };
  });
}
