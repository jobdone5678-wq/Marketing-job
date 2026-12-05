import { randomUUID } from 'node:crypto';
import { CaptureError, checkDb, database } from '@/lib/db/admin';
import { handleTask } from '@/lib/tasks/handlers';
import type { BackgroundTask } from '@/lib/tasks/types';

export interface ClaimAndRunOptions {
  /** Optional wrapper around `handleTask` (e.g. `withAIExecutionWindow`). */
  run?: (task: BackgroundTask) => Promise<Awaited<ReturnType<typeof handleTask>>>;
  /** Default message used when an unexpected non-CaptureError is thrown. */
  fallbackErrorMessage: string;
  /** Determines whether `finish_task` marks the failure as transient. */
  isTransient?: (error: unknown) => boolean;
}

export type ClaimAndRunResult =
  | { claimed: false }
  | { claimed: true; status: 'succeeded'; task: BackgroundTask; result: Awaited<ReturnType<typeof handleTask>> }
  | { claimed: true; status: 'failed'; task: BackgroundTask; message: string; errorStatus: number };

/**
 * Atomically claims a queued background task by lease token, executes it,
 * and persists either completion (`finish_task`) or failure (`record_task_failure` + `finish_task`).
 */
export async function claimAndExecuteTask(
  db: ReturnType<typeof database>,
  taskId: string,
  options: ClaimAndRunOptions
): Promise<ClaimAndRunResult> {
  const { data: claimed, error: claimError } = await db.rpc('claim_specific_task', {
    p_task: taskId,
    p_lease: randomUUID(),
  });
  checkDb(claimError);

  const task = claimed?.[0] as BackgroundTask | undefined;
  if (!task) return { claimed: false };

  const execute = options.run ?? ((claimedTask: BackgroundTask) => handleTask(claimedTask));

  let result: Awaited<ReturnType<typeof handleTask>>;
  try {
    result = await execute(task);
  } catch (error) {
    const message =
      error instanceof CaptureError ? error.message : options.fallbackErrorMessage;
    const errorStatus = error instanceof CaptureError ? error.status : 422;

    const { error: recordError } = await db.rpc('record_task_failure', {
      p_task: task.id,
      p_lease: task.lease_token,
      p_error: message,
    });
    checkDb(recordError);

    const { error: finishError } = await db.rpc('finish_task', {
      p_task: task.id,
      p_lease: task.lease_token,
      p_result: null,
      p_error: message,
      p_transient: options.isTransient ? options.isTransient(error) : false,
    });
    checkDb(finishError);

    return { claimed: true, status: 'failed', task, message, errorStatus };
  }

  const { error: finishError } = await db.rpc('finish_task', {
    p_task: task.id,
    p_lease: task.lease_token,
    p_result: result,
    p_error: null,
    p_transient: false,
  });
  checkDb(finishError);

  return { claimed: true, status: 'succeeded', task, result };
}
