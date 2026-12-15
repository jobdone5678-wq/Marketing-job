import { protectedRoute } from '@/lib/http/protected-route';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { candidateAccess } from '@/lib/resumes/repository';
import { buildRtrMetadataTag, parseRtrMetadata, stripRtrMetadata } from '@/lib/submissions/rtr-metadata';
import { sanitizeRtrId } from '@/lib/submissions/rtr-id';
import { z } from 'zod';

const updateRtrSchema = z.object({
  rtr_status: z.enum(['received', 'signed', 'expired', 'rejected']).optional(),
  rtr_type: z.enum(['vendor_rtr', 'client_rtr', 'direct_rtr', 'w2', 'c2c', 'full_time']).optional(),
  rtr_date: z.string().optional(),
  expiration_date: z.string().nullable().optional(),
  company_name: z.string().nullable().optional(),
  job_title: z.string().nullable().optional(),
  vendor_name: z.string().nullable().optional(),
  vendor_contact_name: z.string().nullable().optional(),
  vendor_contact_email: z.string().nullable().optional(),
  vendor_contact_phone: z.string().nullable().optional(),
  hourly_rate: z.string().nullable().optional(),
  daily_rate: z.string().nullable().optional(),
  monthly_rate: z.string().nullable().optional(),
  annual_rate: z.string().nullable().optional(),
  currency: z.string().optional(),
  representation_clause: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function mergeStoredRtrMetadata(
  notes: string | null | undefined,
  rtrDocument: unknown
): Record<string, unknown> | null {
  const jsonbMeta = isPlainRecord(rtrDocument) ? rtrDocument : null;
  const notesMeta = parseRtrMetadata(notes);
  if (!jsonbMeta && !notesMeta) return null;
  return { ...(jsonbMeta || {}), ...(notesMeta || {}) };
}

interface CandidateSummary {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
}

interface SubmissionRtrFallbackRow {
  id: string;
  candidate_id: string | null;
  company_name: string | null;
  job_title: string | null;
  vendor_company: string | null;
  vendor_contact_name: string | null;
  vendor_contact_email: string | null;
  vendor_contact_phone: string | null;
  submitted_rate: string | number | null;
  notes: string | null;
  submission_date: string | null;
  rtr_document: Record<string, unknown> | null;
  candidate: CandidateSummary | null;
}

const MISSING_COLUMN_CODES = new Set(['42703', 'PGRST204']);

function isMissingColumnError(error: { code?: string } | null | undefined): boolean {
  return Boolean(error && MISSING_COLUMN_CODES.has(error.code || ''));
}

function parseSubmissionTargetId(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = value.replace(/^sub-/, '');
  return /^\d+$/.test(clean) || /^[0-9a-f-]{36}$/i.test(clean) ? clean : null;
}

const SUB_FALLBACK_WITH_DOC_COLS =
  'id, candidate_id, company_name, job_title, vendor_company, vendor_contact_name, vendor_contact_email, vendor_contact_phone, submitted_rate, notes, submission_date, rtr_document, candidate:candidates(id, full_name, email, phone)';
const SUB_FALLBACK_NOTES_COLS =
  'id, candidate_id, company_name, job_title, vendor_company, vendor_contact_name, vendor_contact_email, vendor_contact_phone, submitted_rate, notes, submission_date, candidate:candidates(id, full_name, email, phone)';

async function getOwnedCandidateIds(
  db: ReturnType<typeof database>,
  profile: Parameters<typeof candidateAccess>[0]
): Promise<string[]> {
  const email = (profile as { email?: string | null }).email;
  const [userRes, emailRes] = await Promise.all([
    db.from('candidates').select('id').eq('user_id', profile.id),
    email
      ? db.from('candidates').select('id').eq('email', email)
      : Promise.resolve({ data: null, error: null }),
  ]);
  checkDb(userRes.error);
  checkDb(emailRes.error);
  const ids = new Set<string>();
  for (const row of userRes.data || []) if (row?.id) ids.add(row.id);
  for (const row of emailRes.data || []) if (row?.id) ids.add(row.id);
  return [...ids];
}

function matchesRtrMetadataId(row: SubmissionRtrFallbackRow, targetId: string): boolean {
  const meta = parseRtrMetadata(row.notes);
  if (meta?.id === targetId) return true;
  const docId = (row.rtr_document as Record<string, unknown> | null | undefined)?.id;
  return docId === targetId;
}

async function selectSubmissionsWithSchemaFallback(
  buildQuery: (cols: string) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>,
  withDocCols: string,
  notesOnlyCols: string
): Promise<{ data: unknown; hasRtrDocumentColumn: boolean }> {
  const withDoc = await buildQuery(withDocCols);
  if (isMissingColumnError(withDoc.error)) {
    const notesOnly = await buildQuery(notesOnlyCols);
    checkDb(notesOnly.error);
    return { data: notesOnly.data, hasRtrDocumentColumn: false };
  }
  checkDb(withDoc.error);
  return { data: withDoc.data, hasRtrDocumentColumn: true };
}

async function findOwnedSubmissionFallback(
  db: ReturnType<typeof database>,
  profile: Parameters<typeof candidateAccess>[0],
  id: string
): Promise<{ sub: SubmissionRtrFallbackRow | null; hasRtrDocumentColumn: boolean }> {
  let hasRtrDocumentColumn = true;
  const cleanSubId = parseSubmissionTargetId(id);

  if (cleanSubId) {
    const res = await selectSubmissionsWithSchemaFallback(
      (cols) => db.from('job_submissions').select(cols).eq('id', cleanSubId).maybeSingle(),
      SUB_FALLBACK_WITH_DOC_COLS,
      SUB_FALLBACK_NOTES_COLS
    );
    hasRtrDocumentColumn = res.hasRtrDocumentColumn;
    if (res.data) {
      return { sub: res.data as SubmissionRtrFallbackRow, hasRtrDocumentColumn };
    }
  }

  // Metadata-only fallback: GET /api/rtr exposes rtrRef.id even when rtr_documents has no row.
  if (!id.startsWith('sub-')) {
    const ownedIds = await getOwnedCandidateIds(db, profile);
    if (ownedIds.length > 0) {
      const escapedId = id.replace(/[\\%_]/g, '\\$&');
      const notesSearch = await selectSubmissionsWithSchemaFallback(
        (cols) =>
          db
            .from('job_submissions')
            .select(cols)
            .in('candidate_id', ownedIds)
            .ilike('notes', `%${escapedId}%`)
            .limit(20),
        SUB_FALLBACK_WITH_DOC_COLS,
        SUB_FALLBACK_NOTES_COLS
      );
      hasRtrDocumentColumn = notesSearch.hasRtrDocumentColumn;
      const rows = (notesSearch.data as SubmissionRtrFallbackRow[] | null) || [];
      const fromNotes = rows.find((row) => matchesRtrMetadataId(row, id)) || null;
      if (fromNotes) {
        return { sub: fromNotes, hasRtrDocumentColumn };
      }

      if (hasRtrDocumentColumn) {
        const docQuery = db
          .from('job_submissions')
          .select(SUB_FALLBACK_WITH_DOC_COLS)
          .in('candidate_id', ownedIds);
        if (typeof (docQuery as unknown as { contains?: unknown }).contains === 'function') {
          const { data: docRows, error: docErr } = await (docQuery as unknown as {
            contains: (col: string, val: Record<string, unknown>) => {
              limit: (n: number) => PromiseLike<{
                data: SubmissionRtrFallbackRow[] | null;
                error: { message: string; code?: string } | null;
              }>;
            };
          })
            .contains('rtr_document', { id })
            .limit(5);
          if (isMissingColumnError(docErr)) {
            hasRtrDocumentColumn = false;
          } else {
            checkDb(docErr);
            const fromDoc = (docRows || []).find((row) => matchesRtrMetadataId(row, id)) || null;
            if (fromDoc) return { sub: fromDoc, hasRtrDocumentColumn };
          }
        }
      }
    }
  }

  return { sub: null, hasRtrDocumentColumn };
}

async function resolveRtrTarget(
  db: ReturnType<typeof database>,
  id: string,
  profile: Parameters<typeof candidateAccess>[0]
): Promise<{
  existingDoc: { id: string; candidate_id: string; submission_id: string | null } | null;
  targetCandidateId: string;
  targetSubId: string | null;
  prefetchedSub: SubmissionRtrFallbackRow | null;
  hasRtrDocumentColumn: boolean;
}> {
  const { data: docRow, error: docLookupError } = await db
    .from('rtr_documents')
    .select('id, candidate_id, submission_id')
    .eq('id', id)
    .maybeSingle();
  checkDb(docLookupError);

  if (docRow?.candidate_id) {
    await candidateAccess(profile, docRow.candidate_id);
    return {
      existingDoc: docRow,
      targetCandidateId: docRow.candidate_id,
      targetSubId: docRow.submission_id ?? null,
      prefetchedSub: null,
      hasRtrDocumentColumn: true,
    };
  }

  const { sub, hasRtrDocumentColumn } = await findOwnedSubmissionFallback(db, profile, id);
  if (!sub?.candidate_id) {
    throw new CaptureError('RTR document not found.', 404);
  }

  await candidateAccess(profile, sub.candidate_id);
  return {
    existingDoc: null,
    targetCandidateId: sub.candidate_id,
    targetSubId: sub.id,
    prefetchedSub: sub,
    hasRtrDocumentColumn,
  };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return protectedRoute(request, async (profile) => {
    const rawId = (await context.params).id;
    const id = sanitizeRtrId(rawId);
    const db = database();

    // 1. Check rtr_documents table
    try {
      const { data, error } = await db
        .from('rtr_documents')
        .select('*, candidate:candidates(id, full_name, email, phone)')
        .eq('id', id)
        .maybeSingle();

      if (!error && data) {
        const [, submissionRes] = await Promise.all([
          data.candidate_id ? candidateAccess(profile, data.candidate_id) : Promise.resolve(null),
          data.submission_id
            ? selectSubmissionsWithSchemaFallback(
                (cols) =>
                  db
                    .from('job_submissions')
                    .select(cols)
                    .eq('id', data.submission_id)
                    .eq('candidate_id', data.candidate_id)
                    .maybeSingle(),
                'company_name, job_title, notes, rtr_document',
                'company_name, job_title, notes'
              )
            : Promise.resolve({ data: null, hasRtrDocumentColumn: true }),
        ]);
        const submission = submissionRes?.data as
          | { company_name?: string | null; job_title?: string | null; notes?: string | null; rtr_document?: unknown }
          | null;
        const metadata = mergeStoredRtrMetadata(submission?.notes, submission?.rtr_document);
        return {
          document: {
            ...data,
            company_name: metadata?.company_name ?? submission?.company_name ?? null,
            job_title: metadata?.job_title ?? submission?.job_title ?? null,
          },
        };
      }
    } catch (err: unknown) {
      if (err instanceof CaptureError) throw err;
      // Fallback to submissions
    }

    // 2. Check submissions table (supports sub-<id>, raw submission id, and metadata-only agreement id)
    const { sub } = await findOwnedSubmissionFallback(db, profile, id);

    const parsedRtr = sub ? mergeStoredRtrMetadata(sub.notes, sub.rtr_document) : null;

    if (parsedRtr || sub) {
      if (sub?.candidate_id) {
        await candidateAccess(profile, sub.candidate_id);
      }
      const rtrRef = parsedRtr || {};
      return {
        document: {
          id: (rtrRef.id as string) || `sub-${sub?.id || id}`,
          submission_id: sub?.id || null,
          candidate_id: sub?.candidate_id || rtrRef.candidate_id || null,
          candidate: sub?.candidate || null,
          candidate_name: (rtrRef.candidate_name as string) || sub?.candidate?.full_name || null,
          filename: (rtrRef.filename as string) || 'RTR_Document.pdf',
          mime_type: (rtrRef.mime_type as string) || 'application/pdf',
          base64: (rtrRef.base64 as string) || null,
          rtr_type: (rtrRef.rtr_type as string) || 'vendor_rtr',
          rtr_status: (rtrRef.rtr_status as string) || 'received',
          rtr_date: (rtrRef.rtr_date as string) || sub?.submission_date,
          expiration_date: (rtrRef.expiration_date as string) || null,
          company_name: (rtrRef.company_name as string) || sub?.company_name,
          job_title: (rtrRef.job_title as string) || sub?.job_title,
          vendor_name: (rtrRef.vendor_name as string) || sub?.vendor_company,
          vendor_contact_name: (rtrRef.vendor_contact_name as string) || sub?.vendor_contact_name,
          vendor_contact_email:
            (rtrRef.vendor_contact_email as string) || sub?.vendor_contact_email,
          vendor_contact_phone:
            (rtrRef.vendor_contact_phone as string) || sub?.vendor_contact_phone,
          hourly_rate:
            (rtrRef.hourly_rate as string) ||
            (sub?.submitted_rate ? String(sub.submitted_rate) : null),
          daily_rate: (rtrRef.daily_rate as string) || null,
          monthly_rate: (rtrRef.monthly_rate as string) || null,
          annual_rate: (rtrRef.annual_rate as string) || null,
          currency: (rtrRef.currency as string) || 'USD',
          representation_clause: (rtrRef.representation_clause as string) || null,
          notes: (rtrRef.notes as string) || stripRtrMetadata(sub?.notes as string | null) || null,
          created_at:
            (rtrRef.created_at as string) || sub?.submission_date || new Date().toISOString(),
        },
      };
    }

    throw new CaptureError('RTR document not found.', 404);
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return protectedRoute(request, async (profile) => {
    const rawId = (await context.params).id;
    const id = sanitizeRtrId(rawId);
    const body = updateRtrSchema.parse(await request.json());
    const db = database();

    const patchEntries = Object.entries(body).filter(([, value]) => value !== undefined);
    if (patchEntries.length === 0) {
      throw new CaptureError('Provide at least one field to update.', 400);
    }
    const patchFields = Object.fromEntries(patchEntries);

    const {
      existingDoc,
      targetCandidateId,
      targetSubId,
      prefetchedSub,
      hasRtrDocumentColumn: prefetchedHasCol,
    } = await resolveRtrTarget(db, id, profile);

    let updated = false;

    const documentFields: Record<string, unknown> = { ...patchFields };
    delete documentFields.company_name;
    delete documentFields.job_title;
    delete documentFields.representation_clause;

    const subTargetId = parseSubmissionTargetId(targetSubId || id);
    let hasRtrDocumentColumn = prefetchedHasCol;
    let sub: {
      id: string;
      candidate_id?: string | null;
      notes?: string | null;
      rtr_document?: unknown;
    } | null = prefetchedSub;

    const [docUpdateRes, subReadRes] = await Promise.all([
      existingDoc && Object.keys(documentFields).length > 0
        ? db
            .from('rtr_documents')
            .update(documentFields)
            .eq('id', id)
            .eq('candidate_id', targetCandidateId)
        : Promise.resolve(null),
      !sub && subTargetId
        ? selectSubmissionsWithSchemaFallback(
            (cols) =>
              db
                .from('job_submissions')
                .select(cols)
                .eq('id', subTargetId)
                .eq('candidate_id', targetCandidateId)
                .maybeSingle(),
            'id, candidate_id, notes, rtr_document',
            'id, candidate_id, notes'
          )
        : Promise.resolve(null),
    ]);

    if (docUpdateRes) {
      checkDb(docUpdateRes.error);
      updated = true;
    }

    if (subReadRes) {
      hasRtrDocumentColumn = subReadRes.hasRtrDocumentColumn;
      sub = subReadRes.data as typeof sub;
    }

    // Preserve agreement UUID and untouched metadata across both rtr_document JSONB and notes tag.
    if (sub) {
      const storedJsonb = isPlainRecord(sub.rtr_document) ? sub.rtr_document : {};
      const storedNotesMeta = parseRtrMetadata(sub.notes as string | null) || {};
      const preservedId =
        (typeof storedNotesMeta.id === 'string' && storedNotesMeta.id.trim()) ||
        (typeof storedJsonb.id === 'string' && storedJsonb.id.trim()) ||
        existingDoc?.id ||
        (!id.startsWith('sub-') ? id : `sub-${sub.id}`);

      const merged: Record<string, unknown> = {
        ...storedJsonb,
        ...storedNotesMeta,
        ...patchFields,
        id: preservedId,
      };

      const rtrTag = buildRtrMetadataTag(merged);
      const cleanNotes = stripRtrMetadata(sub.notes as string | null);
      const updatedNotes = cleanNotes ? `${cleanNotes}\n\n${rtrTag}` : rtrTag;

      const subPatch: Record<string, unknown> = {
        notes: updatedNotes,
      };
      if (hasRtrDocumentColumn) {
        subPatch.rtr_document = merged;
      }
      if (typeof body.company_name === 'string' && body.company_name.trim()) {
        subPatch.company_name = body.company_name.trim();
      }
      if (typeof body.job_title === 'string' && body.job_title.trim()) {
        subPatch.job_title = body.job_title.trim();
      }
      if (body.vendor_name !== undefined) {
        subPatch.vendor_company = body.vendor_name || null;
      }
      if (body.vendor_contact_name !== undefined) {
        subPatch.vendor_contact_name = body.vendor_contact_name || null;
      }
      if (body.vendor_contact_email !== undefined) {
        subPatch.vendor_contact_email = body.vendor_contact_email || null;
      }
      if (body.vendor_contact_phone !== undefined) {
        subPatch.vendor_contact_phone = body.vendor_contact_phone || null;
      }
      if (body.hourly_rate !== undefined) {
        subPatch.submitted_rate = body.hourly_rate ? `$${body.hourly_rate}/hr` : null;
      }

      const subUpdate = await db
        .from('job_submissions')
        .update(subPatch)
        .eq('id', sub.id)
        .eq('candidate_id', targetCandidateId);

      if (hasRtrDocumentColumn && isMissingColumnError(subUpdate.error)) {
        delete subPatch.rtr_document;
        const legacyUpdate = await db
          .from('job_submissions')
          .update(subPatch)
          .eq('id', sub.id)
          .eq('candidate_id', targetCandidateId);
        checkDb(legacyUpdate.error);
      } else {
        checkDb(subUpdate.error);
      }
      updated = true;
    }

    if (!updated) {
      throw new CaptureError('Could not update RTR document. Record may not exist.', 404);
    }

    return { success: true, message: 'RTR document updated successfully.' };
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return protectedRoute(request, async (profile) => {
    const rawId = (await context.params).id;
    const id = sanitizeRtrId(rawId);
    const db = database();

    const { data, error } = await db.rpc('delete_rtr_agreement', {
      p_actor: profile.id,
      p_agreement_id: id,
    });

    if (error) {
      if (error.code === '42501') {
        throw new CaptureError('Candidate not found.', 404);
      }
      if (error.code === 'P0002') {
        throw new CaptureError('RTR document not found.', 404);
      }
      checkDb(error);
    }

    const result = (data as { found?: boolean } | null) || null;
    if (result && result.found === false) {
      throw new CaptureError('RTR document not found.', 404);
    }

    return { success: true, message: 'RTR document removed.' };
  });
}
