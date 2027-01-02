'use client';

import type { CandidateProfileState, ScreeningAnswers } from './types';

export const DEFAULT_SCREENING_ANSWERS: ScreeningAnswers = {
  authorized_countries: [],
  visa_sponsorship_needed: '',
  willing_to_relocate: '',
  age_18_or_older: '',
  privacy_consent: '',
  notice_period_days: '',
  desired_salary_amount: '',
  desired_salary_currency: '',
  desired_salary_period: '',
  country_specific_answers: {},
};

export const DEFAULT_PROFILE: CandidateProfileState = {
  dateOfBirth: null,
  photoUrl: null,
  cv: null,
  headline: '',
  summary: '',
  roles: [],
  seniorities: [],
  jobLanguages: [],
  contacts: {
    fullName: '',
    email: '',
    phone: '',
    location: '',
    links: [],
  },
  location: {
    workFormat: [],
    whereBased: '',
    regions: [],
    countries: [],
    openToRelocation: false,
    timezone: '',
  },
  skills: [],
  excludedSkills: [],
  excludedSources: [],
  excludedCompanies: [],
  workHistory: [],
  projects: [],
  education: [],
  languages: [],
  certifications: [],
  screeningAnswers: DEFAULT_SCREENING_ANSWERS,
  fieldProvenance: {},
  explicitlyClearedFields: [],
  pendingConflicts: [],
};

const STORAGE_KEY = 'nextkinhr_candidate_profile_v2';

export function clearLocalProfile(): CandidateProfileState {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem('nextkinhr_candidate_profile_v1');
  }
  return DEFAULT_PROFILE;
}

