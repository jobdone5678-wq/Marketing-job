import type { VerifiedFact } from '../ai/verified-facts';

/**
 * Normalizes a candidate record before passing into `buildVerifiedFacts` so
 * explicitly cleared fields (`explicitlyClearedFields` or empty strings in
 * `confirmed_facts`) are never resurrected from legacy top-level columns or
 * `profiles` fallbacks.
 */
export function resolveCanonicalCandidateRecord<T extends Record<string, any>>(
  candidate: T,
  profileFallback?: Record<string, any> | null,
): T {
  const facts = (candidate.confirmed_facts && typeof candidate.confirmed_facts === 'object'
    ? candidate.confirmed_facts
    : {}) as Record<string, any>;
  const clearedSet = new Set<string>(
    Array.isArray(facts.explicitlyClearedFields)
      ? facts.explicitlyClearedFields.map((k: unknown) => String(k))
      : [],
  );

  const isCleared = (factKey: string, pathKey?: string) =>
    (pathKey ? clearedSet.has(pathKey) : false) ||
    (Object.hasOwn(facts, factKey) && (facts[factKey] === '' || facts[factKey] === null));

  const profileContacts =
    profileFallback?.candidate_contacts && typeof profileFallback.candidate_contacts === 'object'
      ? (profileFallback.candidate_contacts as Record<string, unknown>)
      : profileFallback?.contacts && typeof profileFallback.contacts === 'object'
        ? (profileFallback.contacts as Record<string, unknown>)
        : undefined;
  const fallbackName =
    (typeof profileContacts?.full_name === 'string' && profileContacts.full_name.trim()) ||
    (typeof profileFallback?.full_name === 'string' && profileFallback.full_name.trim()) ||
    undefined;

  const normalized: Record<string, any> = { ...candidate };

  if (isCleared('full_name', 'contacts.fullName')) {
    normalized.full_name = null;
  } else {
    const currentName = typeof candidate.full_name === 'string' ? candidate.full_name.trim() : '';
    if ((!currentName || currentName.toLowerCase() === 'applicant') && fallbackName) {
      normalized.full_name = fallbackName;
    }
  }

  if (isCleared('email', 'contacts.email')) {
    normalized.email = null;
  } else if (!normalized.email && (profileContacts?.email || profileFallback?.email)) {
    normalized.email = String(profileContacts?.email || profileFallback?.email);
  }

  if (isCleared('phone', 'contacts.phone')) {
    normalized.phone = null;
  } else if (!normalized.phone && (profileContacts?.phone || profileFallback?.phone)) {
    normalized.phone = String(profileContacts?.phone || profileFallback?.phone);
  }

  if (isCleared('linkedin_url', 'contacts.links')) {
    normalized.linkedin_url = null;
  }
  if (isCleared('preferred_name', 'contacts.preferredName') || isCleared('preferred_full_name')) {
    normalized.preferred_name = null;
    normalized.preferred_full_name = null;
  }
  if (isCleared('preferred_first_name', 'contacts.preferredName')) {
    normalized.preferred_first_name = null;
  }
  if (isCleared('preferred_last_name', 'contacts.preferredName')) {
    normalized.preferred_last_name = null;
  }
  if (isCleared('current_city', 'location.whereBased')) {
    normalized.current_city = null;
  }
  if (isCleared('current_state')) {
    normalized.current_state = null;
  }
  if (isCleared('full_address', 'contacts.location')) {
    normalized.full_address = null;
  }
  if (clearedSet.has('skills') || (Object.hasOwn(facts, 'skills') && Array.isArray(facts.skills) && facts.skills.length === 0)) {
    normalized.primary_skills = null;
  }
  const hasOwnArray = (obj: Record<string, any>, key: string) =>
    Object.hasOwn(obj, key) && Array.isArray(obj[key]);

  if (clearedSet.has('workHistory') || (hasOwnArray(facts, 'workHistory') && facts.workHistory.length === 0)) {
    normalized.employment_history = [];
    normalized.current_employer = null;
    normalized.current_job_title = null;
  } else if (
    hasOwnArray(facts, 'workHistory') &&
    facts.workHistory.length > 0 &&
    (!Array.isArray(normalized.employment_history) || normalized.employment_history.length === 0)
  ) {
    normalized.employment_history = facts.workHistory.map((item: any) => ({
      employer: typeof item?.employer === 'string' ? item.employer : typeof item?.company === 'string' ? item.company : '',
      title: typeof item?.role === 'string' ? item.role : typeof item?.title === 'string' ? item.title : '',
      location: typeof item?.location === 'string' ? item.location : '',
      start: typeof item?.start === 'string' ? item.start : '',
      end: item?.current ? 'Present' : typeof item?.end === 'string' ? item.end : '',
      ...(typeof item?.current === 'boolean' ? { current: item.current } : {}),
    }));
  }

  if (clearedSet.has('education') || (hasOwnArray(facts, 'education') && facts.education.length === 0)) {
    normalized.education_history = [];
    normalized.highest_qualification = null;
    normalized.university_name = null;
    normalized.graduation_year = null;
  } else if (
    hasOwnArray(facts, 'education') &&
    facts.education.length > 0 &&
    (!Array.isArray(normalized.education_history) || normalized.education_history.length === 0)
  ) {
    normalized.education_history = facts.education.map((ed: any) => {
      const start = typeof ed?.start === 'string' ? ed.start : '';
      const end = typeof ed?.end === 'string' ? ed.end : '';
      const yearStr =
        typeof ed?.year === 'string' || typeof ed?.year === 'number'
          ? String(ed.year).trim()
          : (end || start).match(/^\d{4}/)?.[0] ?? '';
      return {
        institution: typeof ed?.institution === 'string' ? ed.institution : typeof ed?.school === 'string' ? ed.school : '',
        degree: typeof ed?.degree === 'string' ? ed.degree : '',
        ...(typeof ed?.major === 'string' && ed.major.trim() ? { major: ed.major.trim() } : {}),
        ...(typeof ed?.field_of_study === 'string' && ed.field_of_study.trim() ? { field_of_study: ed.field_of_study.trim() } : {}),
        ...(start ? { start } : {}),
        ...(end ? { end } : {}),
        ...(yearStr ? { year: yearStr } : {}),
        ...(typeof ed?.completion_status === 'string' && ed.completion_status.trim()
          ? { completion_status: ed.completion_status.trim() }
          : typeof ed?.status === 'string' && ed.status.trim()
            ? { status: ed.status.trim() }
            : {}),
      };
    });
  }

  if (clearedSet.has('certifications') || (hasOwnArray(facts, 'certifications') && facts.certifications.length === 0)) {
    normalized.certifications = null;
  } else if (
    hasOwnArray(facts, 'certifications') &&
    facts.certifications.length > 0 &&
    (!normalized.certifications || (Array.isArray(normalized.certifications) && normalized.certifications.length === 0))
  ) {
    normalized.certifications = facts.certifications;
  }
  if (clearedSet.has('screeningAnswers.notice_period_days')) {
    normalized.notice_period = null;
  }
  if (clearedSet.has('screeningAnswers.desired_salary_amount')) {
    normalized.expected_salary = null;
  }
  if (clearedSet.has('location.openToRelocation')) {
    normalized.open_to_relocation = null;
  }
  if (clearedSet.has('employment_types')) {
    normalized.employment_types = null;
  }
  if (clearedSet.has('languages')) {
    normalized.languages = null;
  }
  if (clearedSet.has('preferred_work_type')) {
    normalized.preferred_work_type = null;
  }

  return normalized as T;
}

