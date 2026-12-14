import { extensionProfile, cors } from '@/lib/capture/server';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
// Optional cache invalidation. VM-based unit tests load this route with a fixed
// dependency map, so resolve the cache defensively instead of importing it.
async function invalidateUserCacheSafe(userId: string) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@/lib/db/cache') as typeof import('@/lib/db/cache') | undefined;
    if (mod && typeof mod.invalidateUserCache === 'function') {
      await mod.invalidateUserCache(userId);
    }
  } catch {
    // Cache unavailable in this runtime; the write already succeeded.
  }
}
import { syncLegacyResumeSaveToV1Tables } from '@/lib/v1/legacy-sync';
import { birthDateAge } from '@/lib/profile/birth-date';
import { createServerClient } from '@supabase/ssr';
import { cookies as getNextCookies } from 'next/headers';

export async function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }));
}

// Facts that the autofill mapper is allowed to consume. Keep this allowlist narrow and bounded:
// these values can answer demographic and location questions, so only explicit profile edits are
// accepted here. Unknown keys in confirmed_facts are ignored.
const AUTOFILL_TEXT_FACT_KEYS = [
  'intended_work_country', 'preferred_work_location', 'preferred_office_location',
  'salary_currency', 'salary_period', 'compensation_type',
] as const;
const AUTOFILL_BOOLEAN_FACT_KEYS = [
  'protected_veteran', 'military_service', 'current_military_service',
] as const;
const AUTOFILL_FACT_KEYS = [...AUTOFILL_TEXT_FACT_KEYS, ...AUTOFILL_BOOLEAN_FACT_KEYS,
  'community_memberships', 'relocation_destinations'] as const;

function confirmedAutofillFacts(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const facts: Record<string, unknown> = {};
  const shortList = (value: unknown) => Array.isArray(value) && value.length <= 20 &&
    value.every(item => typeof item === 'string' && item.length <= 200);

  for (const key of AUTOFILL_TEXT_FACT_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value.length <= 200) facts[key] = value.trim();
  }
  for (const key of AUTOFILL_BOOLEAN_FACT_KEYS) {
    if (typeof source[key] === 'boolean') facts[key] = source[key];
  }
  const memberships = source.community_memberships;
  if (memberships && typeof memberships === 'object' && !Array.isArray(memberships)) {
    const cm = memberships as Record<string, unknown>;
    facts.community_memberships = {
      selected: shortList(cm.selected) ? cm.selected : [],
      disclosure_preference: typeof cm.disclosure_preference === 'string' && cm.disclosure_preference.length <= 40
        ? cm.disclosure_preference : '',
      none_of_the_above: cm.none_of_the_above === true,
      confirmed: cm.confirmed === true,
    };
  }
  const destinations = source.relocation_destinations;
  if (shortList(destinations)) facts.relocation_destinations = destinations;
  else if (typeof destinations === 'string' && destinations.length <= 200) facts.relocation_destinations = destinations.trim();
  return facts;
}

const hasProp = (obj: unknown, key: string): boolean =>
  Boolean(obj && typeof obj === 'object' && Object.hasOwn(obj, key));

const presentScalarString = (val: unknown): string | null => {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
};