export async function clearRemoteProfile(): Promise<boolean> {
  try {
    const res = await fetch('/api/jobseeker/resume', {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) window.postMessage({ type: 'NEXTKIN_PROFILE_SAVED', version: null }, window.location.origin);
    return res.ok;
  } catch (err) {
    console.error('clearRemoteProfile error:', err);
    return false;
  }
}

export function loadLocalProfile(): CandidateProfileState {
  if (typeof window === 'undefined') return DEFAULT_PROFILE;
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('nextkinhr_candidate_profile_v1');
    if (!raw) return DEFAULT_PROFILE;
    const parsed = JSON.parse(raw);
    const hasManualOrCv = Boolean(
      parsed.cv?.filename ||
      parsed.contacts?.fullName ||
      parsed.contacts?.email ||
      parsed.dateOfBirth ||
      (Array.isArray(parsed.skills) && parsed.skills.length > 0) ||
      (Array.isArray(parsed.workHistory) && parsed.workHistory.length > 0) ||
      (Array.isArray(parsed.location?.countries) && parsed.location.countries.length > 0)
    );
    if (!hasManualOrCv) {
      return DEFAULT_PROFILE;
    }
    return {
      ...DEFAULT_PROFILE,
      ...parsed,
      headline: parsed.headline || '',
      summary: parsed.summary || '',
      roles: Array.isArray(parsed.roles) ? parsed.roles : [],
      seniorities: Array.isArray(parsed.seniorities) ? parsed.seniorities : [],
      jobLanguages: Array.isArray(parsed.jobLanguages) ? parsed.jobLanguages : [],
      contacts: {
        ...DEFAULT_PROFILE.contacts,
        ...(parsed.contacts || {}),
        links: Array.isArray(parsed.contacts?.links)
          ? parsed.contacts.links
          : [parsed.contacts?.linkedin, parsed.contacts?.github, parsed.contacts?.portfolio].filter(Boolean),
      },
      location: {
        ...DEFAULT_PROFILE.location,
        ...(parsed.location || {}),
        workFormat: Array.isArray(parsed.location?.workFormat)
          ? parsed.location.workFormat
          : Array.isArray(parsed.location?.workMode)
          ? parsed.location.workMode.map((m: string) => m.charAt(0).toUpperCase() + m.slice(1))
          : [],
        whereBased: parsed.location?.whereBased || parsed.location?.city || '',
        regions: Array.isArray(parsed.location?.regions) ? parsed.location.regions : [],
        countries: Array.isArray(parsed.location?.countries) ? parsed.location.countries : [],
        openToRelocation:
          typeof parsed.location?.openToRelocation === 'boolean'
            ? parsed.location.openToRelocation
            : parsed.location?.openToRelocation === null
              ? null
              : false,
        timezone: parsed.location?.timezone || '',
      },
      languages: Array.isArray(parsed.languages) ? parsed.languages : [],
      certifications: Array.isArray(parsed.certifications) ? parsed.certifications : [],
      screeningAnswers: {
        ...DEFAULT_SCREENING_ANSWERS,
        ...(parsed.screeningAnswers || {}),
        country_specific_answers: {
          ...(DEFAULT_SCREENING_ANSWERS.country_specific_answers || {}),
          ...(parsed.screeningAnswers?.country_specific_answers || {}),
        },
      },
      fieldProvenance: parsed.fieldProvenance || {},
      explicitlyClearedFields: Array.isArray(parsed.explicitlyClearedFields) ? parsed.explicitlyClearedFields : [],
      pendingConflicts: Array.isArray(parsed.pendingConflicts) ? parsed.pendingConflicts : [],
    };
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveLocalProfile(profile: CandidateProfileState) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch (err) {
    console.error('Failed to save to localStorage:', err);
  }
}

function isCleared(clearedSet: Set<string>, facts: Record<string, any>, path: string, factKey?: string): boolean {
  if (clearedSet.has(path)) return true;
  if (factKey && Object.hasOwn(facts, factKey) && (facts[factKey] === '' || facts[factKey] === null)) {
    return true;
  }
  return false;
}

export async function fetchRemoteProfile(): Promise<CandidateProfileState | null> {
  try {
    const res = await fetch('/api/jobseeker/resume', { credentials: 'include', cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.candidate) return null;

    const c = data.candidate;
    const facts = (c.confirmed_facts || {}) as Record<string, any>;
    const clearedSet = new Set<string>(Array.isArray(facts.explicitlyClearedFields) ? facts.explicitlyClearedFields : []);

    const hasParsedOrManualProfile = Boolean(
      facts.has_parsed_resume === true ||
      (facts.filename && facts.raw_text && String(facts.raw_text).length > 20) ||
      (typeof facts.full_name === 'string' && facts.full_name.trim() && facts.full_name !== 'Applicant') ||
      (typeof c.full_name === 'string' && c.full_name.trim() && c.full_name !== 'Applicant') ||
      (typeof facts.date_of_birth === 'string' && facts.date_of_birth.trim()) ||
      (Array.isArray(facts.skills) && facts.skills.length > 0) ||
      (Array.isArray(facts.workHistory) && facts.workHistory.length > 0) ||
      (Array.isArray(facts.location?.countries) && facts.location.countries.length > 0)
    );

    if (!hasParsedOrManualProfile) {
      return DEFAULT_PROFILE;
    }

    const pickText = (path: string, factKey: string, colVal: unknown, nestedVal?: unknown): string => {
      if (isCleared(clearedSet, facts, path, factKey)) return '';
      if (typeof nestedVal === 'string') return nestedVal;
      if (Object.hasOwn(facts, factKey)) return typeof facts[factKey] === 'string' ? facts[factKey] : '';
      return typeof colVal === 'string' ? colVal : '';
    };

    const noticeFromCol = c.notice_period !== null && c.notice_period !== undefined ? String(c.notice_period) : '';
    const noticeFromFacts =
      facts.screeningAnswers?.notice_period_days !== null && facts.screeningAnswers?.notice_period_days !== undefined
        ? String(facts.screeningAnswers.notice_period_days)
        : '';
    const salaryFromCol = c.expected_salary !== null && c.expected_salary !== undefined ? String(c.expected_salary) : '';
    const salaryFromFacts =
      facts.screeningAnswers?.desired_salary_amount !== null && facts.screeningAnswers?.desired_salary_amount !== undefined
        ? String(facts.screeningAnswers.desired_salary_amount)
        : '';

    const skillsValue = clearedSet.has('skills') || Object.hasOwn(facts, 'skills')
      ? Array.isArray(facts.skills)
        ? facts.skills
        : []
      : c.primary_skills
        ? String(c.primary_skills).split(/,\s*/).map((s: string) => s.trim()).filter(Boolean)
        : [];

    const workHistoryValue = clearedSet.has('workHistory') || Object.hasOwn(facts, 'workHistory')
      ? Array.isArray(facts.workHistory)
        ? facts.workHistory
        : []
      : Array.isArray(c.employment_history)
        ? c.employment_history.map((e: any, idx: number) => ({
            id: e.id || String(idx),
            company: e.employer || e.company || '',
            role: e.title || e.role || '',
            location: e.location || '',
            start: e.start || '',
            end: e.end || '',
            current: !e.end,
            achievements: Array.isArray(e.achievements) ? e.achievements : [e.evidence || ''].filter(Boolean),
          }))
        : [];

    const educationValue = clearedSet.has('education') || Object.hasOwn(facts, 'education')
      ? Array.isArray(facts.education)
        ? facts.education
        : []
      : Array.isArray(c.education_history)
        ? c.education_history.map((ed: any, idx: number) => ({
            id: ed.id || String(idx),
            degree: ed.degree || '',
            institution: ed.institution || '',
            year: ed.end || ed.start || '',
            yearOnly: true,
          }))
        : [];

    const parsedExp = Number(c.total_experience_years);
    const yearsExperience = Number.isFinite(parsedExp) && parsedExp > 0 ? parsedExp : null;

    const stored: CandidateProfileState = {
      ...(typeof c.version === 'number' ? { version: c.version } : {}),
      dateOfBirth: typeof facts.date_of_birth === 'string' ? facts.date_of_birth : null,
      photoUrl: facts.photoUrl || null,
      cv: facts.filename
        ? {
            documentId: facts.documentId ?? null,
            contentHash: facts.contentHash ?? null,
            filename: facts.filename,
            uploadedAt: facts.uploadedAt || c.created_at || null,
            rawText: facts.raw_text || '',
            sizeFormatted: facts.sizeFormatted || '',
            atsReadable: true,
            yearsExperience,
          }
        : null,
      headline: pickText('headline', 'headline', c.headline),
      summary: pickText('summary', 'summary', c.summary),
      roles: clearedSet.has('roles') ? [] : Array.isArray(facts.roles) ? facts.roles : [],
      seniorities: clearedSet.has('seniorities') ? [] : Array.isArray(facts.seniorities) ? facts.seniorities : [],
      jobLanguages: Array.isArray(facts.jobLanguages) ? facts.jobLanguages : [],
      contacts: {
        fullName: pickText('contacts.fullName', 'full_name', c.full_name, facts.contacts?.fullName),
        email: pickText('contacts.email', 'email', c.email, facts.contacts?.email),
        phone: pickText('contacts.phone', 'phone', c.phone, facts.contacts?.phone),
        location: pickText('contacts.location', 'full_address', c.full_address, facts.contacts?.location),
        links: clearedSet.has('contacts.links')
          ? []
          : Array.isArray(facts.contacts?.links)
            ? facts.contacts.links
            : [c.linkedin_url].filter(Boolean),
      },
      location: {
        workFormat: clearedSet.has('location.workFormat')
          ? []
          : Array.isArray(facts.location?.workFormat)
            ? facts.location.workFormat
            : c.preferred_work_type
              ? [c.preferred_work_type]
              : [],
        whereBased: pickText('location.whereBased', 'current_city', c.current_city, facts.location?.whereBased),
        regions: Array.isArray(facts.location?.regions) ? facts.location.regions : [],
        countries: Array.isArray(facts.location?.countries) ? facts.location.countries : [],
        openToRelocation: clearedSet.has('location.openToRelocation')
          ? null
          : typeof facts.location?.openToRelocation === 'boolean'
            ? facts.location.openToRelocation
            : typeof c.open_to_relocation === 'boolean'
              ? c.open_to_relocation
              : null,
        timezone: clearedSet.has('location.timezone') ? '' : facts.location?.timezone || '',
      },
      skills: skillsValue,
      excludedSkills: Array.isArray(facts.excludedSkills) ? facts.excludedSkills : [],
      excludedSources: Array.isArray(facts.excludedSources) ? facts.excludedSources : [],
      excludedCompanies: Array.isArray(facts.excludedCompanies) ? facts.excludedCompanies : [],
      workHistory: workHistoryValue,
      projects: clearedSet.has('projects') ? [] : Array.isArray(facts.projects) ? facts.projects : [],
      education: educationValue,
      languages: clearedSet.has('languages')
        ? []
        : Array.isArray(facts.languages)
          ? facts.languages
          : Array.isArray(c.languages)
            ? c.languages
            : [],
      certifications: clearedSet.has('certifications')
        ? []
        : Array.isArray(facts.certifications)
          ? facts.certifications
          : [],
      screeningAnswers: {
        ...DEFAULT_SCREENING_ANSWERS,
        ...(facts.screeningAnswers || {}),
        visa_sponsorship_needed:
          c.need_sponsorship_now === true
            ? 'yes'
            : c.need_sponsorship_now === false
              ? 'no'
              : facts.screeningAnswers?.visa_sponsorship_needed || '',
        willing_to_relocate:
          c.open_to_relocation === true
            ? 'yes'
            : c.open_to_relocation === false
              ? 'no'
              : facts.screeningAnswers?.willing_to_relocate || '',
        authorized_countries: Array.isArray(facts.screeningAnswers?.authorized_countries)
          ? facts.screeningAnswers.authorized_countries
          : c.authorized_in_usa
            ? ['us']
            : [],
        country_specific_answers: {
          ...(facts.authorized_in_usa === true ? { us_auth: 'yes' } : {}),
          ...(facts.authorized_in_usa === false ? { us_auth: 'no' } : {}),
          ...facts.screeningAnswers?.country_specific_answers,
        },
        notice_period_days: clearedSet.has('screeningAnswers.notice_period_days')
          ? ''
          : noticeFromFacts !== ''
            ? noticeFromFacts
            : noticeFromCol,
        desired_salary_amount: clearedSet.has('screeningAnswers.desired_salary_amount')
          ? ''
          : salaryFromFacts !== ''
            ? salaryFromFacts
            : salaryFromCol,
      },
      fieldProvenance: facts.fieldProvenance || {},
      explicitlyClearedFields: Array.from(clearedSet),
      pendingConflicts: Array.isArray(facts.pendingConflicts) ? facts.pendingConflicts : [],
    };

    saveLocalProfile(stored);
    return stored;
  } catch (err) {
    console.error('fetchRemoteProfile error:', err);
    return null;
  }
}

export type EligibilityDraft = Partial<Pick<ScreeningAnswers,
  'authorized_countries' | 'age_18_or_older' | 'visa_sponsorship_needed' | 'country_specific_answers'
>>;

export interface PersistProfileResult {
  ok: boolean;
  conflict?: boolean;
  version?: number;
  candidateId?: string;
  syncWarnings?: string[];
  error?: string;
}

export async function persistProfileToServerDetailed(
  profile: CandidateProfileState,
  eligibilityDraft?: EligibilityDraft,
  options?: { explicitSave?: boolean; endpoint?: string; applyScreeningReview?: boolean },
): Promise<PersistProfileResult> {
  if (!eligibilityDraft) saveLocalProfile(profile);
  const hasExplicitAction =
    Boolean(options?.explicitSave) ||
    Boolean(eligibilityDraft && Object.keys(eligibilityDraft).length > 0) ||
    Boolean(profile.explicitlyClearedFields && profile.explicitlyClearedFields.length > 0) ||
    typeof profile.version === 'number';
  const hasContent = Boolean(
    hasExplicitAction ||
    profile.cv?.filename ||
    profile.roles.length > 0 ||
    profile.skills.length > 0 ||
    profile.contacts.fullName ||
    profile.contacts.email ||
    profile.dateOfBirth ||
    profile.workHistory.length > 0
  );
  if (!hasContent) {
    return { ok: !eligibilityDraft || Object.keys(eligibilityDraft).length === 0 };
  }
  try {
    const payload = {
      ...(typeof profile.version === 'number' ? { expectedVersion: profile.version } : {}),
      ...(profile.cv?.documentId ? { documentId: profile.cv.documentId } : {}),
      ...(profile.cv?.contentHash ? { contentHash: profile.cv.contentHash } : {}),
      fullName: profile.contacts.fullName ?? '',
      email: profile.contacts.email ?? '',
      phone: profile.contacts.phone ?? '',
      headline: profile.headline ?? '',
      summary: profile.summary ?? '',
      skills: profile.skills,
      filename: profile.cv?.filename ?? null,
      raw_text: profile.cv?.rawText ?? null,
      sizeFormatted: profile.cv?.sizeFormatted ?? null,
      uploadedAt: profile.cv?.uploadedAt ?? null,
      yearsExperience: profile.cv?.yearsExperience ?? null,
      has_parsed_resume: !!(profile.cv && profile.cv.filename && profile.cv.rawText),
      photoUrl: profile.photoUrl,
      roles: profile.roles,
      seniorities: profile.seniorities,
      jobLanguages: profile.jobLanguages,
      contacts: profile.contacts,
      location: profile.location,
      excludedSkills: profile.excludedSkills,
      excludedSources: profile.excludedSources,
      excludedCompanies: profile.excludedCompanies,
      workHistory: profile.workHistory,
      projects: profile.projects,
      education: profile.education,
      languages: profile.languages,
      certifications: profile.certifications,
      screeningAnswers: profile.screeningAnswers,
      date_of_birth: profile.dateOfBirth || null,
      eligibilityReview: eligibilityDraft ?? null,
      ...(options?.applyScreeningReview ? { applyScreeningReview: true } : {}),
      fieldProvenance: profile.fieldProvenance ?? {},
      explicitlyClearedFields: profile.explicitlyClearedFields ?? [],
      pendingConflicts: profile.pendingConflicts ?? [],
    };

    const res = await fetch(options?.endpoint || '/api/v1/me/profile/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (res.status === 409) {
      const errBody = await res.json().catch(() => ({}));
      return {
        ok: false,
        conflict: true,
        error: errBody?.error || 'Profile version conflict — reload the latest saved profile before retrying.',
      };
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return {
        ok: false,
        error: errBody?.error || `Save failed (HTTP ${res.status}).`,
      };
    }

    const savedBody = await res.json().catch(() => ({}));
    const savedVersion =
      typeof savedBody?.candidate?.version === 'number' ? savedBody.candidate.version : undefined;
    const savedCandidateId =
      typeof savedBody?.candidate?.id === 'string' ? savedBody.candidate.id : undefined;
    const updatedProfile: CandidateProfileState =
      savedVersion !== undefined ? { ...profile, version: savedVersion } : profile;

    saveLocalProfile(updatedProfile);
    window.postMessage(
      {
        type: 'NEXTKIN_PROFILE_SAVED',
        candidateId: savedCandidateId ?? null,
        version: savedVersion ?? null,
      },
      window.location.origin,
    );

    const syncWarnings: string[] | undefined =
      Array.isArray(savedBody?.syncStatus?.warnings) && savedBody.syncStatus.warnings.length > 0
        ? savedBody.syncStatus.warnings
        : savedBody?.syncStatus?.ok === false || savedBody?.synced === false
          ? ['Some profile data could not sync.']
          : undefined;

    return {
      ok: true,
      version: savedVersion,
      candidateId: savedCandidateId,
      ...(syncWarnings ? { syncWarnings } : {}),
    };
  } catch (err) {
    console.error('persistProfileToServer error:', err);
    return { ok: false, error: err instanceof Error ? err.message : 'Network error while saving profile.' };
  }
}

export async function persistProfileToServer(
  profile: CandidateProfileState,
  eligibilityDraft?: EligibilityDraft,
): Promise<boolean> {
  const res = await persistProfileToServerDetailed(profile, eligibilityDraft);
  return res.ok;
}
