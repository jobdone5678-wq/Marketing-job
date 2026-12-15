import { protectedRoute } from '@/lib/http/protected-route';
import { invalidateUserCache } from '@/lib/db/cache';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { ownDocument } from '@/lib/resumes/repository';
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  return protectedRoute(request, async (profile) => {
    const document = await ownDocument(profile, (await context.params).id);
    const db = database();
    const [extractionResult, taskResult] = await Promise.all([
      db
        .from('resume_extractions')
        .select('data,model,created_at')
        .eq('document_id', document.id)
        .maybeSingle(),
      document.task_id
        ? db
            .from('background_tasks')
            .select('id,kind,status,error,payload,lease_until')
            .eq('id', document.task_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    checkDb(extractionResult.error);
    checkDb(taskResult.error);

    return { document, extraction: extractionResult.data, task: taskResult.data };
  });
}
export async function DELETE(request: Request, context: Context) {
  return protectedRoute(request, async (profile) => {
    const document = await ownDocument(profile, (await context.params).id);
    const db = database();
    const { error } = await db
      .from('candidate_documents')
      .update({ status: 'deleted' })
      .eq('id', document.id);
    checkDb(error);
    const { error: storageError } = await db.storage
      .from('candidate-resumes')
      .remove([document.object_path]);
    if (storageError)
      throw new CaptureError('Document disabled; storage cleanup needs an administrator.', 503);
    await invalidateUserCache(profile.id);
    return { deleted: true };
  });
}
