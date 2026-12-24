import { database, checkDb } from '@/lib/db/admin';
import { parseRtrMetadata } from '@/lib/submissions/rtr-metadata';

export type FeedCursor = { date: string; createdAt: string; id: string };
export type OutsideJobsCursor = { createdAt: string; id: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeBase64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeBase64Url(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

export function encodeCursor(cursor: FeedCursor): string {
  return encodeBase64Url({ date: cursor.date, createdAt: cursor.createdAt, id: cursor.id });
}

export function parseCursor(raw: string | null | undefined): FeedCursor | null {
  const parsed = decodeBase64Url(raw);
  if (!parsed) return null;
  const { date, createdAt, id } = parsed;
  if (
    typeof date !== 'string' ||
    !DATE_PATTERN.test(date) ||
    !isTimestamp(createdAt) ||
    typeof id !== 'string' ||
    !UUID_PATTERN.test(id)
  ) {
    return null;
  }
  return { date, createdAt, id };
}

export function encodeOutsideJobsCursor(cursor: OutsideJobsCursor): string {
  return encodeBase64Url({ createdAt: cursor.createdAt, id: cursor.id });
}

export function parseOutsideJobsCursor(raw: string | null | undefined): OutsideJobsCursor | null {
  const parsed = decodeBase64Url(raw);
  if (!parsed) return null;
  const { createdAt, id } = parsed;
  if (
    !isTimestamp(createdAt) ||
    typeof id !== 'string' ||
    !UUID_PATTERN.test(id)
  ) {
    return null;
  }
  return { createdAt, id };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || limit === null || !Number.isFinite(limit)) return 500;
  return Math.min(500, Math.max(1, Math.trunc(limit)));
}

function rpcPage(data: unknown): { items: any[]; hasMore: boolean } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as { items?: unknown; hasMore?: unknown };
  if (!Array.isArray(record.items)) return null;
  return { items: record.items, hasMore: Boolean(record.hasMore) };
}

const candidateSummaryColumns =
  'id,full_name,email,phone,visa_status,target_job_titles,primary_skills,current_city,current_state';

const submissionColumns =
  '*,candidate:candidates(id,full_name,email,phone,visa_status,target_job_titles,primary_skills,current_city,current_state)';

const outsideJobSubmissionColumns =
  'id,candidate_id,submission_id,title,company,job_url,portal_source,location,status,applied_at,employment_type,applied_resume,created_at,updated_at';

const outsideJobsFeedColumns =
  'id,candidate_id,submission_id,title,company,job_url,portal_source,location,status,applied_at,employment_type,applied_resume,created_at,updated_at,candidate:candidates(id, full_name, email, current_city)';

// Transform outside_jobs record to match JobSubmission format.
function transformOutsideJob(oj: any, candidate: any): any {
  return {
    id: oj.id,
    candidate_id: oj.candidate_id,
    candidate: candidate,
    company_name: oj.company,
    job_title: oj.title,
    job_url: oj.job_url,
    portal_source: oj.portal_source,
    job_location: oj.location,
    status: 'Applied',
    capture_status: 'submitted',
    submission_date: oj.applied_at
      ? oj.applied_at.split('T')[0]
      : new Date().toISOString().split('T')[0],
    employment_type: oj.employment_type || 'Full-time',
    vendor_company: null,
    vendor_contact_name: null,
    vendor_contact_email: null,
    vendor_contact_phone: null,
    submitted_rate: null,
    client_pay_rate: null,
    notes: null,
    applied_resume: oj.applied_resume || null,
    rtr_document: null,
    duplicate_flag: false,
    job_id: null,
    interview_time: null,
    interview_mode: null,
    interview_meeting_link: null,
    created_at: oj.created_at,
    updated_at: oj.updated_at,
    source_type: 'extension' as const,
  };
}

function enrichRtrDocument(row: any): any {
  if (!row.rtr_document) {
    row.rtr_document = parseRtrMetadata(row.notes);
  }
  return row;
}

