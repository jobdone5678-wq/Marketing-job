import { z } from 'zod';
import type { ChatCompletionResult, GenerateCompletionOptions } from './provider-client';
import { validateResumeExtraction, type ResumeExtraction } from './schemas';
import { calculateNonOverlappingExperienceYears, extractResumeLocal } from '../resumes/local-extract';
import { readResume, ResumeReadError } from '../resumes/validation';
import { parseResumeFile } from '../profile/resume-parser';
import type {
  CandidateProfileState,
  EducationEntry,
  FieldProvenanceEntry,
  ProjectEntry,
  WorkExperience,
} from '../profile/types';

export interface AiCompletionLike {
  generateChatCompletion(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    options?: GenerateCompletionOptions,
  ): Promise<ChatCompletionResult>;
}

const AiEmploymentSchema = z.object({
  employer: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  current: z.boolean().nullable().optional(),
  achievements: z.array(z.string()).max(15).optional(),
  technologies: z.array(z.string()).max(20).optional(),
  evidence: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const AiEducationSchema = z.object({
  institution: z.string().nullable().optional(),
  degree: z.string().nullable().optional(),
  specialization: z.string().nullable().optional(),
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const AiCertificationSchema = z.object({
  name: z.string(),
  issuer: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
  credentialId: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const AiProjectSchema = z.object({
  name: z.string(),
  link: z.string().nullable().optional(),
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
});

const AiResumeOutputSchema = z.object({
  full_name: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  current_city: z.string().nullable().optional(),
  current_state: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  linkedin_url: z.string().nullable().optional(),
  github_url: z.string().nullable().optional(),
  portfolio_url: z.string().nullable().optional(),
  headline: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  current_employer: z.string().nullable().optional(),
  current_job_title: z.string().nullable().optional(),
  skills: z.array(z.string()).max(60).optional(),
  languages: z.array(z.string()).max(15).optional(),
  notice_period: z.string().nullable().optional(),
  expected_salary: z.string().nullable().optional(),
  work_authorization: z.string().nullable().optional(),
  visa_status: z.string().nullable().optional(),
  employmentHistory: z.array(AiEmploymentSchema).max(40).optional(),
  educationHistory: z.array(AiEducationSchema).max(20).optional(),
  certifications: z.array(AiCertificationSchema).max(30).optional(),
  projects: z.array(AiProjectSchema).max(20).optional(),
});

type AiResumeOutput = z.infer<typeof AiResumeOutputSchema>;

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verifies that an extracted string or snippet is actually grounded in the document text
 * (or extracted hyperlink list), preventing AI hallucinations from entering the draft.
 */
export function isGroundedInDocument(
  candidateText: string | null | undefined,
  rawText: string,
  links: readonly string[] = [],
  evidenceSnippet?: string | null,
): boolean {
  const needle = normalizeForMatch(candidateText ?? '');
  if (!needle) return false;

  const haystack = normalizeForMatch(rawText);
  const linkHaystack = links.map((l) => normalizeForMatch(l)).join(' ');
  const combined = `${haystack} ${linkHaystack}`;

  if (evidenceSnippet) {
    const ev = normalizeForMatch(evidenceSnippet);
    if (!ev || !combined.includes(ev)) {
      return false;
    }
  }

  if (combined.includes(needle)) return true;

  // Allow structured multi-token checks for names, locations, or descriptions when all meaningful tokens appear.
  const tokens = needle
    .split(/[^a-z0-9@.+/#_-]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length >= 2) {
    return tokens.every((tok) => combined.includes(tok));
  }
  return false;
}

function findSnippet(rawText: string, value: string): string {
  const idx = rawText.toLowerCase().indexOf(value.trim().toLowerCase());
  if (idx < 0) return value.trim();
  const start = Math.max(0, idx - 30);
  const end = Math.min(rawText.length, idx + value.length + 60);
  return rawText.slice(start, end).replace(/\s+/g, ' ').trim();
}

export interface HybridResumeExtractOptions {
  buffer?: Buffer;
  filename: string;
  fileSize?: number;
  rawText?: string;
  links?: string[];
  client?: AiCompletionLike | null;
  ocrFn?: (pdfBuffer: Buffer, filename: string) => Promise<string>;
}

export interface HybridResumeExtractResult {
  rawText: string;
  links: string[];
  needsOcr: boolean;
  ocrUsed: boolean;
  extraction: ResumeExtraction;
  profile: CandidateProfileState;
  fieldProvenance: Record<string, FieldProvenanceEntry>;
  warnings: string[];
  model: string;
}

const HYBRID_SYSTEM_PROMPT = `You extract structured facts from a candidate resume into strict JSON.
Rules:
1. Only extract facts explicitly present in the resume text or hyperlink URLs. NEVER infer, guess, or invent missing values.
2. Never fabricate years of experience, remote/hybrid preference, relocation willingness, salary expectations, visa/work authorization, seniority, gender, race, veteran, or disability. Leave them null if unstated.
3. Return YYYY-MM or YYYY dates when stated. Keep "Present" for ongoing roles with current: true.
4. For every employment and education item, copy a verbatim evidence substring from the resume into "evidence".
5. Respond with ONLY valid JSON matching the requested schema.`;

async function runAiStructuredExtraction(
  rawText: string,
  links: readonly string[],
  client: AiCompletionLike,
): Promise<{ parsed: AiResumeOutput | null; warning?: string }> {
  const truncatedText = rawText.slice(0, 24000);
  const promptPayload = {
    instructions: 'Extract all explicitly stated candidate details, experience, education, skills, certifications, projects, and languages.',
    hyperlinks: links.slice(0, 40),
    resumeText: truncatedText,
  };

  try {
    const completion = await client.generateChatCompletion(
      [
        { role: 'system', content: HYBRID_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(promptPayload) },
      ],
      { responseFormat: 'json_prompt', temperature: 0 },
    );
    const jsonSource =
      completion.rawJson ??
      (() => {
        const clean = completion.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
        return JSON.parse(clean);
      })();
    const validated = AiResumeOutputSchema.safeParse(jsonSource);
    if (!validated.success) {
      return { parsed: null, warning: 'AI structured extraction failed schema validation; using deterministic extraction.' };
    }
    return { parsed: validated.data };
  } catch (error) {
    return {
      parsed: null,
      warning: `AI structured extraction unavailable (${error instanceof Error ? error.message : 'error'}); using deterministic extraction.`,
    };
  }
}

export async function extractResumeHybrid(
  options: HybridResumeExtractOptions,
): Promise<HybridResumeExtractResult> {
  const warnings: string[] = [];
  let rawText = options.rawText?.trim() ?? '';
  let links = [...(options.links ?? [])];
  let needsOcr = false;
  let ocrUsed = false;

  if (!rawText && options.buffer) {
    if (/\.txt$/i.test(options.filename)) {
      rawText = options.buffer.toString('utf-8').trim();
    } else {
      const readResult = await readResume(options.buffer, options.filename);
      rawText = readResult.text || '';
      links = Array.from(new Set([...links, ...(readResult.links ?? [])]));
      needsOcr = Boolean(readResult.needsOcr);
    }
  }

  if ((!rawText.trim() || needsOcr) && options.buffer && /\.pdf$/i.test(options.filename) && options.ocrFn) {
    try {
      const ocrOut = (await options.ocrFn(options.buffer, options.filename)).trim();
      if (ocrOut) {
        rawText = ocrOut;
        ocrUsed = true;
        needsOcr = false;
        warnings.push('Extracted text from scanned PDF via OCR; verify all fields carefully.');
      }
    } catch (ocrErr) {
      warnings.push(
        `OCR fallback failed (${ocrErr instanceof Error ? ocrErr.message : 'unknown error'}).`,
      );
    }
  }

  if (!rawText.trim() || needsOcr) {
    throw new ResumeReadError(
      'This PDF appears to be scanned without selectable text. Enable Vision OCR or upload a searchable PDF or DOCX.',
    );
  }

  // Stage 1: Deterministic extraction without fabricated defaults
  const textBuffer = Buffer.from(rawText, 'utf-8');
  const deterministicParsed = await parseResumeFile(
    textBuffer,
    'resume.txt',
    options.fileSize ?? options.buffer?.length ?? textBuffer.length,
    { ocrText: rawText },
  );

  const profile: CandidateProfileState = {
    ...deterministicParsed.profile,
    contacts: {
      ...deterministicParsed.profile.contacts,
      links: Array.from(new Set([...deterministicParsed.profile.contacts.links, ...links])),
    },
    cv: deterministicParsed.profile.cv
      ? {
          ...deterministicParsed.profile.cv,
          filename: options.filename,
          ocrUsed,
          needsOcr: false,
        }
      : null,
  };

  const localRaw = extractResumeLocal(rawText);
  const extraction = validateResumeExtraction(localRaw, rawText);
  warnings.push(...extraction.warnings);

  const nowIso = new Date().toISOString();
  const fieldProvenance: Record<string, FieldProvenanceEntry> = {};
  let model = 'local-parser';

  const markDraft = (key: string, evidence?: string, confidence = 0.85) => {
    fieldProvenance[key] = {
      source: 'resume_draft',
      ...(evidence ? { evidence } : {}),
      confidence,
      confirmationStatus: 'draft',
      updatedAt: nowIso,
    };
  };

  // Stage 2: Schema-constrained AI extraction & evidence verification when client is available
  if (options.client) {
    const aiOut = await runAiStructuredExtraction(rawText, links, options.client);
    if (aiOut.warning) warnings.push(aiOut.warning);
    if (aiOut.parsed) {
      model = 'hybrid-deterministic-ai';
      const ai = aiOut.parsed;

      const verifyText = (fieldKey: string, val: string | null | undefined): string | null => {
        if (!val?.trim()) return null;
        if (!isGroundedInDocument(val, rawText, links)) {
          warnings.push(`Discarded AI value for ${fieldKey}: lacked supporting text in resume.`);
          return null;
        }
        return val.trim();
      };

      const fullName = verifyText('full_name', ai.full_name);
      if (fullName && (!profile.contacts.fullName || fullName.length > profile.contacts.fullName.length)) {
        profile.contacts.fullName = fullName;
        extraction.fields.full_name = fullName;
        markDraft('contacts.fullName', findSnippet(rawText, fullName), 0.9);
      }
      const email = verifyText('email', ai.email);
      if (email && !profile.contacts.email) {
        profile.contacts.email = email.toLowerCase();
        extraction.fields.email = email.toLowerCase();
        markDraft('contacts.email', findSnippet(rawText, email), 0.95);
      }
      const phone = verifyText('phone', ai.phone);
      if (phone && !profile.contacts.phone) {
        profile.contacts.phone = phone;
        extraction.fields.phone = phone;
        markDraft('contacts.phone', findSnippet(rawText, phone), 0.95);
      }
      const loc = verifyText('location', ai.location || [ai.current_city, ai.current_state, ai.country].filter(Boolean).join(', '));
      if (loc && !profile.contacts.location) {
        profile.contacts.location = loc;
        profile.location.whereBased = loc;
        markDraft('contacts.location', findSnippet(rawText, loc), 0.85);
      }
      if (ai.current_city) {
        const c = verifyText('current_city', ai.current_city);
        if (c) extraction.fields.current_city = c;
      }
      if (ai.current_state) {
        const s = verifyText('current_state', ai.current_state);
        if (s) extraction.fields.current_state = s;
      }

      for (const linkField of [ai.linkedin_url, ai.github_url, ai.portfolio_url]) {
        const verifiedUrl = verifyText('links', linkField);
        if (verifiedUrl && !profile.contacts.links.includes(verifiedUrl)) {
          profile.contacts.links.push(verifiedUrl);
        }
      }
      if (ai.linkedin_url && isGroundedInDocument(ai.linkedin_url, rawText, links)) {
        extraction.fields.linkedin_url = ai.linkedin_url.trim();
      }

      const headline = verifyText('headline', ai.headline);
      if (headline && (!profile.headline || /\(\s*\)$/.test(profile.headline) || profile.headline.includes(' at '))) {
        profile.headline = headline;
        markDraft('headline', findSnippet(rawText, headline), 0.85);
      }
      const summary = verifyText('summary', ai.summary);
      if (summary && !profile.summary) {
        profile.summary = summary;
        markDraft('summary', summary.slice(0, 120), 0.8);
      }

      // Skills: merge verified skills without dropping deterministic matches
      if (ai.skills?.length) {
        const skillSet = new Set(profile.skills);
        for (const skill of ai.skills) {
          const clean = skill.trim();
          if (clean && isGroundedInDocument(clean, rawText, links)) {
            skillSet.add(clean);
          }
        }
        profile.skills = Array.from(skillSet);
        extraction.fields.primary_skills = profile.skills.join(', ') || null;
      }

      // Languages: only explicitly stated languages found in text
      if (ai.languages?.length) {
        const langSet = new Set(profile.languages);
        for (const lang of ai.languages) {
          const clean = lang.trim();
          if (clean && isGroundedInDocument(clean, rawText, links)) {
            langSet.add(clean);
          }
        }
        profile.languages = Array.from(langSet);
      }

      // Certifications: require certification name to be grounded
      if (ai.certifications?.length) {
        const certSet = new Set(profile.certifications);
        for (const cert of ai.certifications) {
          if (isGroundedInDocument(cert.name, rawText, links, cert.evidence)) {
            const label = [cert.name.trim(), cert.issuer?.trim(), cert.date?.trim()]
              .filter(Boolean)
              .join(' — ');
            certSet.add(label || cert.name.trim());
          }
        }
        profile.certifications = Array.from(certSet);
        extraction.fields.certifications = profile.certifications.join('; ') || null;
      }

      // Employment history: reconcile when AI recovered richer verified entries
      if (ai.employmentHistory?.length) {
        const verifiedJobs: WorkExperience[] = [];
        for (let idx = 0; idx < ai.employmentHistory.length; idx++) {
          const entry = ai.employmentHistory[idx]!;
          const evOk = entry.evidence ? isGroundedInDocument(entry.evidence, rawText, links) : true;
          const companyOk = !entry.employer || isGroundedInDocument(entry.employer, rawText, links);
          const roleOk = !entry.title || isGroundedInDocument(entry.title, rawText, links);
          if (!evOk || (!companyOk && !roleOk) || (!entry.employer && !entry.title)) continue;
          const achievements = (entry.achievements ?? []).filter((a) => isGroundedInDocument(a, rawText, links));
          const tech = (entry.technologies ?? []).filter((t) => isGroundedInDocument(t, rawText, links));
          if (tech.length) {
            const skillSet = new Set(profile.skills);
            tech.forEach((t) => skillSet.add(t));
            profile.skills = Array.from(skillSet);
          }
          verifiedJobs.push({
            id: `work_ai_${Date.now()}_${idx}`,
            company: companyOk ? entry.employer?.trim() ?? '' : '',
            role: roleOk ? entry.title?.trim() ?? '' : '',
            ...(entry.location && isGroundedInDocument(entry.location, rawText, links)
              ? { location: entry.location.trim() }
              : {}),
            ...(entry.start ? { start: entry.start.trim() } : {}),
            ...(entry.end ? { end: entry.end.trim() } : {}),
            current: Boolean(entry.current || /present|current/i.test(entry.end ?? '')),
            achievements,
          });
        }
        const existingDatedCount = profile.workHistory.filter((w) =>
          Boolean(w.start && (w.end || w.current) && w.company),
        ).length;
        const aiDatedCount = verifiedJobs.filter((w) => Boolean(w.start && (w.end || w.current))).length;
        if (
          verifiedJobs.length > profile.workHistory.length ||
          (verifiedJobs.length > 0 &&
            verifiedJobs.length === profile.workHistory.length &&
            aiDatedCount > existingDatedCount)
        ) {
          profile.workHistory = verifiedJobs;
          extraction.employmentHistory = verifiedJobs.map((w) => ({
            employer: w.company || null,
            title: w.role || null,
            start: w.start || null,
            end: w.end || null,
            location: w.location || null,
            evidence: w.company || w.role || rawText.slice(0, 80),
          }));
        }
      }

      // Education history: require institution or degree in text
      if (ai.educationHistory?.length) {
        const verifiedEdu: EducationEntry[] = [];
        for (let idx = 0; idx < ai.educationHistory.length; idx++) {
          const entry = ai.educationHistory[idx]!;
          const degOk = !entry.degree || isGroundedInDocument(entry.degree, rawText, links);
          const instOk = !entry.institution || isGroundedInDocument(entry.institution, rawText, links);
          if ((!degOk && !instOk) || (!entry.degree && !entry.institution)) continue;
          const degreeParts = [entry.degree?.trim(), entry.specialization?.trim()].filter(Boolean);
          verifiedEdu.push({
            id: `edu_ai_${Date.now()}_${idx}`,
            degree: degOk ? degreeParts.join(' — ') : '',
            institution: instOk ? entry.institution?.trim() ?? '' : '',
            year: entry.end || entry.start || '',
            yearOnly: true,
          });
        }
        if (verifiedEdu.length > profile.education.length) {
          profile.education = verifiedEdu;
          extraction.educationHistory = verifiedEdu.map((e) => ({
            degree: e.degree || null,
            institution: e.institution || null,
            start: null,
            end: e.year || null,
            evidence: e.institution || e.degree || rawText.slice(0, 80),
          }));
        }
      }

      // Projects: require name in text
      if (ai.projects?.length) {
        const verifiedProjects: ProjectEntry[] = [];
        for (let idx = 0; idx < ai.projects.length; idx++) {
          const proj = ai.projects[idx]!;
          if (!isGroundedInDocument(proj.name, rawText, links, proj.evidence)) continue;
          verifiedProjects.push({
            id: `proj_ai_${Date.now()}_${idx}`,
            name: proj.name.trim(),
            ...(proj.link && isGroundedInDocument(proj.link, rawText, links) ? { link: proj.link.trim() } : {}),
            ...(proj.start ? { start: proj.start.trim() } : {}),
            ...(proj.end ? { end: proj.end.trim() } : {}),
            ...(proj.description && isGroundedInDocument(proj.description, rawText, links)
              ? { description: proj.description.trim() }
              : {}),
          });
        }
        if (verifiedProjects.length > profile.projects.length) {
          profile.projects = verifiedProjects;
        }
      }

      // Explicit screening/compensation/visa values ONLY if directly evidenced in document
      const notice = verifyText('notice_period', ai.notice_period);
      if (notice && !extraction.fields.notice_period) extraction.fields.notice_period = notice;
      const salary = verifyText('expected_salary', ai.expected_salary);
      if (salary && !extraction.fields.expected_salary) {
        extraction.fields.expected_salary = salary;
        const numMatch = salary.replace(/,/g, '').match(/\d+(?:\.\d+)?/);
        if (numMatch && !profile.screeningAnswers.desired_salary_amount) {
          profile.screeningAnswers.desired_salary_amount = numMatch[0];
        }
      }
      const workAuth = verifyText('work_authorization', ai.work_authorization);
      if (workAuth && !extraction.fields.work_authorization) {
        extraction.fields.work_authorization = workAuth;
      }
      const visaStatus = verifyText('visa_status', ai.visa_status);
      if (visaStatus && !extraction.fields.visa_status) {
        extraction.fields.visa_status = visaStatus;
      }
    }
  }

  // Final authoritative non-overlapping experience calculation across verified employment dates
  const verifiedYears = calculateNonOverlappingExperienceYears(profile.workHistory);
  if (profile.cv) {
    profile.cv.yearsExperience = verifiedYears;
  }
  extraction.fields.total_experience_years = verifiedYears !== null ? String(verifiedYears) : null;

  if (profile.contacts.fullName && !fieldProvenance['contacts.fullName']) {
    markDraft('contacts.fullName', findSnippet(rawText, profile.contacts.fullName), 0.9);
  }
  if (profile.contacts.email && !fieldProvenance['contacts.email']) {
    markDraft('contacts.email', findSnippet(rawText, profile.contacts.email), 0.95);
  }
  if (profile.contacts.phone && !fieldProvenance['contacts.phone']) {
    markDraft('contacts.phone', findSnippet(rawText, profile.contacts.phone), 0.9);
  }
  if (profile.contacts.location && !fieldProvenance['contacts.location']) {
    markDraft('contacts.location', findSnippet(rawText, profile.contacts.location), 0.85);
  }
  if (profile.skills.length) markDraft('skills', profile.skills.slice(0, 6).join(', '), 0.9);
  if (profile.workHistory.length) markDraft('workHistory', `${profile.workHistory.length} role(s)`, 0.85);
  if (profile.education.length) markDraft('education', `${profile.education.length} entry(s)`, 0.85);
  if (profile.certifications.length) markDraft('certifications', profile.certifications.join('; '), 0.85);
  if (profile.projects.length) markDraft('projects', `${profile.projects.length} project(s)`, 0.8);
  if (profile.languages.length) markDraft('languages', profile.languages.join(', '), 0.85);

  extraction.warnings = Array.from(new Set(warnings));

  return {
    rawText,
    links,
    needsOcr: false,
    ocrUsed,
    extraction,
    profile,
    fieldProvenance,
    warnings: extraction.warnings,
    model,
  };
}
