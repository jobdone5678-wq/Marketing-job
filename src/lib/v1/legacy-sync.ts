import { upsertUserProfile } from '../identity/userprofile';
import {
  extractStructuredResume,
  normalizeContactsInput,
  parsePeriodDate,
  sanitizePeriodDate,
  type PeriodDate,
  type ResumeStructured,
} from '../candidate/resumeextract';
import { importResumeToExperienceBank } from '../candidate/experience';
import { legacyScreeningPatch, upsertMergedScreeningAnswers } from '../ingest/screeninganswers';
import { database } from '../db/admin';

export interface LegacySyncResult {
  ok: boolean;
  warnings: string[];
}

function toPeriodDate(value: unknown): PeriodDate | null {
  if (value && typeof value === 'object' && 'year' in value) {
    return sanitizePeriodDate(value as PeriodDate);
  }
  return typeof value === 'string' || typeof value === 'number'
    ? parsePeriodDate(String(value))
    : null;
}

function buildManualResumeStructured(body: Record<string, any>, rawText: string): ResumeStructured | null {
  const hasManualArrays =
    Array.isArray(body.workHistory) ||
    Array.isArray(body.education) ||
    Array.isArray(body.skills) ||
    Array.isArray(body.projects);

  if (!hasManualArrays) {
    return rawText.length >= 20 ? extractStructuredResume(rawText).resume_structured : null;
  }

  const skills = Array.isArray(body.skills)
    ? body.skills.map((s: unknown) => String(s ?? '').trim()).filter(Boolean)
    : typeof body.skills === 'string'
      ? body.skills.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean)
      : [];

  const workHistory = Array.isArray(body.workHistory) ? body.workHistory : [];
  const experience = workHistory.map((item: any) => ({
    company: String(item.company || item.employer || '').trim(),
    title: String(item.role || item.title || '').trim(),
    location: String(item.location || '').trim(),
    start: toPeriodDate(item.start),
    end: item.current ? null : toPeriodDate(item.end),
    current: Boolean(item.current),
    summary: '',
    highlights: Array.isArray(item.achievements)
      ? item.achievements.map((a: unknown) => String(a ?? '').trim()).filter(Boolean)
      : [],
    stack: [] as string[],
  }));

  const educationRows = Array.isArray(body.education) ? body.education : [];
  const education = educationRows.map((ed: any) => ({
    institution: String(ed.institution || '').trim(),
    degree: String(ed.degree || '').trim(),
    field: '',
    start: toPeriodDate(ed.start),
    end: toPeriodDate(ed.end || ed.year),
  }));

  const projectRows = Array.isArray(body.projects) ? body.projects : [];
  const projects = projectRows.map((proj: any) => ({
    name: String(proj.name || '').trim(),
    link: String(proj.link || '').trim() || null,
    highlights: proj.description ? [String(proj.description).trim()] : [],
  }));

  const fullName = String(body.contacts?.fullName ?? body.fullName ?? body.full_name ?? '').trim();
  const email = String(body.contacts?.email ?? body.email ?? '').trim();
  const phone = String(body.contacts?.phone ?? body.phone ?? '').trim();
  const location = String(body.contacts?.location ?? body.location?.whereBased ?? '').trim();
  const links = Array.isArray(body.contacts?.links)
    ? body.contacts.links.filter((l: unknown): l is string => typeof l === 'string' && /^https?:\/\//i.test(l))
    : [];

  return {
    summary: String(body.summary ?? '').trim(),
    headline: String(body.headline ?? '').trim(),
    skills,
    experience,
    education,
    projects,
    certifications: Array.isArray(body.certifications)
      ? body.certifications.map((c: unknown) => String(c ?? '').trim()).filter(Boolean)
      : [],
    languages: Array.isArray(body.languages)
      ? body.languages.map((l: unknown) => String(l ?? '').trim()).filter(Boolean)
      : [],
    contact: {
      full_name: fullName,
      email,
      phone,
      location,
      links,
    },
  } as unknown as ResumeStructured;
}

/**
 * Synchronizes reviewed screening on legacy resume saves and refreshes the
 * contact, search preference, and experience stores using the confirmed profile state
 * (never overwriting manual edits from older raw resume text).
 */
