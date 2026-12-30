import { baseCountry } from '@/lib/profile/base-country';
import { profileAccess } from '@/lib/auth/profile-access';
import { isUnreviewedResume } from '@/lib/candidate/confirmed-facts';
import { splitFullName } from '@/lib/candidate/resumeextract';
import { checkDb, database } from '@/lib/db/admin';
import { cors } from '@/lib/http/cors';
import { etagMatches, profileRevisionEtag } from '@/lib/http/etag';
import { getScreeningAnswers, resolveAutofillScreening } from '@/lib/ingest/screeninganswers';
import * as v1Auth from '@/lib/v1/auth';

const corsOptions = { methods: 'GET, OPTIONS', credentials: false };
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const yesNo = (value: boolean | null) => (value === null ? '' : value ? 'Yes' : 'No');

// Optional: VM-based unit tests load this module with a fixed dependency map.
// When the cache module is not provided, the route falls back to direct assembly.
function cacheModule(): typeof import('@/lib/db/cache') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@/lib/db/cache') as typeof import('@/lib/db/cache') | undefined;
    return mod && typeof mod.cached === 'function' ? mod : null;
  } catch {
    return null;
  }
}

// Optional: VM-based unit tests load this module with a fixed dependency map.
// When route timing is not provided, responses skip Server-Timing.
function routeTimingModule(): typeof import('@/lib/http/route-timing') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@/lib/http/route-timing') as typeof import('@/lib/http/route-timing') | undefined;
    return mod && mod.ROUTE_TIMING_READY === true && typeof mod.withRouteTiming === 'function' ? mod : null;
  } catch {
    return null;
  }
}

function structuredLocation(facts: Record<string, unknown>): Record<string, unknown> | null {
  return facts.location && typeof facts.location === 'object' ? (facts.location as Record<string, unknown>) : null;
}

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

type ResolvedBearer = { userId: string; profile: Record<string, unknown> | null };

class ProfileForbiddenError extends Error {
  constructor() {
    super('An active candidate account is required.');
  }
}

