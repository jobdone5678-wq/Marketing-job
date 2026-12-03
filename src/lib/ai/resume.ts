import 'server-only';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import type { BackgroundTask } from '@/lib/tasks/types';
import { readResume, ResumeReadError } from '@/lib/resumes/validation';
import { extractResumeHybrid } from './hybrid-resume-extract';
import { taskLease } from '@/lib/tasks/repository';
import { createHash } from 'node:crypto';

export async function extractResume(task: BackgroundTask) {
  const db = database();
  const documentId = String(task.payload.documentId || '');
  const { data: document, error } = await db
    .from('candidate_documents')
    .select('*')
    .eq('id', documentId)
    .eq('task_id', task.id)
    .single();
  checkDb(error);
  if (!document || document.status === 'deleted')
    throw new CaptureError('Resume is no longer available.', 404);
  if (document.status === 'confirmed') return { documentId, alreadyConfirmed: true };
  const { data: existing, error: existingError } = await db
    .from('resume_extractions')
    .select('id')
    .eq('document_id', documentId)
    .maybeSingle();
  checkDb(existingError);
  if (existing) return { documentId, cached: true };
  await taskLease(task.id, task.lease_token);
  const { data: download, error: downloadError } = await db.storage
    .from('candidate-resumes')
    .download(document.object_path);
  if (downloadError || !download) throw new CaptureError('Private resume download failed.', 502);
  const raw = Buffer.from(await download.arrayBuffer());
  if (createHash('sha256').update(raw).digest('hex') !== document.content_hash)
    throw new CaptureError('Resume content changed. Upload again.', 409);
  let parsed: Awaited<ReturnType<typeof readResume>>;
  try {
    parsed = await readResume(raw, document.filename);
  } catch (error) {
    if (error instanceof ResumeReadError) throw new CaptureError(error.message, 422);
    throw error;
  }

  let draft;
  let model = 'local-parser';
  if (!parsed.text.trim() || parsed.needsOcr) {
    // Preserve blank draft with explicit OCR warning rather than failing task silently or fabricating facts.
    const { validateResumeExtraction } = await import('./schemas');
    const { extractResumeLocal } = await import('@/lib/resumes/local-extract');
    draft = validateResumeExtraction(extractResumeLocal(''), '');
    draft.warnings.push(
      'This PDF appears to be scanned without selectable text; extracted facts need OCR or manual entry.',
    );
  } else {
    const hybrid = await extractResumeHybrid({
      buffer: raw,
      filename: document.filename,
      fileSize: raw.length,
      rawText: parsed.text,
      links: parsed.links,
    });
    draft = hybrid.extraction;
    model = hybrid.model;
    if (hybrid.warnings.length === 0) {
      draft.warnings.push('Extracted using hybrid parser. Review all evidence before saving.');
    }
  }

  const { error: saveError } = await db.rpc('save_resume_extraction', {
    p_task: task.id,
    p_lease: task.lease_token,
    p_document: documentId,
    p_data: draft,
    p_model: model,
    p_prompt: model === 'hybrid-deterministic-ai' ? 'hybrid-v1' : 'none',
  });
  checkDb(saveError);
  return { documentId };
}
