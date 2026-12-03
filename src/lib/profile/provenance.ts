import type {
  CandidateProfileState,
  FieldProvenanceEntry,
  ResumeConflict,
} from './types';

function isNonEmpty(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'boolean') return true;
  if (typeof val === 'number') return Number.isFinite(val);
  return true;
}

function stableSerialize(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim().toLowerCase();
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (Array.isArray(val)) return JSON.stringify(val);
  return JSON.stringify(val);
}

const TRACKED_PATHS: Array<{
  path: string;
  label: string;
  read: (p: CandidateProfileState) => unknown;
  write: (p: CandidateProfileState, val: unknown) => CandidateProfileState;
}> = [
  {
    path: 'contacts.fullName',
    label: 'Full Name',
    read: (p) => p.contacts.fullName,
    write: (p, v) => ({ ...p, contacts: { ...p.contacts, fullName: String(v ?? '') } }),
  },
  {
    path: 'contacts.email',
    label: 'Email',
    read: (p) => p.contacts.email,
    write: (p, v) => ({ ...p, contacts: { ...p.contacts, email: String(v ?? '') } }),
  },
  {
    path: 'contacts.phone',
    label: 'Phone',
    read: (p) => p.contacts.phone,
    write: (p, v) => ({ ...p, contacts: { ...p.contacts, phone: String(v ?? '') } }),
  },
  {
    path: 'contacts.location',
    label: 'Location',
    read: (p) => p.contacts.location,
    write: (p, v) => ({ ...p, contacts: { ...p.contacts, location: String(v ?? '') } }),
  },
  {
    path: 'contacts.links',
    label: 'Links',
    read: (p) => p.contacts.links,
    write: (p, v) => ({ ...p, contacts: { ...p.contacts, links: Array.isArray(v) ? (v as string[]) : [] } }),
  },
  {
    path: 'headline',
    label: 'Headline',
    read: (p) => p.headline,
    write: (p, v) => ({ ...p, headline: String(v ?? '') }),
  },
  {
    path: 'summary',
    label: 'Summary',
    read: (p) => p.summary,
    write: (p, v) => ({ ...p, summary: String(v ?? '') }),
  },
  {
    path: 'location.whereBased',
    label: 'Base City',
    read: (p) => p.location.whereBased,
    write: (p, v) => ({ ...p, location: { ...p.location, whereBased: String(v ?? '') } }),
  },
  {
    path: 'location.timezone',
    label: 'Timezone',
    read: (p) => p.location.timezone,
    write: (p, v) => ({ ...p, location: { ...p.location, timezone: String(v ?? '') } }),
  },
  {
    path: 'location.workFormat',
    label: 'Work Format',
    read: (p) => p.location.workFormat,
    write: (p, v) => ({
      ...p,
      location: { ...p.location, workFormat: Array.isArray(v) ? (v as string[]) : [] },
    }),
  },
  {
    path: 'location.openToRelocation',
    label: 'Open to Relocation',
    read: (p) => p.location.openToRelocation,
    write: (p, v) => ({
      ...p,
      location: { ...p.location, openToRelocation: typeof v === 'boolean' ? v : null },
    }),
  },
  {
    path: 'skills',
    label: 'Skills',
    read: (p) => p.skills,
    write: (p, v) => ({ ...p, skills: Array.isArray(v) ? (v as string[]) : [] }),
  },
  {
    path: 'workHistory',
    label: 'Work History',
    read: (p) => p.workHistory,
    write: (p, v) => ({ ...p, workHistory: Array.isArray(v) ? (v as CandidateProfileState['workHistory']) : [] }),
  },
  {
    path: 'education',
    label: 'Education',
    read: (p) => p.education,
    write: (p, v) => ({ ...p, education: Array.isArray(v) ? (v as CandidateProfileState['education']) : [] }),
  },
  {
    path: 'projects',
    label: 'Projects',
    read: (p) => p.projects,
    write: (p, v) => ({ ...p, projects: Array.isArray(v) ? (v as CandidateProfileState['projects']) : [] }),
  },
  {
    path: 'languages',
    label: 'Languages',
    read: (p) => p.languages,
    write: (p, v) => ({ ...p, languages: Array.isArray(v) ? (v as string[]) : [] }),
  },
  {
    path: 'certifications',
    label: 'Certifications',
    read: (p) => p.certifications,
    write: (p, v) => ({ ...p, certifications: Array.isArray(v) ? (v as string[]) : [] }),
  },
  {
    path: 'roles',
    label: 'Target Roles',
    read: (p) => p.roles,
    write: (p, v) => ({ ...p, roles: Array.isArray(v) ? (v as string[]) : [] }),
  },
  {
    path: 'seniorities',
    label: 'Seniorities',
    read: (p) => p.seniorities,
    write: (p, v) => ({ ...p, seniorities: Array.isArray(v) ? (v as string[]) : [] }),
  },
  {
    path: 'screeningAnswers.notice_period_days',
    label: 'Notice Period',
    read: (p) => p.screeningAnswers.notice_period_days,
    write: (p, v) => ({
      ...p,
      screeningAnswers: { ...p.screeningAnswers, notice_period_days: String(v ?? '') },
    }),
  },
  {
    path: 'screeningAnswers.desired_salary_amount',
    label: 'Expected Salary',
    read: (p) => p.screeningAnswers.desired_salary_amount,
    write: (p, v) => ({
      ...p,
      screeningAnswers: { ...p.screeningAnswers, desired_salary_amount: String(v ?? '') },
    }),
  },
];

/**
 * Merges a newly parsed resume into the existing candidate profile without overwriting
 * manually confirmed or explicitly cleared fields, recording conflicting resume values
 * in `pendingConflicts` for explicit candidate review.
 */