async function assembleAutofillProfile(resolved: ResolvedBearer) {
  const userId = resolved.userId;
  const db = database();
  const [profileResult, candidates, typedScreening] = await Promise.all([
    resolved.profile
      ? Promise.resolve({ data: resolved.profile, error: null })
      : db
          .from('profiles')
          .select('email, role, status, full_name, candidate_contacts')
          .eq('id', userId)
          .maybeSingle(),
    db
      .from('candidates')
      .select('id, version, updated_at, confirmed_facts, full_name, email, phone, linkedin_url, current_city, current_state, full_address, education_history, university_name, highest_qualification, graduation_year, employment_history, current_employer, current_job_title, certifications')
      .eq('user_id', userId)
      .eq('provenance_status', 'confirmed')
      .order('updated_at', { ascending: false })
      .order('id')
      .limit(50),
    getScreeningAnswers(userId, db),
  ]);
  checkDb(profileResult.error);
  const profile = profileResult.data;
  if (!profile || !profileAccess(profile as { role: string; status: string })) {
    throw new ProfileForbiddenError();
  }
  checkDb(candidates.error);
  const candidate = candidates.data?.find((row) => !isUnreviewedResume(row.confirmed_facts ?? {}));
  const facts: Record<string, unknown> = candidate?.confirmed_facts ?? {};
  const clearedSet = new Set<string>(
    Array.isArray(facts.explicitlyClearedFields)
      ? facts.explicitlyClearedFields.map((k: unknown) => String(k))
      : [],
  );
  const isCleared = (factKey: string, pathKey?: string) =>
    (pathKey ? clearedSet.has(pathKey) : false) ||
    (Object.hasOwn(facts, factKey) && (facts[factKey] === '' || facts[factKey] === null));

  const screening = resolveAutofillScreening(typedScreening, facts.screeningAnswers);
  const cfContacts = facts.contacts && typeof facts.contacts === 'object' ? (facts.contacts as Record<string, unknown>) : null;
  const profileContacts = (profile as Record<string, unknown>).candidate_contacts &&
    typeof (profile as Record<string, unknown>).candidate_contacts === 'object'
    ? ((profile as Record<string, unknown>).candidate_contacts as Record<string, unknown>)
    : null;
  const realName = isCleared('full_name', 'contacts.fullName')
    ? ''
    : [
        text(facts.full_name),
        text(cfContacts?.fullName),
        text(cfContacts?.full_name),
        text(candidate?.full_name),
        text(profileContacts?.full_name),
        text((profile as Record<string, unknown>).full_name),
      ].find((name) => name && name.toLowerCase() !== 'applicant') || '';
  const fullName = realName || (isCleared('full_name', 'contacts.fullName') ? '' : text(facts.full_name) || text(candidate?.full_name));
  const { first_name, last_name } = splitFullName(fullName);
  const rawPrefFull =
    isCleared('preferred_name', 'contacts.preferredName') || isCleared('preferred_full_name')
      ? ''
      : [
          text(facts.preferred_full_name),
          text(facts.preferred_name),
          text(cfContacts?.preferredName),
          text(cfContacts?.preferred_name),
          text(profileContacts?.preferred_name),
          text((candidate as Record<string, unknown> | undefined)?.preferred_name),
        ].find(Boolean) || '';
  const rawPrefFirst = isCleared('preferred_first_name', 'contacts.preferredName')
    ? ''
    : [
        text(facts.preferred_first_name),
        text(cfContacts?.preferredFirstName),
        text(cfContacts?.preferred_first_name),
        text(profileContacts?.preferred_first_name),
        text((candidate as Record<string, unknown> | undefined)?.preferred_first_name),
      ].find(Boolean) || '';
  const rawPrefLast = isCleared('preferred_last_name', 'contacts.preferredName')
    ? ''
    : [
        text(facts.preferred_last_name),
        text(cfContacts?.preferredLastName),
        text(cfContacts?.preferred_last_name),
        text(profileContacts?.preferred_last_name),
        text((candidate as Record<string, unknown> | undefined)?.preferred_last_name),
      ].find(Boolean) || '';
  const splitPref = rawPrefFull ? splitFullName(rawPrefFull) : { first_name: '', last_name: '' };
  const preferred_first_name = rawPrefFirst || splitPref.first_name;
  const preferred_last_name = rawPrefLast || splitPref.last_name;
  const preferred_name = rawPrefFull || [preferred_first_name, preferred_last_name].filter(Boolean).join(' ');
  const salary = clearedSet.has('screeningAnswers.desired_salary_amount') && typedScreening.updated_at == null ? null : screening.desired_salary_amount;
  const salaryPeriod = screening.desired_salary_period;
  const noticeDays = clearedSet.has('screeningAnswers.notice_period_days') && typedScreening.updated_at == null ? null : screening.notice_period_days;
  const state = isCleared('current_state')
    ? ''
    : text(facts.current_state) || text(candidate?.current_state);
  const savedLocation = isCleared('full_address', 'contacts.location') && isCleared('location', 'location.whereBased')
    ? ''
    : text(structuredLocation(facts)?.whereBased) ||
      text(facts.location) || text(facts.full_address) || text(candidate?.full_address) ||
      [text(facts.current_city) || text(candidate?.current_city), state].filter(Boolean).join(', ');
  const country = baseCountry(text(facts.country) || text(facts.current_country), savedLocation, state) ?? '';
  const intendedWorkCountry = baseCountry(facts.intended_work_country, undefined) ?? country;

  return {
    meta: {
      candidateId: candidate?.id ?? null,
      profileRevision: typeof candidate?.version === 'number' ? candidate.version : null,
      updatedAt: candidate?.updated_at ?? null,
      screening: {
        age_18_or_older: screening.age_18_or_older,
        notice_period_days: noticeDays,
        willing_to_relocate: screening.willing_to_relocate,
        visa_sponsorship_needed: screening.visa_sponsorship_needed,
        desired_salary_amount: salary,
        desired_salary_currency: screening.desired_salary_currency,
        desired_salary_period: salaryPeriod,
      },
    },
    data: {
      full_name: fullName,
      date_of_birth: isCleared('date_of_birth', 'date_of_birth') ? '' : text(facts.date_of_birth),
      first_name: Object.hasOwn(facts, 'first_name') ? text(facts.first_name) : first_name,
      last_name: Object.hasOwn(facts, 'last_name') ? text(facts.last_name) : last_name,
      preferred_name,
      preferred_first_name,
      preferred_last_name,
      email: isCleared('email', 'contacts.email')
        ? ''
        : Object.hasOwn(facts, 'email')
          ? text(facts.email)
          : text(cfContacts?.email) || text(candidate?.email) || text(profile.email),
      phone: isCleared('phone', 'contacts.phone')
        ? ''
        : text(facts.phone) || text(cfContacts?.phone) || text((candidate as Record<string, unknown> | undefined)?.phone),
      location: isCleared('full_address', 'contacts.location') && isCleared('current_city', 'location.whereBased')
        ? ''
        : Object.hasOwn(facts, 'full_address')
          ? text(facts.full_address)
          : text(facts.location) ||
            [text(facts.current_city), text(facts.current_state)].filter(Boolean).join(', ') ||
            text(structuredLocation(facts)?.whereBased) ||
            text(cfContacts?.location) ||
            [text((candidate as Record<string, unknown> | undefined)?.current_city), text((candidate as Record<string, unknown> | undefined)?.current_state)].filter(Boolean).join(', ') ||
            text((candidate as Record<string, unknown> | undefined)?.full_address),
      state,
      country,
      postal_code: text(facts.zip_code) || text(facts.postal_code),
      intended_work_country: intendedWorkCountry,
      linkedin: isCleared('linkedin_url', 'contacts.links')
        ? ''
        : text(facts.linkedin_url) || text((candidate as Record<string, unknown> | undefined)?.linkedin_url),
      github: isCleared('github_url', 'contacts.links') ? '' : text(facts.github_url),
      portfolio: isCleared('website', 'contacts.links')
        ? ''
        : Object.hasOwn(facts, 'portfolio_url')
          ? text(facts.portfolio_url)
          : text(facts.website),
      authorized_countries: screening.authorized_countries?.join(', ').toUpperCase() ?? '',
      visa_sponsorship_needed: yesNo(screening.visa_sponsorship_needed),
      desired_salary:
        salary == null
          ? ''
          : [salary, screening.desired_salary_currency, salaryPeriod && `per ${salaryPeriod}`]
              .filter(Boolean)
              .join(' '),
      notice_period: noticeDays == null ? '' : `${noticeDays} ${noticeDays === 1 ? 'day' : 'days'}`,
      willing_to_relocate: yesNo(screening.willing_to_relocate),
      age_18_or_older: yesNo(screening.age_18_or_older),
      ...(() => {
        const eduArr = Array.isArray(facts.education)
          ? (facts.education as Array<Record<string, unknown>>)
          : Array.isArray((candidate as Record<string, unknown> | undefined)?.education_history)
            ? ((candidate as Record<string, unknown>).education_history as Array<Record<string, unknown>>)
            : [];
        const empArr = Array.isArray(facts.workHistory)
          ? (facts.workHistory as Array<Record<string, unknown>>)
          : Array.isArray((candidate as Record<string, unknown> | undefined)?.employment_history)
            ? ((candidate as Record<string, unknown>).employment_history as Array<Record<string, unknown>>)
            : [];
        const certRaw = Object.hasOwn(facts, 'certifications')
          ? facts.certifications
          : (candidate as Record<string, unknown> | undefined)?.certifications;
        const certs = Array.isArray(certRaw)
          ? certRaw.map((c) => text(c)).filter(Boolean)
          : typeof certRaw === 'string' && certRaw.trim()
            ? certRaw.split(/[;\n]+/).map((c) => c.trim()).filter(Boolean)
            : [];
        const edu = eduArr.map((ed) => ({
          institution: text(ed?.institution) || text(ed?.school),
          degree: text(ed?.degree),
          major: text(ed?.major) || text(ed?.field_of_study),
          year: text(ed?.year) || (typeof ed?.year === 'number' ? String(ed.year) : ''),
          start: text(ed?.start),
          end: text(ed?.end),
        })).filter((ed) => ed.institution || ed.degree || ed.major || ed.year);
        const emp = empArr.map((e) => ({
          employer: text(e?.employer) || text(e?.company),
          title: text(e?.title) || text(e?.role),
          location: text(e?.location),
          start: text(e?.start),
          end: text(e?.end),
          ...(typeof e?.current === 'boolean'
            ? { current: e.current }
            : typeof e?.is_current === 'boolean'
              ? { current: e.is_current }
              : {}),
        })).filter((e) => e.employer || e.title);
        const univ = isCleared('university_name', 'education') ? '' : text((candidate as Record<string, unknown> | undefined)?.university_name) || edu[0]?.institution || '';
        const deg = isCleared('highest_qualification', 'education') ? '' : text((candidate as Record<string, unknown> | undefined)?.highest_qualification) || edu[0]?.degree || '';
        const maj = clearedSet.has('education') ? '' : text(facts.major) || text(facts.field_of_study) || edu[0]?.major || '';
        const gradYear = clearedSet.has('education') ? '' : text((candidate as Record<string, unknown> | undefined)?.graduation_year) || edu[0]?.year || '';
        const currEmp = clearedSet.has('workHistory') ? '' : text((candidate as Record<string, unknown> | undefined)?.current_employer) || emp[0]?.employer || '';
        const currTitle = clearedSet.has('workHistory') ? '' : text((candidate as Record<string, unknown> | undefined)?.current_job_title) || emp[0]?.title || '';
        return {
          ...(univ ? { university: univ } : {}),
          ...(deg ? { degree: deg } : {}),
          ...(maj ? { major: maj } : {}),
          ...(gradYear ? { graduation_year: gradYear } : {}),
          ...(currEmp ? { current_employer: currEmp } : {}),
          ...(currTitle ? { current_job_title: currTitle } : {}),
          ...(!clearedSet.has('certifications') && certs.length ? { certifications: certs } : {}),
          ...(!clearedSet.has('education') && edu.length ? { education_history: edu } : {}),
          ...(!clearedSet.has('workHistory') && emp.length ? { employment_history: emp } : {}),
        };
      })(),
    },
  };
}