async function fallbackSubmissionFeed(
  actor: { id: string; email: string },
  opts: { candidateId?: string | null; limit: number }
): Promise<{ items: any[]; hasMore: boolean }> {
  // Get candidate IDs owned by this actor.
  const { data: userCandidates, error: candErr } = await database()
    .from('candidates')
    .select(candidateSummaryColumns)
    .or(`user_id.eq.${actor.id},email.eq.${actor.email}`);
  checkDb(candErr);
  const candidateMap = new Map((userCandidates || []).map((c: any) => [c.id, c]));
  const ownedIds = Array.from(candidateMap.keys());

  if (ownedIds.length === 0) return { items: [], hasMore: false };

  let candidateIdFilter: string | null = null;
  if (opts.candidateId) {
    if (!ownedIds.includes(opts.candidateId)) return { items: [], hasMore: false };
    candidateIdFilter = opts.candidateId;
  }

  // 1 & 2. Fetch job_submissions and outside_jobs in parallel.
  let submissionsQuery = database()
    .from('job_submissions')
    .select(submissionColumns)
    .order('submission_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (candidateIdFilter) {
    submissionsQuery = submissionsQuery.eq('candidate_id', candidateIdFilter);
  } else {
    submissionsQuery = submissionsQuery.in('candidate_id', ownedIds);
  }

  let outsideQuery = database()
    .from('outside_jobs')
    .select(outsideJobSubmissionColumns)
    .eq('status', 'Applied')
    .order('applied_at', { ascending: false });

  if (candidateIdFilter) {
    outsideQuery = outsideQuery.eq('candidate_id', candidateIdFilter);
  } else {
    outsideQuery = outsideQuery.in('candidate_id', ownedIds);
  }

  const [
    { data: portalSubmissions, error },
    { data: outsideJobs, error: outsideError },
  ] = await Promise.all([
    submissionsQuery.limit(opts.limit),
    outsideQuery.limit(opts.limit),
  ]);
  checkDb(error);
  checkDb(outsideError);

  const enrichedPortal = (portalSubmissions || []).map((row: any) => {
    if (!row.rtr_document) {
      row.rtr_document = parseRtrMetadata(row.notes);
    }
    return row;
  });

  const submissionIds = new Set(enrichedPortal.map((row: any) => row.id));
  const enrichedOutside = (outsideJobs || [])
    .filter((oj: any) => !submissionIds.has(oj.submission_id))
    .map((oj: any) => {
      const candidate = candidateMap.get(oj.candidate_id);
      return transformOutsideJob(oj, candidate);
    });

  const allSubmissions = [...enrichedPortal, ...enrichedOutside].sort((a: any, b: any) => {
    const dateA = new Date(a.submission_date || a.created_at).getTime();
    const dateB = new Date(b.submission_date || b.created_at).getTime();
    return dateB - dateA || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  return { items: allSubmissions.slice(0, opts.limit), hasMore: false };
}

export async function listSubmissionFeed(
  actor: { id: string; email: string },
  opts: {
    candidateId?: string | null;
    limit?: number;
    cursor?: { date: string; createdAt: string; id: string } | null;
  }
): Promise<{ items: any[]; hasMore: boolean }> {
  const limit = clampLimit(opts.limit);
  try {
    const { data, error } = await database().rpc('list_candidate_submissions', {
      p_actor: actor.id,
      p_candidate_id: opts.candidateId ?? null,
      p_limit: limit,
      p_cursor_date: opts.cursor?.date ?? null,
      p_cursor_created_at: opts.cursor?.createdAt ?? null,
      p_cursor_id: opts.cursor?.id ?? null,
    });
    if (!error) {
      const page = rpcPage(data);
      if (page) {
        return { items: page.items.map(enrichRtrDocument), hasMore: page.hasMore };
      }
    }
  } catch {
    // RPC unavailable or failed; fall back to the existing queries below.
  }
  return fallbackSubmissionFeed(actor, { candidateId: opts.candidateId, limit });
}

async function fallbackOutsideJobsFeed(
  actor: { id: string; email: string },
  opts: { candidateId?: string | null; search?: string; limit: number }
): Promise<{ items: any[]; hasMore: boolean }> {
  // Resolve current ownership before including legacy captures without an owner.
  const db = database();
  const { data: candidate, error: candidateError } = await db
    .from('candidates')
    .select('id')
    .eq('user_id', actor.id)
    .maybeSingle();
  checkDb(candidateError);
  const candidateId = candidate?.id;

  let query = db
    .from('outside_jobs')
    .select(outsideJobsFeedColumns)
    .order('created_at', { ascending: false });

  query = candidateId
    ? query.or(
        `capture_owner_id.eq.${actor.id},and(capture_owner_id.is.null,candidate_id.eq.${candidateId})`
      )
    : query.eq('capture_owner_id', actor.id);

  if (opts.candidateId) {
    query = query.eq('candidate_id', opts.candidateId);
  }

  if (opts.search) {
    const term = `%${opts.search}%`;
    query = query.or(
      `company.ilike.${term},title.ilike.${term},portal_source.ilike.${term},location.ilike.${term}`
    );
  }

  if (typeof query.limit === 'function') {
    query = query.limit(opts.limit);
  }
  const { data, error } = await query;
  checkDb(error);
  return { items: data || [], hasMore: false };
}

export async function listOutsideJobsFeed(
  actor: { id: string; email: string },
  opts: {
    candidateId?: string | null;
    search?: string;
    limit?: number;
    cursor?: { createdAt: string; id: string } | null;
  }
): Promise<{ items: any[]; hasMore: boolean }> {
  const limit = clampLimit(opts.limit);
  try {
    const { data, error } = await database().rpc('list_outside_jobs', {
      p_actor: actor.id,
      p_candidate_id: opts.candidateId ?? null,
      p_search: opts.search || null,
      p_limit: limit,
      p_cursor_created_at: opts.cursor?.createdAt ?? null,
      p_cursor_id: opts.cursor?.id ?? null,
    });
    if (!error) {
      const page = rpcPage(data);
      if (page) return { items: page.items, hasMore: page.hasMore };
    }
  } catch {
    // RPC unavailable or failed; fall back to the existing query below.
  }
  return fallbackOutsideJobsFeed(actor, {
    candidateId: opts.candidateId,
    search: opts.search,
    limit,
  });
}