export function mergeResumeExtractionWithProvenance(
  prev: CandidateProfileState,
  parsed: CandidateProfileState,
  options?: {
    documentId?: string | null;
    incomingProvenance?: Record<string, FieldProvenanceEntry>;
  },
): CandidateProfileState {
  const now = new Date().toISOString();
  const prevProv: Record<string, FieldProvenanceEntry> = { ...(prev.fieldProvenance ?? {}) };
  const clearedSet = new Set<string>(prev.explicitlyClearedFields ?? []);
  const conflicts: ResumeConflict[] = [];
  let next: CandidateProfileState = {
    ...prev,
    cv: parsed.cv,
  };

  for (const field of TRACKED_PATHS) {
    const existingVal = field.read(prev);
    const incomingVal = field.read(parsed);
    const existingProv = prevProv[field.path];
    const incomingEntry = options?.incomingProvenance?.[field.path];

    const isProtected =
      clearedSet.has(field.path) ||
      existingProv?.confirmationStatus === 'cleared' ||
      existingProv?.source === 'manual' ||
      existingProv?.source === 'screening_pref' ||
      (existingProv?.confirmationStatus === 'confirmed' && isNonEmpty(existingVal)) ||
      (field.path !== 'location.openToRelocation' && isNonEmpty(existingVal));

    if (!isNonEmpty(incomingVal)) {
      continue;
    }

    if (isProtected) {
      if (stableSerialize(existingVal) !== stableSerialize(incomingVal)) {
        conflicts.push({
          field: field.path,
          label: field.label,
          currentValue: existingVal,
          incomingValue: incomingVal,
          ...(options?.documentId ? { documentId: options.documentId } : {}),
          ...(incomingEntry?.evidence ? { evidence: incomingEntry.evidence } : {}),
        });
      }
      continue;
    }

    next = field.write(next, incomingVal);
    clearedSet.delete(field.path);
    prevProv[field.path] = {
      source: 'resume_draft',
      ...(options?.documentId ? { documentId: options.documentId } : {}),
      ...(incomingEntry?.evidence ? { evidence: incomingEntry.evidence } : {}),
      ...(incomingEntry?.confidence !== undefined ? { confidence: incomingEntry.confidence } : {}),
      confirmationStatus: 'draft',
      updatedAt: now,
    };
  }

  return {
    ...next,
    fieldProvenance: prevProv,
    explicitlyClearedFields: Array.from(clearedSet),
    pendingConflicts: conflicts,
  };
}

/**
 * Records manual edits and explicit clears across tracked profile fields when saving.
 */
export function trackManualProfileEdits(
  prev: CandidateProfileState,
  next: CandidateProfileState,
): CandidateProfileState {
  const now = new Date().toISOString();
  const nextProv: Record<string, FieldProvenanceEntry> = { ...(next.fieldProvenance ?? prev.fieldProvenance ?? {}) };
  const cleared = new Set<string>(next.explicitlyClearedFields ?? prev.explicitlyClearedFields ?? []);

  for (const field of TRACKED_PATHS) {
    const prevVal = field.read(prev);
    const nextVal = field.read(next);
    if (stableSerialize(prevVal) === stableSerialize(nextVal)) continue;

    if (!isNonEmpty(nextVal)) {
      cleared.add(field.path);
      nextProv[field.path] = {
        source: 'manual',
        confirmationStatus: 'cleared',
        updatedAt: now,
      };
    } else {
      cleared.delete(field.path);
      nextProv[field.path] = {
        source: 'manual',
        confirmationStatus: 'confirmed',
        updatedAt: now,
      };
    }
  }

  return {
    ...next,
    fieldProvenance: nextProv,
    explicitlyClearedFields: Array.from(cleared),
  };
}

/**
 * Resolves a pending replacement-resume conflict by either keeping the current
 * confirmed value or accepting the incoming value from the uploaded resume.
 */
export function resolveResumeConflict(
  profile: CandidateProfileState,
  fieldPath: string,
  decision: 'keep_current' | 'accept_incoming',
): CandidateProfileState {
  const conflicts = profile.pendingConflicts ?? [];
  const conflict = conflicts.find((c) => c.field === fieldPath);
  const remaining = conflicts.filter((c) => c.field !== fieldPath);
  const now = new Date().toISOString();
  const nextProv: Record<string, FieldProvenanceEntry> = { ...(profile.fieldProvenance ?? {}) };
  const cleared = new Set<string>(profile.explicitlyClearedFields ?? []);

  let next: CandidateProfileState = {
    ...profile,
    pendingConflicts: remaining,
    fieldProvenance: nextProv,
    explicitlyClearedFields: Array.from(cleared),
  };

  const descriptor = TRACKED_PATHS.find((t) => t.path === fieldPath);
  if (decision === 'accept_incoming' && conflict && descriptor) {
    next = descriptor.write(next, conflict.incomingValue);
    cleared.delete(fieldPath);
    nextProv[fieldPath] = {
      source: 'resume_confirmed',
      ...(conflict.documentId ? { documentId: conflict.documentId } : {}),
      ...(conflict.evidence ? { evidence: conflict.evidence } : {}),
      confirmationStatus: 'confirmed',
      updatedAt: now,
    };
  } else {
    nextProv[fieldPath] = {
      source: nextProv[fieldPath]?.source ?? 'manual',
      confirmationStatus: 'confirmed',
      updatedAt: now,
    };
  }

  next.explicitlyClearedFields = Array.from(cleared);
  next.fieldProvenance = nextProv;
  return next;
}