function appendVary(response: Response, value: string) {
  const current = response.headers.get('vary');
  if (!current) {
    response.headers.set('Vary', value);
    return;
  }
  const parts = current
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.some((part) => part.toLowerCase() === value.toLowerCase())) return;
  response.headers.set('Vary', [...parts, value].join(', '));
}

async function readProfile(request: Request, markAuth: () => void): Promise<Response> {
  const resolved =
    typeof v1Auth.resolveV1BearerCredential === 'function'
      ? await v1Auth.resolveV1BearerCredential(
          request,
          'email,role,status,full_name,candidate_contacts'
        )
      : await v1Auth.resolveV1UserId(request, undefined, { bearerOnly: true }).then((userId) =>
          userId ? { userId, profile: null } : null
        );
  if (!resolved) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  markAuth();

  const userId = resolved.userId;
  const load = () => assembleAutofillProfile(resolved);
  const cache = cacheModule();
  let body: Awaited<ReturnType<typeof assembleAutofillProfile>>;
  try {
    body = cache
      ? await cache.cached(cache.CACHE_KEYS.autofillProfile(userId), load, { ttlSeconds: 30 })
      : await load();
  } catch (error) {
    if (error instanceof ProfileForbiddenError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    throw error;
  }

  const etag = profileRevisionEtag(body.meta.profileRevision);
  const headers = {
    ETag: etag,
    'Cache-Control': 'private, max-age=0, must-revalidate',
    Vary: 'Authorization',
  };
  if (etagMatches(request.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return Response.json(body, { status: 200, headers });
}

export async function GET(request: Request) {
  const run = async (markAuth: () => void): Promise<Response> => {
    let response: Response;
    try {
      response = await readProfile(request, markAuth);
    } catch (error) {
      response = v1Auth.v1ErrorResponse(error);
    }
    if (response.status >= 400) {
      response.headers.set('Cache-Control', 'no-store');
    }
    const corsResponse = cors(request, response, corsOptions);
    if (response.status === 200 || response.status === 304) {
      appendVary(corsResponse, 'Authorization');
    }
    return corsResponse;
  };
  const timing = routeTimingModule();
  return timing ? timing.withRouteTiming(run) : run(() => {});
}
