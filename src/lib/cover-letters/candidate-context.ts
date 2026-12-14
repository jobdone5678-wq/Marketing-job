import { resolveCanonicalCandidateRecord } from '../candidate/context-resolver';
import { listExperienceBank } from '../candidate/experience';
import { cached as cachedValue, CACHE_KEYS } from '../db/cache';
import { sanitizeAttachmentFilename } from '../email-confirmations/mime';
import {
  CoverLetterError,
  MAX_COVER_LETTER_ATTACHMENT_BYTES,
  type CandidateTruthContext,
  type CoverLetterDbClient,
  type OriginalResumeAttachment,
} from './types';

const AVAILABLE_DOCUMENT_STATUSES = ['confirmed', 'review', 'processing', 'queued'];

async function getDb(db?: CoverLetterDbClient): Promise<CoverLetterDbClient> {
  if (db) return db;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as CoverLetterDbClient;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function splitSkillList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[,;\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function formatPeriod(p?: { year?: number | null; month?: number | null } | null): string | null {
  if (!p?.year) return null;
  if (p.month != null && Number.isFinite(p.month)) {
    return `${p.year}-${String(p.month).padStart(2, '0')}`;
  }
  return String(p.year);
}

export async function assembleCandidateTruthContext(
  ownerId: string,
  injectedDb?: CoverLetterDbClient,
): Promise<CandidateTruthContext> {
  return cachedValue(
    CACHE_KEYS.coverLetterTruth(ownerId),
    () => loadCandidateTruthContextUncached(ownerId, injectedDb),
    { ttlSeconds: 60, db: injectedDb },
  );
}

async function loadCandidateTruthContextUncached(
  ownerId: string,
  injectedDb?: CoverLetterDbClient,
): Promise<CandidateTruthContext> {
  const db = await getDb(injectedDb);

  const [candidateRes, profileRes, userProfileRes, experienceBank] = await Promise.all([
    db
      .from('candidates')
      .select('*')
      .eq('user_id', ownerId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from('profiles')
      .select('full_name, email, phone, contacts, candidate_contacts')
      .eq('id', ownerId)
      .maybeSingle(),
    db
      .from('user_profiles')
      .select('specializations, skills, seniorities, job_languages, location_preferences')
      .eq('user_id', ownerId)
      .maybeSingle(),
    listExperienceBank(ownerId, { db, tailorableOnly: true }).catch(() => ({
      employments: [],
      atoms: [],
    })),
  ]);

  const rawCandidate = (candidateRes?.data as Record<string, unknown> | null) ?? {};
  const profileFallback = (profileRes?.data as Record<string, unknown> | null) ?? null;
  const userProfileFallback = (userProfileRes?.data as Record<string, unknown> | null) ?? null;

  const canonical = resolveCanonicalCandidateRecord(rawCandidate, profileFallback);
  const facts =
    canonical.confirmed_facts && typeof canonical.confirmed_facts === 'object'
      ? (canonical.confirmed_facts as Record<string, unknown>)
      : {};

  const clearedSet = new Set<string>(
    Array.isArray(facts.explicitlyClearedFields)
      ? facts.explicitlyClearedFields.map((item: unknown) => String(item))
      : [],
  );

  const candidateName = asNonEmptyString(canonical.full_name);
  const email = asNonEmptyString(canonical.email);
  const phone = asNonEmptyString(canonical.phone);
  const location =
    asNonEmptyString(canonical.current_city) ||
    asNonEmptyString(canonical.location) ||
    asNonEmptyString(facts.location) ||
    null;
  const linkedinUrl = asNonEmptyString(canonical.linkedin_url);
  const portfolioUrl =
    asNonEmptyString(canonical.portfolio_url) ||
    asNonEmptyString(facts.portfolio_url) ||
    asNonEmptyString(facts.website);
  const summary = clearedSet.has('summary')
    ? null
    : asNonEmptyString(facts.summary) || asNonEmptyString(canonical.summary);

  const skillSources = clearedSet.has('skills')
    ? []
    : [
        ...splitSkillList(facts.skills),
        ...splitSkillList(canonical.primary_skills),
        ...splitSkillList(canonical.secondary_skills),
        ...splitSkillList(userProfileFallback?.skills),
        ...experienceBank.atoms.flatMap((atom) => atom.skills || []),
      ];
  const skills = dedupeStrings(skillSources).slice(0, 60);

  const employments: CandidateTruthContext['employments'] = [];
  const bankProjects: CandidateTruthContext['projects'] = [];

  if (!clearedSet.has('workHistory')) {
    if (experienceBank.employments.length > 0) {
      for (const emp of experienceBank.employments) {
        const empAtoms = experienceBank.atoms
          .filter((atom) => atom.employment_id === emp.id)
          .map((atom) => atom.claim.trim())
          .filter(Boolean);
        if (emp.kind === 'project') {
          const projectName = emp.name || emp.company || emp.role;
          if (projectName) {
            bankProjects.push({
              name: projectName,
              description: emp.summary || empAtoms[0] || null,
              skills: Array.isArray(emp.stack) ? emp.stack : [],
            });
          }
          continue;
        }
        if (!emp.company && !emp.role) continue;
        employments.push({
          employer: emp.company || 'Employer',
          role: emp.role || 'Role',
          location: emp.location || null,
          start: formatPeriod(emp.start),
          end: emp.current ? 'Present' : formatPeriod(emp.end),
          current: Boolean(emp.current),
          summary: emp.summary || null,
          highlights: empAtoms.slice(0, 6),
        });
      }
    }

    if (employments.length === 0 && Array.isArray(canonical.employment_history)) {
      for (const rawItem of canonical.employment_history) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const employer = asNonEmptyString(item.employer) || asNonEmptyString(item.company);
        const role = asNonEmptyString(item.title) || asNonEmptyString(item.role);
        if (!employer && !role) continue;
        const highlights = Array.isArray(item.highlights)
          ? item.highlights.map((h: unknown) => String(h).trim()).filter(Boolean)
          : [];
        employments.push({
          employer: employer || 'Employer',
          role: role || 'Role',
          location: asNonEmptyString(item.location),
          start: asNonEmptyString(item.start),
          end: item.current ? 'Present' : asNonEmptyString(item.end),
          current: Boolean(item.current),
          summary: asNonEmptyString(item.description) || asNonEmptyString(item.summary),
          highlights: highlights.slice(0, 6),
        });
      }
    }
  }

  const standaloneHighlights = !clearedSet.has('workHistory')
    ? experienceBank.atoms
        .filter((atom) => !atom.employment_id && atom.claim.trim())
        .map((atom) => atom.claim.trim())
    : [];

  const projects: CandidateTruthContext['projects'] = [...bankProjects];
  if (Array.isArray(facts.projects)) {
    for (const rawProj of facts.projects) {
      if (!rawProj || typeof rawProj !== 'object') continue;
      const proj = rawProj as Record<string, unknown>;
      const name = asNonEmptyString(proj.name) || asNonEmptyString(proj.title);
      if (!name) continue;
      projects.push({
        name,
        description: asNonEmptyString(proj.description) || asNonEmptyString(proj.summary),
        skills: splitSkillList(proj.skills),
      });
    }
  }

  const education: CandidateTruthContext['education'] = [];
  if (!clearedSet.has('education')) {
    if (Array.isArray(canonical.education_history)) {
      for (const rawEd of canonical.education_history) {
        if (!rawEd || typeof rawEd !== 'object') continue;
        const ed = rawEd as Record<string, unknown>;
        const institution =
          asNonEmptyString(ed.institution) ||
          asNonEmptyString(ed.school) ||
          asNonEmptyString(ed.university);
        if (!institution) continue;
        education.push({
          institution,
          degree: asNonEmptyString(ed.degree),
          field: asNonEmptyString(ed.field) || asNonEmptyString(ed.major),
          year: asNonEmptyString(ed.year) || asNonEmptyString(ed.end),
        });
      }
    } else if (asNonEmptyString(canonical.university_name)) {
      education.push({
        institution: asNonEmptyString(canonical.university_name)!,
        degree: asNonEmptyString(canonical.highest_qualification),
        field: null,
        year: canonical.graduation_year ? String(canonical.graduation_year) : null,
      });
    }
  }

  const certifications = dedupeStrings([
    ...splitSkillList(facts.certifications),
    ...splitSkillList(canonical.certifications),
  ]).slice(0, 20);

  const rawResumeText =
    asNonEmptyString(facts.raw_text) || asNonEmptyString(facts.resume_text) || null;
  const resumeTextExcerpt = rawResumeText
    ? rawResumeText.slice(0, 4000)
    : standaloneHighlights.length > 0
      ? standaloneHighlights.join('\n').slice(0, 4000)
      : null;

  const hasProfileData = Boolean(
    employments.length > 0 ||
      skills.length > 0 ||
      projects.length > 0 ||
      education.length > 0 ||
      certifications.length > 0 ||
      summary ||
      resumeTextExcerpt,
  );

  return {
    candidateName,
    email,
    phone,
    location,
    linkedinUrl,
    portfolioUrl,
    summary,
    skills,
    employments: employments.slice(0, 12),
    projects: projects.slice(0, 8),
    education: education.slice(0, 6),
    certifications,
    resumeTextExcerpt,
    hasProfileData,
  };
}

export interface ResumeResolutionResult {
  hasOriginalFile: boolean;
  documentId: string | null;
  filename: string | null;
  rawFilename?: string | null;
  sizeBytes: number | null;
  oversized: boolean;
  attachment: OriginalResumeAttachment | null;
  warning: string | null;
}

function hasPdfHeader(raw: Buffer): boolean {
  return raw.subarray(0, 1024).indexOf(Buffer.from('%PDF-')) >= 0;
}

function detectSupportedFormat(
  filename: string,
  bytes?: Buffer,
): 'application/pdf' | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' | null {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.pdf')) {
    if (bytes && !hasPdfHeader(bytes)) return null;
    return 'application/pdf';
  }
  if (lower.endsWith('.docx')) {
    if (bytes && bytes.subarray(0, 4).toString('hex') !== '504b0304') return null;
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return null;
}

