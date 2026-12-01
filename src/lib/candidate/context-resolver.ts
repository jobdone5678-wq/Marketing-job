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
  } else if (!normalized.phone && profileContacts?.phone) {
    normalized.phone = String(profileContacts.phone);
  }

  if (isCleared('linkedin_url', 'contacts.links')) {
    normalized.linkedin_url = null;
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
  if (clearedSet.has('workHistory') || (Object.hasOwn(facts, 'workHistory') && Array.isArray(facts.workHistory) && facts.workHistory.length === 0)) {
    normalized.employment_history = [];
    normalized.current_employer = null;
    normalized.current_job_title = null;
  }
  if (clearedSet.has('education') || (Object.hasOwn(facts, 'education') && Array.isArray(facts.education) && facts.education.length === 0)) {
    normalized.education_history = [];
    normalized.highest_qualification = null;
    normalized.university_name = null;
    normalized.graduation_year = null;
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
    'contacts.email': ['profile.contact.email'],
    'contacts.phone': ['profile.contact.phone'],
    'contacts.location': ['profile.location.full_address'],
    'location.whereBased': ['profile.location.city', 'profile.location.formatted'],
    'contacts.links': ['profile.contact.linkedin', 'profile.contact.github', 'profile.contact.website'],
    skills: ['experience.skills'],
    workHistory: ['experience.history', 'profile.experience.current_employer', 'profile.experience.current_title'],
    education: ['education.history', 'education.highest_degree', 'education.university', 'education.graduation_year'],
    'location.openToRelocation': ['screening.willing_to_relocate'],
    'screeningAnswers.notice_period_days': ['screening.notice_period_days'],
    'screeningAnswers.desired_salary_amount': ['screening.desired_salary_amount'],
  };

  for (const path of clearedSet) {
    for (const factId of removals[path] ?? []) {
      facts.delete(factId);
    }
  }
  return facts;
}
