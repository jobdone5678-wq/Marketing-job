import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { hasPdfHeader, MAX_RESUME_BYTES } from './validation';

type UploadCandidate = { id: string; version?: number | null };

export async function resumeUploadForm(request: Request) {
  if (Number(request.headers.get('content-length') || 0) > 11 * 1024 * 1024) {
    throw new CaptureError('Resume must be at most 10 MiB.', 413);
  }
  const form = await request.formData().catch(() => {
    throw new CaptureError('Upload a PDF or DOCX as a form attachment.');
  });
  if (form.get('consent') !== 'true') {
    throw new CaptureError('Confirm your consent to resume processing.');
  }
  return form;
}

export async function storeCandidateResumeBytes(params: {
  ownerId: string;
  raw: Buffer;
  filename: string;
  candidate?: UploadCandidate | null;
  enqueueTask?: boolean;
}): Promise<{
  documentId: string;
  taskId: string | null;
  contentHash: string;
  objectPath: string;
  deduplicated: boolean;
}> {
  if (!params.raw.length || params.raw.length > MAX_RESUME_BYTES) {
    throw new CaptureError('Upload a PDF or DOCX of at most 10 MiB.');
  }
  const filename = params.filename.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(-160);
  const pdf = /\.pdf$/i.test(filename) && hasPdfHeader(params.raw);
  const docx = /\.docx$/i.test(filename) && params.raw.subarray(0, 4).toString('hex') === '504b0304';
  if (!pdf && !docx) throw new CaptureError('Upload a valid PDF or DOCX.');

  const contentHash = createHash('sha256').update(params.raw).digest('hex');
  const db = database();

  // A parse result must identify a draft so deleting it cannot remove an existing confirmed file.
  const matchingDocuments = db
    .from('candidate_documents')
    .select('id, object_path, task_id, status')
    .eq('owner_id', params.ownerId)
    .eq('content_hash', contentHash)
    .neq('status', 'deleted');
  if (params.enqueueTask === false) matchingDocuments.eq('status', 'review');
  const { data: existingDoc, error: existingErr } = await matchingDocuments
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  checkDb(existingErr);

  if (existingDoc?.id) {
    return {
      documentId: existingDoc.id,
      taskId: existingDoc.task_id ?? null,
      contentHash,
      objectPath: existingDoc.object_path,
      deduplicated: true,
    };
  }

  const documentId = randomUUID();
  const path = `${params.ownerId}/${documentId}/${filename}`;
  const { error: uploadError } = await db.storage.from('candidate-resumes').upload(path, params.raw, {
    contentType: pdf
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    upsert: false,
  });
  if (uploadError) {
    throw new CaptureError('Private resume upload failed. Check storage setup and retry.', 503);
  }

  try {
    if (params.enqueueTask === false) {
      const { error: insertErr } = await db.from('candidate_documents').insert({
        id: documentId,
        owner_id: params.ownerId,
        candidate_id: params.candidate?.id ?? null,
        candidate_version: params.candidate?.version ?? null,
        object_path: path,
        filename,
        content_hash: contentHash,
        consent_at: new Date().toISOString(),
        status: 'review',
      });
      checkDb(insertErr);
      return { documentId, taskId: null, contentHash, objectPath: path, deduplicated: false };
    }

    const { data: taskId, error } = await db.rpc('register_resume', {
      p_actor: params.ownerId,
      p_document: documentId,
      p_candidate: params.candidate?.id ?? null,
      p_expected: params.candidate?.version ?? null,
      p_path: path,
      p_filename: filename,
      p_hash: contentHash,
    });
    checkDb(error);
    return { documentId, taskId: taskId ?? null, contentHash, objectPath: path, deduplicated: false };
  } catch (error) {
    await db.storage.from('candidate-resumes').remove([path]);
    throw error;
  }
}

export async function uploadResume(
  ownerId: string,
  file: FormDataEntryValue | null,
  candidate: UploadCandidate | null
) {
  if (!(file instanceof File) || !file.size || file.size > 10 * 1024 * 1024) {
    throw new CaptureError('Upload a PDF or DOCX of at most 10 MiB.');
  }
  const raw = Buffer.from(await file.arrayBuffer());
  const stored = await storeCandidateResumeBytes({
    ownerId,
    raw,
    filename: file.name,
    candidate,
    enqueueTask: true,
  });
  return {
    documentId: stored.documentId,
    taskId: stored.taskId,
    contentHash: stored.contentHash,
    deduplicated: stored.deduplicated,
  };
}