/**
 * Strips any `VerifiedFact` whose underlying key was explicitly cleared by the candidate,
 * guaranteeing that cleared answers can never bleed through from legacy columns or caches.
 */
export function enforceClearedFactsBoundary(
  facts: Map<string, VerifiedFact>,
  confirmedFactsObj: Record<string, any> | null | undefined,
): Map<string, VerifiedFact> {
  if (!confirmedFactsObj || typeof confirmedFactsObj !== 'object') return facts;
  const clearedSet = new Set<string>(
    Array.isArray(confirmedFactsObj.explicitlyClearedFields)
      ? confirmedFactsObj.explicitlyClearedFields.map((k: unknown) => String(k))
      : [],
  );

  const removals: Record<string, string[]> = {
    'contacts.fullName': ['profile.name', 'profile.legal_name', 'profile.first_name', 'profile.last_name'],
    'contacts.preferredName': ['profile.preferred_name', 'profile.preferred_first_name', 'profile.preferred_last_name'],
    preferred_name: ['profile.preferred_name'],
    preferred_first_name: ['profile.preferred_first_name'],
    preferred_last_name: ['profile.preferred_last_name'],
    'contacts.email': ['profile.contact.email'],
    'contacts.phone': ['profile.contact.phone'],
    'contacts.location': ['profile.location.full_address'],
    'location.whereBased': ['profile.location.city', 'profile.location.formatted'],
    'contacts.links': ['profile.contact.linkedin', 'profile.contact.github', 'profile.contact.website'],
    skills: ['experience.skills', 'experience_bank.skills'],
    workHistory: [
      'experience.history',
      'profile.experience.employment_history',
      'profile.experience.current_employer',
      'profile.experience.current_title',
    ],
    education: [
      'education.history',
      'education.highest_degree',
      'education.university',
      'education.graduation_year',
      'profile.education.history',
      'profile.education.degree',
      'profile.education.highest_qualification',
      'profile.education.major',
      'profile.education.university',
      'profile.education.university_name',
      'profile.education.graduation_year',
      'profile.education.completion_status',
    ],
    certifications: ['profile.certifications'],
    'location.openToRelocation': ['screening.willing_to_relocate'],
    'screeningAnswers.notice_period_days': ['screening.notice_period_days'],
    'screeningAnswers.desired_salary_amount': ['screening.desired_salary_amount'],
    employment_types: ['profile.preferences.employment_types'],
    languages: ['profile.languages'],
    preferred_work_type: ['profile.preferences.preferred_work_type'],
  };

  for (const path of clearedSet) {
    for (const factId of removals[path] ?? []) {
      facts.delete(factId);
    }
    if (path === 'certifications') {
      for (const id of Array.from(facts.keys())) {
        if (id.startsWith('profile.certifications.')) facts.delete(id);
      }
    } else if (path === 'skills') {
      for (const id of Array.from(facts.keys())) {
        if (id.startsWith('profile.skills.')) facts.delete(id);
      }
    }
  }
  return facts;
}
