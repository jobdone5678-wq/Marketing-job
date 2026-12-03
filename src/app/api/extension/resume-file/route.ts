import { extensionRoute, extensionProfile, cors } from '@/lib/capture/server';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { z } from 'zod';
import type { Candidate } from '@/types/database';

export async function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }));
}

export async function GET(request: Request) {
  const response = await extensionRoute(request, async () => {
    const profile = await extensionProfile(request);
    const params = new URL(request.url).searchParams;
    const candidateId = params.get('candidateId');
    if (!candidateId) throw new CaptureError('candidateId is required', 400);
    z.uuid().parse(candidateId);

    const db = database();
    // 1. Verify candidate exists & fetch complete profile details
    const { data: candidateData, error: cErr } = await db
      .from('candidates')
      .select('*')
      .eq('id', candidateId)
      .eq('user_id', profile.id)
      .maybeSingle();
    checkDb(cErr);
    if (!candidateData) throw new CaptureError('Candidate not found', 404);

    const candidate = candidateData as Candidate;
    const confirmed = (candidate.confirmed_facts || {}) as Record<string, any>;

    // Only documents linked to this candidate are eligible for automatic attachment.
    const { data: linked, error: linkedError } = await db
      .from('candidate_documents')
      .select('id, filename, object_path, content_hash, status, created_at')
      .eq('candidate_id', candidateId)
      .in('status', ['confirmed', 'review'])
      .order('created_at', { ascending: false })
      .limit(5);
    checkDb(linkedError);

    const doc = [...(linked || [])].sort((a, b) => Number(b.status === 'confirmed') - Number(a.status === 'confirmed'))[0];
    if (doc?.object_path) {
      const { data: download, error: downloadError } = await db.storage
        .from('candidate-resumes')
        .download(doc.object_path);

      if (!downloadError && download) {
        const buffer = Buffer.from(await download.arrayBuffer());
        const base64 = buffer.toString('base64');
        const mimeType = /\.docx$/i.test(doc.filename)
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf';
        return {
          documentId: doc.id,
          filename: doc.filename,
          mimeType,
          base64,
          candidateName: candidate.full_name,
          source: 'upload',
        };
      }
    }

    // Fallback 1: check V1 profiles.resume_object_key in the private 'resumes' bucket
    const { data: v1Profile } = await db
      .from('profiles')
      .select('resume_object_key')
      .eq('id', profile.id)
      .maybeSingle();
    if (v1Profile?.resume_object_key) {
      const { data: v1Download, error: v1Err } = await db.storage
        .from('resumes')
        .download(v1Profile.resume_object_key);
      if (!v1Err && v1Download) {
        const buffer = Buffer.from(await v1Download.arrayBuffer());
        const isDocx = buffer.subarray(0, 4).toString('hex') === '504b0304';
        return {
          filename: `${(candidate.full_name || 'Candidate').replace(/[^a-zA-Z0-9]/g, '_')}_Resume.${isDocx ? 'docx' : 'pdf'}`,
          mimeType: isDocx
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'application/pdf',
          base64: buffer.toString('base64'),
          candidateName: candidate.full_name,
          source: 'upload',
        };
      }
    }

    // Fallback 2: check resume_url
    if (candidate.resume_url) {
      if (candidate.resume_url.startsWith('data:')) {
        const matches = candidate.resume_url.match(/^data:([^;]+);base64,(.+)$/);
        if (matches) {
          const extension =
            matches[1].toLowerCase() ===
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
              ? 'docx'
              : 'pdf';
          return {
            filename: `${(candidate.full_name || 'Candidate').replace(/[^a-zA-Z0-9]/g, '_')}_Resume.${extension}`,
            mimeType: matches[1] || 'application/pdf',
            base64: matches[2],
            candidateName: candidate.full_name,
            source: 'upload',
          };
        }
      }
    }

    if (doc?.object_path) {
      throw new CaptureError('The uploaded resume could not be downloaded.', 502);
    }
    throw new CaptureError('No uploaded resume found for candidate.', 404);
  });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