export async function syncLegacyResumeSaveToV1Tables(
  userId: string,
  body: Record<string, any>,
  confirmedScreeningPatch: unknown,
  confirmedLegacy: unknown,
): Promise<LegacySyncResult> {
  const db = database();
  const warnings: string[] = [];

  // Keep screening independent of resume extraction and experience import.
  const patch = legacyScreeningPatch(confirmedScreeningPatch, true);
  if (Object.keys(patch).length) {
    try {
      await upsertMergedScreeningAnswers(userId, patch, db, confirmedLegacy);
    } catch (err) {
      warnings.push(`Screening sync warning: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  const rawText = String(body.raw_text || body.source_text || '');
  const manualStructured = buildManualResumeStructured(body, rawText);
  const derivedLoc =
    rawText.length >= 20 && !Array.isArray(body.workHistory)
      ? extractStructuredResume(rawText).derived_location
      : null;

  try {
    const rawLinks = Array.isArray(body.contacts?.links)
      ? body.contacts.links.filter(
          (l: unknown): l is string => typeof l === 'string' && /^https?:\/\//i.test(l)
        )
      : [];
    const contacts = normalizeContactsInput({
      full_name: String(body.fullName ?? body.contacts?.fullName ?? body.full_name ?? '').slice(0, 200),
      email: String(body.email ?? body.contacts?.email ?? '').slice(0, 320),
      phone: String(body.phone ?? body.contacts?.phone ?? '').slice(0, 64),
      location: String(body.contacts?.location ?? body.location?.whereBased ?? '').slice(0, 200),
      links: rawLinks.slice(0, 20),
      ...(typeof body.headline === 'string' ? { headline: body.headline.slice(0, 300) } : {}),
      ...(typeof body.summary === 'string' ? { summary: body.summary.slice(0, 2000) } : {}),
      ...(Array.isArray(body.languages) ? { languages: body.languages } : {}),
      ...(Array.isArray(body.certifications) ? { certifications: body.certifications } : {}),
    } as Parameters<typeof normalizeContactsInput>[0]);

    const profileUpdatePayload: Record<string, unknown> = {
      candidate_contacts: contacts,
      contacts,
      full_name: contacts.full_name || null,
      phone: contacts.phone || null,
      updated_at: new Date().toISOString(),
    };

    if (manualStructured) {
      profileUpdatePayload.resume_structured = manualStructured;
      profileUpdatePayload.resume_extract_status = 'ok';
      if (derivedLoc) {
        profileUpdatePayload.resume_countries = derivedLoc.countries;
        profileUpdatePayload.resume_regions = derivedLoc.regions;
        profileUpdatePayload.resume_cities = derivedLoc.cities;
      }
    } else if (body.filename === null && rawText.length < 20) {
      profileUpdatePayload.resume_structured = {};
      profileUpdatePayload.resume_countries = [];
      profileUpdatePayload.resume_regions = [];
      profileUpdatePayload.resume_cities = [];
      profileUpdatePayload.resume_extract_status = null;
    }

    const { error: profileErr } = await db
      .from('profiles')
      .update(profileUpdatePayload)
      .eq('id', userId);
    if (profileErr) {
      warnings.push(`Profile contacts sync warning: ${profileErr.message || 'update failed'}`);
    }

    // Always synchronize search preferences and location (including explicit clears to []).
    const rawRoles: string[] = Array.isArray(body.roles) ? body.roles : [];
    const rawSkills: string[] = Array.isArray(body.skills)
      ? body.skills
      : typeof body.skills === 'string'
        ? body.skills.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean)
        : [];
    const workFormats: string[] = Array.isArray(body.location?.workFormat)
      ? body.location.workFormat
      : [];
    const workModes = workFormats
      .map((m) => m.toLowerCase().replace(/[\s-]+/g, ''))
      .filter((m) => m === 'remote' || m === 'hybrid' || m === 'onsite');

    await upsertUserProfile(
      userId,
      {
        specializations: rawRoles.slice(0, 10),
        skills: rawSkills.slice(0, 200),
        seniorities: Array.isArray(body.seniorities) ? body.seniorities : [],
        excluded_skills: Array.isArray(body.excludedSkills) ? body.excludedSkills : [],
        excluded_sources: Array.isArray(body.excludedSources) ? body.excludedSources : [],
        job_languages: Array.isArray(body.jobLanguages) ? body.jobLanguages : [],
        location_preferences: {
          work_modes: workModes,
          remote: {
            regions: Array.isArray(body.location?.regions) ? body.location.regions : [],
            countries: Array.isArray(body.location?.countries) ? body.location.countries : [],
          },
          base: {
            country:
              typeof body.country === 'string' && body.country.trim().length === 2
                ? body.country.trim().toLowerCase()
                : null,
            city: typeof body.location?.whereBased === 'string' && body.location.whereBased.trim()
              ? body.location.whereBased.trim()
              : null,
          },
          relocation: {
            open: typeof body.location?.openToRelocation === 'boolean' ? body.location.openToRelocation : false,
            regions: [],
            countries: [],
            cities: [],
          },
        },
      },
      db
    );
  } catch (err) {
    warnings.push(
      `Could not sync candidate contacts and search preferences: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }

  // Only sync Experience Bank from the confirmed/manual structured projection (never re-parse raw text over manual edits).
  if (manualStructured && (manualStructured.experience?.length || manualStructured.projects?.length)) {
    try {
      await importResumeToExperienceBank(userId, manualStructured, db);
    } catch (err) {
      warnings.push(
        `Could not import structured experience into the experience bank: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  if (warnings.length > 0) {
    console.warn('[syncLegacyResumeSaveToV1Tables] Sync completed with warnings:', warnings);
  }

  return { ok: warnings.length === 0, warnings };
}