interface CandidateDocumentRow {
  id: string;
  filename: string;
  object_path: string;
  status: string;
}

export async function resolveCandidateOriginalResume(
  ownerId: string,
  candidateName: string | null,
  options?: { db?: CoverLetterDbClient; includeBytes?: boolean },
): Promise<ResumeResolutionResult> {
  const includeBytes = options?.includeBytes ?? true;

  if (!includeBytes) {
    const rawMeta = await cachedValue(
      CACHE_KEYS.coverLetterResumeMeta(ownerId),
      () => loadCandidateOriginalResumeUncached(ownerId, null, { db: options?.db, includeBytes: false }),
      { ttlSeconds: 45, db: options?.db },
    );
    if (!rawMeta.hasOriginalFile || !rawMeta.rawFilename) {
      return rawMeta;
    }
    return {
      ...rawMeta,
      filename: sanitizeAttachmentFilename(candidateName, rawMeta.rawFilename),
    };
  }

  return loadCandidateOriginalResumeUncached(ownerId, candidateName, options);
}

async function loadCandidateOriginalResumeUncached(
  ownerId: string,
  candidateName: string | null,
  options?: { db?: CoverLetterDbClient; includeBytes?: boolean },
): Promise<ResumeResolutionResult> {
  const db = await getDb(options?.db);
  const includeBytes = options?.includeBytes ?? true;

  const candidatesRes = (await db
    .from('candidates')
    .select('id, confirmed_facts')
    .or(`user_id.eq.${ownerId},created_by.eq.${ownerId}`)) as unknown as {
    data: Array<{ id?: string; confirmed_facts?: Record<string, unknown> }> | null;
  };

  const candidateRows = Array.isArray(candidatesRes?.data) ? candidatesRes.data : [];
  const candidateIds = candidateRows
    .map((c) => c.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const preferredDocId = candidateRows
    .map((c) =>
      c?.confirmed_facts && typeof c.confirmed_facts === 'object'
        ? c.confirmed_facts.resumeDocumentId
        : null,
    )
    .find((id): id is string => typeof id === 'string' && id.length > 0);

  const unlinked = `and(owner_id.eq.${ownerId},candidate_id.is.null)`;
  const accessFilter = candidateIds.length
    ? `${unlinked},candidate_id.in.(${candidateIds.join(',')})`
    : unlinked;

  const docsRes = (await db
    .from('candidate_documents')
    .select('id, filename, object_path, status, created_at')
    .or(accessFilter)
    .in('status', AVAILABLE_DOCUMENT_STATUSES)
    .order('created_at', { ascending: false })
    .limit(10)) as unknown as { data: CandidateDocumentRow[] | null; error: unknown };

  const docs = docsRes?.data;
  if (docsRes?.error || !Array.isArray(docs) || docs.length === 0) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes: null,
      oversized: false,
      attachment: null,
      warning: null,
    };
  }

  const supportedDocs = docs.filter(
    (doc) => typeof doc?.filename === 'string' && detectSupportedFormat(doc.filename) !== null,
  );
  const chosen =
    (preferredDocId ? supportedDocs.find((doc) => doc.id === preferredDocId) : undefined) ||
    supportedDocs.find((doc) => doc.status === 'confirmed') ||
    supportedDocs[0];

  if (!chosen) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes: null,
      oversized: false,
      attachment: null,
      warning: null,
    };
  }

  const sanitizedName = sanitizeAttachmentFilename(candidateName, chosen.filename);

  if (!chosen.object_path) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes: null,
      oversized: false,
      attachment: null,
      warning: 'Stored resume file path is unavailable.',
    };
  }

  const storage = db.storage.from('candidate-resumes');

  // Metadata-only path. The readiness check runs every time the cover-letter
  // modal opens; downloading the whole resume just to read its size made that
  // 2-5s. Ask Storage for the object info instead.
  if (!includeBytes) {
    let sizeBytes: number | null = null;
    if (typeof storage.info === 'function') {
      try {
        const { data, error } = await storage.info(chosen.object_path);
        if (error || !data) {
          return {
            hasOriginalFile: false,
            documentId: null,
            filename: null,
            sizeBytes: null,
            oversized: false,
            attachment: null,
            warning:
              'Your stored original resume file could not be retrieved from storage. Upload a fresh PDF or DOCX, or save this draft without an attachment.',
          };
        }
        const raw = data.size ?? data.contentLength;
        sizeBytes = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      } catch {
        return {
          hasOriginalFile: false,
          documentId: null,
          filename: null,
          sizeBytes: null,
          oversized: false,
          attachment: null,
          warning:
            'Your stored original resume file could not be retrieved from storage. Upload a fresh PDF or DOCX, or save this draft without an attachment.',
        };
      }
    }

    if (sizeBytes === 0) {
      return {
        hasOriginalFile: false,
        documentId: null,
        filename: null,
        sizeBytes: 0,
        oversized: false,
        attachment: null,
        warning: 'Your stored original resume file is empty and was not attached.',
      };
    }

    const oversized =
      sizeBytes !== null && sizeBytes > MAX_COVER_LETTER_ATTACHMENT_BYTES;
    return {
      hasOriginalFile: true,
      documentId: chosen.id,
      filename: sanitizedName,
      rawFilename: chosen.filename,
      sizeBytes,
      oversized,
      attachment: null,
      warning: oversized
        ? `Your resume (${(sizeBytes! / (1024 * 1024)).toFixed(1)} MB) exceeds the 18 MB attachment cap.`
        : null,
    };
  }

  const { data: fileBlob, error: downloadError } = await storage.download(chosen.object_path);

  if (downloadError || !fileBlob) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes: null,
      oversized: false,
      attachment: null,
      warning:
        'Your stored original resume file could not be retrieved from storage. Upload a fresh PDF or DOCX, or save this draft without an attachment.',
    };
  }

  const bytes = Buffer.from(await fileBlob.arrayBuffer());
  const sizeBytes = bytes.length;

  if (sizeBytes === 0) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes: 0,
      oversized: false,
      attachment: null,
      warning: 'Your stored original resume file is empty and was not attached.',
    };
  }

  const mimeType = detectSupportedFormat(chosen.filename, bytes);
  if (!mimeType) {
    return {
      hasOriginalFile: false,
      documentId: null,
      filename: null,
      sizeBytes,
      oversized: false,
      attachment: null,
      warning: 'Your stored resume file is not a valid PDF or DOCX and was not attached.',
    };
  }

  const oversized = sizeBytes > MAX_COVER_LETTER_ATTACHMENT_BYTES;
  if (oversized) {
    throw new CoverLetterError(
      `Your resume (${(sizeBytes / (1024 * 1024)).toFixed(1)} MB) exceeds Gmail's ~18 MB raw attachment limit. Upload a smaller PDF or DOCX resume to attach it.`,
      413,
      'RESUME_TOO_LARGE',
    );
  }

  return {
    hasOriginalFile: true,
    documentId: chosen.id,
    filename: sanitizedName,
    rawFilename: chosen.filename,
    sizeBytes,
    oversized: false,
    attachment: {
      documentId: chosen.id,
      rawFilename: chosen.filename,
      attachmentFilename: sanitizedName,
      mimeType,
      bytes,
      sizeBytes,
    },
    warning: null,
  };
}