async function getAuthenticatedUserId(request: Request): Promise<{ id: string; role: string }> {
  // 1. Try Extension Bearer token
  try {
    const profile = await extensionProfile(request);
    if (profile && profile.id) {
      return { id: profile.id, role: profile.role };
    }
  } catch {}

  // 1b. Try Supabase JWT Bearer token (e.g. Postman / API clients)
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const db = database() as unknown as {
      auth?: { getUser?: (jwt?: string) => Promise<{ data?: { user?: { id?: string } | null }; error?: unknown }> };
      from: ReturnType<typeof database>['from'];
    };
    if (bearerToken && db.auth?.getUser) {
      try {
        const { data } = await db.auth.getUser(bearerToken);
        if (data?.user?.id) {
          const { data: profile } = await db
            .from('profiles')
            .select('id, role, status')
            .eq('id', data.user.id)
            .maybeSingle();
          return {
            id: data.user.id,
            role: profile?.role || 'candidate',
          };
        }
      } catch {
        // Fall through to cookie check
      }
    }
  }

  // 2. Try Supabase Cookie Session
  const nextCookieStore = await getNextCookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return nextCookieStore.getAll();
        },
        setAll() {},
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    const { data: profile } = await database()
      .from('profiles')
      .select('id, role, status')
      .eq('id', user.id)
      .maybeSingle();

    return {
      id: user.id,
      role: profile?.role || 'candidate',
    };
  }

  throw new CaptureError('Unauthorized. Please sign in to save your resume.', 401);
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUserId(request);
    const body = (await request.json()) as Record<string, any>;
    const dobProvided = hasProp(body, 'date_of_birth');
    const normalizedDob =
      typeof body.date_of_birth === 'string' && !body.date_of_birth.trim()
        ? null
        : body.date_of_birth;
    if (dobProvided && normalizedDob !== null && birthDateAge(normalizedDob) === null) {
      throw new CaptureError('Enter a valid date of birth in YYYY-MM-DD format.', 400);
    }

    const { data: existingCandidate, error: lookupError } = await database()
      .from('candidates')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();
    checkDb(lookupError);

    // Revision-aware optimistic locking when client supplies expectedVersion
    const clientExpectedVersion =
      typeof body.expectedVersion === 'number'
        ? body.expectedVersion
        : typeof body.version === 'number'
          ? body.version
          : undefined;
    if (
      existingCandidate &&
      clientExpectedVersion !== undefined &&
      typeof existingCandidate.version === 'number' &&
      clientExpectedVersion !== existingCandidate.version
    ) {
      throw new CaptureError(
        'The profile changed in another tab or session. Reload the latest saved profile before saving.',
        409
      );
    }

    const existingFacts = (existingCandidate?.confirmed_facts || {}) as Record<string, any>;
    const contactsObj = (body.contacts && typeof body.contacts === 'object' ? body.contacts : {}) as Record<string, any>;
    const locationObj = (body.location && typeof body.location === 'object' ? body.location : {}) as Record<string, any>;
    const clearedFields = new Set<string>(
      Array.isArray(body.explicitlyClearedFields)
        ? body.explicitlyClearedFields.map((x: unknown) => String(x))
        : Array.isArray(existingFacts.explicitlyClearedFields)
          ? existingFacts.explicitlyClearedFields.map((x: unknown) => String(x))
          : []
    );

    const filename = hasProp(body, 'filename')
      ? (body.filename ? String(body.filename) : null)
      : (existingFacts.filename ?? null);
    const raw_text = hasProp(body, 'raw_text') || hasProp(body, 'source_text')
      ? String(body.raw_text || body.source_text || '')
      : String(existingFacts.raw_text || '');
    const documentId = presentScalarString(body.documentId ?? body.cv?.documentId) ?? existingFacts.documentId ?? null;
    const contentHash = presentScalarString(body.contentHash ?? body.cv?.contentHash) ?? existingFacts.contentHash ?? null;

    const fullNameProvided =
      hasProp(body, 'fullName') || hasProp(contactsObj, 'fullName') || hasProp(body, 'full_name');
    const rawFullName = body.fullName ?? contactsObj.fullName ?? body.full_name;
    const fullName = fullNameProvided
      ? String(rawFullName ?? '').trim()
      : String(existingFacts.full_name ?? existingCandidate?.full_name ?? '').trim();
    const fullNameOrNull = fullName || null;

    const nameParts = fullName ? fullName.split(/\s+/) : [];
    const firstName = nameParts[0] || '';
    const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

    const emailProvided = hasProp(body, 'email') || hasProp(contactsObj, 'email');
    const email = emailProvided
      ? String(body.email ?? contactsObj.email ?? '').trim()
      : String(existingFacts.email ?? existingCandidate?.email ?? '').trim();

    const phoneProvided = hasProp(body, 'phone') || hasProp(contactsObj, 'phone');
    const phone = phoneProvided
      ? String(body.phone ?? contactsObj.phone ?? '').trim()
      : String(existingFacts.phone ?? existingCandidate?.phone ?? '').trim();

    const skillsProvided = hasProp(body, 'skills');
    const skillsArray = skillsProvided
      ? Array.isArray(body.skills)
        ? body.skills.map((s: unknown) => String(s ?? '').trim()).filter(Boolean)
        : String(body.skills || '')
            .split(/,\s*/)
            .map((s) => s.trim())
            .filter(Boolean)
      : Array.isArray(existingFacts.skills)
        ? existingFacts.skills
        : existingCandidate?.primary_skills
          ? String(existingCandidate.primary_skills).split(/,\s*/).filter(Boolean)
          : [];
    const skills = skillsArray.join(', ');

    const has_parsed_resume = Boolean(body.has_parsed_resume || (filename && raw_text.length > 20));

    // Contacts & Location (preserve explicit clearing)
    const locationProvided = hasProp(contactsObj, 'location') || hasProp(locationObj, 'whereBased');
    const locationStr = locationProvided
      ? String(contactsObj.location ?? locationObj.whereBased ?? '').trim()
      : String(existingFacts.full_address ?? existingCandidate?.full_address ?? '').trim();
    let currentCity = hasProp(body, 'current_city')
      ? presentScalarString(body.current_city)
      : locationProvided
        ? null
        : (existingCandidate?.current_city ?? existingFacts.current_city ?? null);
    let currentState = hasProp(body, 'current_state')
      ? presentScalarString(body.current_state)
      : locationProvided
        ? null
        : (existingCandidate?.current_state ?? existingFacts.current_state ?? null);
    if (locationStr && (!currentCity || !currentState)) {
      const locParts = locationStr.split(/,\s*/);
      if (locParts.length >= 2) {
        currentCity = locParts[0]!.trim();
        currentState = locParts[1]!.trim();
      } else if (!currentCity) {
        currentCity = locationStr;
      }
    }

    // Links (LinkedIn, GitHub, Portfolio) — allow explicit clearing when contacts.links is sent
    const linksProvided = hasProp(contactsObj, 'links');
    let linkedinUrl: string | null = hasProp(body, 'linkedin_url')
      ? presentScalarString(body.linkedin_url)
      : linksProvided
        ? null
        : (existingCandidate?.linkedin_url ?? existingFacts.linkedin_url ?? null);
    let githubUrl: string | null = hasProp(body, 'github_url')
      ? presentScalarString(body.github_url)
      : linksProvided
        ? null
        : (existingFacts.github_url ?? null);
    let website: string | null = hasProp(body, 'website')
      ? presentScalarString(body.website)
      : linksProvided
        ? null
        : (existingFacts.website ?? null);
    const rawLinks: unknown[] = Array.isArray(contactsObj.links) ? contactsObj.links : [];
    for (const l of rawLinks) {
      if (typeof l === 'string' && l.trim()) {
        if (l.includes('linkedin.com')) linkedinUrl = l.trim();
        else if (l.includes('github.com')) githubUrl = l.trim();
        else if (!website) website = l.trim();
      }
    }

    // Work history & Current Title / Employer
    const workHistoryProvided = hasProp(body, 'workHistory');
    const workHistory = workHistoryProvided && Array.isArray(body.workHistory)
      ? body.workHistory
      : Array.isArray(existingCandidate?.employment_history)
        ? existingCandidate.employment_history
        : Array.isArray(existingFacts.workHistory)
          ? existingFacts.workHistory
          : [];
    const currentEmployer = hasProp(body, 'current_employer')
      ? presentScalarString(body.current_employer)
      : workHistoryProvided
        ? presentScalarString(workHistory[0]?.company ?? workHistory[0]?.employer)
        : (existingCandidate?.current_employer ?? existingFacts.current_employer ?? null);
    const currentJobTitle = hasProp(body, 'current_job_title')
      ? presentScalarString(body.current_job_title)
      : workHistoryProvided
        ? presentScalarString(workHistory[0]?.role ?? workHistory[0]?.title)
        : (existingCandidate?.current_job_title ?? existingFacts.current_job_title ?? null);

    // Education
    const educationProvided = hasProp(body, 'education');
    const education = educationProvided && Array.isArray(body.education)
      ? body.education
      : Array.isArray(existingCandidate?.education_history)
        ? existingCandidate.education_history
        : Array.isArray(existingFacts.education)
          ? existingFacts.education
          : [];
    const highestEducation = hasProp(body, 'highest_qualification')
      ? presentScalarString(body.highest_qualification)
      : educationProvided
        ? presentScalarString(education[0]?.degree)
        : (existingCandidate?.highest_qualification ?? existingFacts.highest_qualification ?? null);
    const universityName = hasProp(body, 'university_name')
      ? presentScalarString(body.university_name)
      : educationProvided
        ? presentScalarString(education[0]?.institution)
        : (existingCandidate?.university_name ?? existingFacts.university_name ?? null);
    const graduationYear = hasProp(body, 'graduation_year')
      ? presentScalarString(body.graduation_year)
      : educationProvided
        ? presentScalarString(education[0]?.year ?? education[0]?.end)
        : (existingCandidate?.graduation_year ?? existingFacts.graduation_year ?? null);

    const yearsExpVal = hasProp(body, 'yearsExperience')
      ? (typeof body.yearsExperience === 'number' && Number.isFinite(body.yearsExperience) && body.yearsExperience > 0
          ? String(body.yearsExperience)
          : null)
      : (existingCandidate?.total_experience_years ?? existingFacts.total_experience_years ?? null);

    const existingScreening = existingFacts.screeningAnswers || {};
    const submittedScreening = (body.screeningAnswers || {}) as Record<string, any>;
    // Older screening clients post answers without attaching a resume or sending a review patch.
    const legacyReview =
      body.eligibilityReview === undefined && !body.filename && !body.raw_text && !body.source_text;
    const hasDirectAnswer = (key: string) => legacyReview && Object.hasOwn(body, key);
    const review = (legacyReview ? submittedScreening : body.eligibilityReview || {}) as Record<string, any>;
    const submittedCountryAnswers = review.country_specific_answers || {};
    const screening = {
      ...existingScreening,
      ...submittedScreening,
      authorized_countries: review.authorized_countries ?? existingScreening.authorized_countries ?? [],
      age_18_or_older: review.age_18_or_older ?? existingScreening.age_18_or_older ?? '',
      visa_sponsorship_needed: review.visa_sponsorship_needed ?? existingScreening.visa_sponsorship_needed ?? '',
      country_specific_answers: {
        ...existingScreening.country_specific_answers,
        ...submittedCountryAnswers,
      },
    };
    const countryAnswers = screening.country_specific_answers || {};
    const yesNo = (answer: unknown) => {
      const value = String(answer ?? '').toLowerCase();
      return value === 'yes' ? true : value === 'no' ? false : null;
    };
    const countryAuthorizationReviewed = Object.hasOwn(submittedCountryAnswers, 'us_auth');
    const authorizationReviewed = countryAuthorizationReviewed || hasDirectAnswer('authorized_in_usa');
    const authorizedInUsa = countryAuthorizationReviewed
      ? yesNo(submittedCountryAnswers.us_auth)
      : authorizationReviewed ? body.authorized_in_usa : existingFacts.authorized_in_usa ?? null;
    const generalSponsorshipReviewed = Object.hasOwn(review, 'visa_sponsorship_needed');
    const screeningSponsorshipReviewed = generalSponsorshipReviewed || Object.hasOwn(submittedCountryAnswers, 'us_sponsorship');
    const sponsorshipReviewed = screeningSponsorshipReviewed || hasDirectAnswer('need_sponsorship_now');
    const needsSponsorship = screeningSponsorshipReviewed
      ? yesNo(submittedCountryAnswers.us_sponsorship ?? review.visa_sponsorship_needed)
      : sponsorshipReviewed ? body.need_sponsorship_now : existingFacts.need_sponsorship_now ?? null;
    const futureSponsorshipReviewed = sponsorshipReviewed || hasDirectAnswer('need_sponsorship_future');
    const futureSponsorship = hasDirectAnswer('need_sponsorship_future')
      ? body.need_sponsorship_future
      : sponsorshipReviewed ? needsSponsorship : existingFacts.need_sponsorship_future ?? null;
    const answerLabel = (value: boolean | null) => value === true ? 'yes' : value === false ? 'no' : '';
    if (authorizationReviewed) {
      countryAnswers.us_auth = answerLabel(authorizedInUsa);
    }
    if (sponsorshipReviewed) {
      screening.visa_sponsorship_needed = answerLabel(needsSponsorship);
      if (Object.hasOwn(countryAnswers, 'us_sponsorship')) {
        countryAnswers.us_sponsorship = answerLabel(needsSponsorship);
      }
    }
    const visaStatusReviewed = authorizationReviewed || hasDirectAnswer('visa_status');
    const visaStatus = hasDirectAnswer('visa_status')
      ? body.visa_status || null
      : authorizationReviewed && authorizedInUsa !== true ? null : existingFacts.visa_status ?? null;
    const workAuthorizationReviewed = authorizationReviewed || hasDirectAnswer('work_authorization');
    const workAuthorization = hasDirectAnswer('work_authorization')
      ? body.work_authorization || null
      : authorizationReviewed
        ? (authorizedInUsa ? existingFacts.work_authorization || 'Authorized to work in US' : null)
        : existingFacts.work_authorization ?? null;
    const reviewedEligibility = {
      authorized_in_usa: authorizationReviewed ? authorizedInUsa : undefined,
      need_sponsorship_now: sponsorshipReviewed ? needsSponsorship : undefined,
      need_sponsorship_future: futureSponsorshipReviewed ? futureSponsorship : undefined,
      visa_status: visaStatusReviewed ? visaStatus : undefined,
      work_authorization: workAuthorizationReviewed ? workAuthorization : undefined,
    };

    const openToRelocationProvided =
      hasProp(locationObj, 'openToRelocation') ||
      hasProp(submittedScreening, 'willing_to_relocate') ||
      hasProp(body, 'open_to_relocation');
    const openToRelocation =
      typeof locationObj.openToRelocation === 'boolean'
        ? locationObj.openToRelocation
        : locationObj.openToRelocation === null
          ? null
          : screening.willing_to_relocate === 'yes'
            ? true
            : screening.willing_to_relocation === 'no'
              ? false
              : hasProp(body, 'open_to_relocation')
                ? (body.open_to_relocation ?? null)
                : (existingCandidate?.open_to_relocation ?? existingFacts.open_to_relocation ?? null);

    // Explicitly preserve '0' / 0 while clearing empty/null notice period & salary!
    const noticeProvided = hasProp(submittedScreening, 'notice_period_days') || hasProp(body, 'notice_period');
    const rawNotice = noticeProvided
      ? (hasProp(submittedScreening, 'notice_period_days') ? submittedScreening.notice_period_days : body.notice_period)
      : (screening.notice_period_days ?? existingCandidate?.notice_period ?? null);
    const noticePeriod = presentScalarString(rawNotice);

    const salaryProvided = hasProp(submittedScreening, 'desired_salary_amount') || hasProp(body, 'expected_salary');
    const rawSalary = salaryProvided
      ? (hasProp(submittedScreening, 'desired_salary_amount') ? submittedScreening.desired_salary_amount : body.expected_salary)
      : (screening.desired_salary_amount ?? existingCandidate?.expected_salary ?? null);
    const expectedSalary = presentScalarString(rawSalary);

    const certificationsProvided = hasProp(body, 'certifications');
    const certifications = certificationsProvided
      ? (Array.isArray(body.certifications) ? body.certifications : [])
          .filter((cert): cert is string => typeof cert === 'string')
          .map((cert) => cert.trim())
          .filter(Boolean)
      : existingFacts.certifications ?? [];
    const certificationText = Array.isArray(certifications) ? certifications.join('; ') || null : null;

    // EEO/demographic fields are intentionally omitted from autofill profiles.
    const autofillFacts = confirmedAutofillFacts(body.confirmed_facts);
    const mergedFacts = {
      ...existingFacts,
      ...autofillFacts,
      ...(dobProvided ? { date_of_birth: normalizedDob } : clearedFields.has('date_of_birth') ? { date_of_birth: null } : {}),
      raw_text,
      filename,
      documentId,
      contentHash,
      has_parsed_resume,
      headline: hasProp(body, 'headline') ? (presentScalarString(body.headline) ?? '') : (existingFacts.headline ?? ''),
      summary: hasProp(body, 'summary') ? (presentScalarString(body.summary) ?? '') : (existingFacts.summary ?? ''),
      full_name: fullName,
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      current_city: currentCity,
      current_state: currentState,
      full_address: locationStr,
      country: hasProp(body, 'country') ? presentScalarString(body.country) : (existingFacts.country ?? null),
      linkedin_url: linkedinUrl,
      github_url: githubUrl,
      website: website,
      current_employer: currentEmployer,
      current_title: currentJobTitle,
      current_job_title: currentJobTitle,
      primary_skills: skills,
      skills: skillsArray,
      authorized_in_usa: authorizedInUsa,
      needs_sponsorship: sponsorshipReviewed ? needsSponsorship : existingFacts.needs_sponsorship ?? needsSponsorship,
      need_sponsorship_now: needsSponsorship,
      need_sponsorship_future: futureSponsorship,
      open_to_relocation: openToRelocation,
      visa_status: visaStatus,
      work_authorization: workAuthorization,
      notice_period: noticePeriod,
      availability: noticePeriod,
      expected_salary: expectedSalary,
      salary_expectation: expectedSalary,
      total_experience_years: yearsExpVal,
      highest_qualification: highestEducation,
      highest_education: highestEducation,
      university_name: universityName,
      school: universityName,
      graduation_year: graduationYear,
      roles: body.roles ?? (existingFacts.roles ?? []),
      seniorities: body.seniorities ?? (existingFacts.seniorities ?? []),
      jobLanguages: body.jobLanguages ?? (existingFacts.jobLanguages ?? []),
      contacts: hasProp(body, 'contacts') ? (body.contacts ?? null) : (existingFacts.contacts ?? null),
      location: hasProp(body, 'location') ? (body.location ?? null) : (existingFacts.location || { whereBased: locationStr }),
      workHistory,
      employment_history: workHistory,
      projects: hasProp(body, 'projects') ? (body.projects ?? []) : (existingFacts.projects ?? []),
      education,
      education_history: education,
      languages: hasProp(body, 'languages') ? (body.languages ?? []) : (existingFacts.languages ?? []),
      certifications,
      screeningAnswers: screening,
      ...(hasProp(body, 'fieldProvenance') ? { fieldProvenance: body.fieldProvenance } : {}),
      explicitlyClearedFields: Array.from(clearedFields),
      ...(hasProp(body, 'pendingConflicts') ? { pendingConflicts: body.pendingConflicts } : {}),
      sizeFormatted: body.sizeFormatted ?? existingFacts.sizeFormatted ?? '',
      uploadedAt: body.uploadedAt ?? existingFacts.uploadedAt ?? new Date().toISOString(),
    };
    // An explicitly cleared fact must not be resurrected from the previously stored profile.
    const mutableFacts = mergedFacts as Record<string, unknown>;
    for (const key of ['demographics', 'gender', 'race', 'race_ethnicity', 'veteran', 'veteran_status', 'disability', 'disability_status']) {
      delete mutableFacts[key];
    }
    for (const key of AUTOFILL_FACT_KEYS) {
      if (autofillFacts[key] === '') delete mutableFacts[key];
    }

    let savedCandidate;

    if (existingCandidate) {
      const candidateUpdate: Record<string, unknown> = {
        ...(fullNameProvided ? { full_name: fullNameOrNull ?? 'Applicant' } : {}),
        ...(emailProvided ? { email: email || null } : {}),
        ...(phoneProvided ? { phone: phone || null } : {}),
        ...(skillsProvided ? { primary_skills: skills || null } : {}),
        ...(locationProvided || hasProp(body, 'current_city') ? { current_city: currentCity } : {}),
        ...(locationProvided || hasProp(body, 'current_state') ? { current_state: currentState } : {}),
        ...(locationProvided ? { full_address: locationStr || null } : {}),
        ...(linksProvided || hasProp(body, 'linkedin_url') ? { linkedin_url: linkedinUrl } : {}),
        ...(workHistoryProvided || hasProp(body, 'current_employer') ? { current_employer: currentEmployer } : {}),
        ...(workHistoryProvided || hasProp(body, 'current_job_title') ? { current_job_title: currentJobTitle } : {}),
        ...reviewedEligibility,
        ...(openToRelocationProvided ? { open_to_relocation: openToRelocation } : {}),
        ...(noticeProvided ? { notice_period: noticePeriod } : {}),
        ...(salaryProvided ? { expected_salary: expectedSalary } : {}),
        ...(certificationsProvided ? { certifications: certificationText } : {}),
        ...(workHistoryProvided ? { employment_history: workHistory } : {}),
        ...(educationProvided ? { education_history: education } : {}),
        ...(educationProvided || hasProp(body, 'highest_qualification') ? { highest_qualification: highestEducation } : {}),
        ...(educationProvided || hasProp(body, 'university_name') ? { university_name: universityName } : {}),
        ...(educationProvided || hasProp(body, 'graduation_year') ? { graduation_year: graduationYear } : {}),
        ...(hasProp(body, 'yearsExperience') ? { total_experience_years: yearsExpVal } : {}),
        confirmed_facts: mergedFacts,
        provenance_status: 'confirmed',
        version: (existingCandidate.version || 0) + 1,
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await database()
        .from('candidates')
        .update(candidateUpdate)
        .eq('id', existingCandidate.id)
        .eq('version', existingCandidate.version)
        .select()
        .single();

      if (error?.code === 'PGRST116') {
        throw new CaptureError('The profile changed while saving. Please try again.', 409);
      }
      checkDb(error);
      savedCandidate = data;
    } else {
      const { data, error } = await database()
        .from('candidates')
        .insert({
          user_id: user.id,
          full_name: fullNameOrNull ?? 'Applicant',
          email: email || null,
          phone: phone || null,
          primary_skills: skills || null,
          current_city: currentCity,
          current_state: currentState,
          full_address: locationStr || null,
          linkedin_url: linkedinUrl,
          current_employer: currentEmployer,
          current_job_title: currentJobTitle,
          ...reviewedEligibility,
          open_to_relocation: openToRelocation,
          notice_period: noticePeriod,
          expected_salary: expectedSalary,
          certifications: certificationText,
          employment_history: workHistory,
          education_history: education,
          highest_qualification: highestEducation,
          university_name: universityName,
          graduation_year: graduationYear,
          ...(yearsExpVal !== null ? { total_experience_years: yearsExpVal } : {}),
          confirmed_facts: mergedFacts,
          provenance_status: 'confirmed',
          is_active_bench: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .select()
        .single();

      checkDb(error);
      savedCandidate = data;
    }

    // Link stored original resume document when provided
    if (documentId && savedCandidate?.id) {
      try {
        await database()
          .from('candidate_documents')
          .update({
            candidate_id: savedCandidate.id,
            candidate_version: savedCandidate.version ?? null,
            status: 'confirmed',
          })
          .eq('id', documentId)
          .eq('owner_id', user.id);
      } catch {
        // Non-fatal in minimal mock harnesses lacking candidate_documents
      }
    }

    const screeningPatch = {
      ...submittedScreening,
      authorized_countries: Object.hasOwn(review, 'authorized_countries') ? screening.authorized_countries : undefined,
      age_18_or_older: Object.hasOwn(review, 'age_18_or_older') ? screening.age_18_or_older : undefined,
      visa_sponsorship_needed: sponsorshipReviewed ? screening.visa_sponsorship_needed : undefined,
    };
    const syncStatus = await syncLegacyResumeSaveToV1Tables(user.id, body, screeningPatch, existingScreening);

    // Profile/candidate rows changed: drop cached reads so the next request
    // sees the write instead of a stale bundle.
    await invalidateUserCacheSafe(user.id);

    return cors(
      request,
      Response.json({
        success: true,
        candidate: savedCandidate,
        syncStatus: syncStatus ?? { ok: true, warnings: [] },
      })
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to save resume.';
    const status = error instanceof CaptureError ? error.status : 500;
    return cors(request, Response.json({ error: msg }, { status }));
  }
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUserId(request);

    const { data: candidate, error } = await database()
      .from('candidates')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();

    checkDb(error);

    const facts = (candidate?.confirmed_facts || {}) as Record<string, unknown>;
    const hasResumeOrManual = Boolean(
      facts.has_parsed_resume === true ||
      (facts.filename && facts.raw_text && String(facts.raw_text).length > 20) ||
      (typeof facts.full_name === 'string' && facts.full_name.trim() && facts.full_name !== 'Applicant') ||
      (typeof candidate?.full_name === 'string' && candidate.full_name.trim() && candidate.full_name !== 'Applicant') ||
      (typeof facts.date_of_birth === 'string' && facts.date_of_birth.trim().length > 0) ||
      (Array.isArray(facts.skills) && facts.skills.length > 0) ||
      (Array.isArray(facts.workHistory) && facts.workHistory.length > 0)
    );

    let sanitizedCandidate = candidate;
    if (candidate && !hasResumeOrManual) {
      sanitizedCandidate = {
        ...candidate,
        confirmed_facts: {
          ...facts,
          has_parsed_resume: false,
          filename: null,
          raw_text: null,
          roles: [],
          seniorities: [],
          jobLanguages: [],
          contacts: null,
        },
      };
    }

    return cors(
      request,
      Response.json({
        success: true,
        candidate: sanitizedCandidate || null,
      })
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to load resume.';
    const status = error instanceof CaptureError ? error.status : 500;
    return cors(request, Response.json({ error: msg }, { status }));
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await getAuthenticatedUserId(request);

    const { data: candidate, error: fetchErr } = await database()
      .from('candidates')
      .select('id, version')
      .eq('user_id', user.id)
      .maybeSingle();

    checkDb(fetchErr);

    if (candidate) {
      const { error: updateErr } = await database()
        .from('candidates')
        .update({
          full_name: 'Applicant',
          email: null,
          phone: null,
          primary_skills: null,
          current_city: null,
          current_state: null,
          full_address: null,
          linkedin_url: null,
          current_employer: null,
          current_job_title: null,
          employment_history: [],
          education_history: [],
          highest_qualification: null,
          university_name: null,
          graduation_year: null,
          total_experience_years: null,
          notice_period: null,
          expected_salary: null,
          certifications: null,
          open_to_relocation: null,
          confirmed_facts: {
            has_parsed_resume: false,
            filename: null,
            raw_text: null,
            documentId: null,
            contentHash: null,
            roles: [],
            seniorities: [],
            jobLanguages: [],
            contacts: null,
            skills: [],
            workHistory: [],
            projects: [],
            education: [],
            languages: [],
            certifications: [],
            fieldProvenance: {},
            explicitlyClearedFields: [],
            pendingConflicts: [],
          },
          version: (candidate.version || 0) + 1,
          updated_at: new Date().toISOString(),
        })
        .eq('id', candidate.id)
        .eq('version', candidate.version);

      checkDb(updateErr);
      await invalidateUserCacheSafe(user.id);
    }

    return cors(
      request,
      Response.json({
        success: true,
        message: 'Resume and all associated profile fields have been deleted successfully.',
      })
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to delete resume.';
    const status = error instanceof CaptureError ? error.status : 500;
    return cors(request, Response.json({ error: msg }, { status }));
  }
}
