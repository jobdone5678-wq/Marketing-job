import type {
  ProspeoCompanyObject,
  ProspeoPersonObject,
  RelevanceClassification,
} from './types';

/**
 * Server-managed owner ID used only when a relevance ranking caller cannot supply an
 * authenticated actor ID. A UUID with no user rows resolves to the documented server
 * default AI configuration without exposing per-user credentials.
 */
const SERVER_MANAGED_RELEVANCE_ACTOR_ID = '00000000-0000-4000-8000-000000000000';

export interface RelevanceJobContext {
  title: string;
  companyName?: string | null;
  companyDomain?: string | null;
  department?: string | null;
  location?: string | null;
  description?: string | null;
}

export interface ScoredRecruiterCandidate {
  person: ProspeoPersonObject;
  company: ProspeoCompanyObject | null;
  classification: RelevanceClassification;
  score: number;
  reason: string;
  isRecruitingRole: boolean;
}

const RECRUITING_TITLE_RULES: Array<{ pattern: RegExp; weight: number; label: string }> = [
  { pattern: /\btechnical\s+recruiter\b/i, weight: 45, label: 'Technical Recruiter' },
  { pattern: /\btalent\s+acquisition\s+partner\b/i, weight: 44, label: 'Talent Acquisition Partner' },
  { pattern: /\btalent\s+acquisition\s+specialist\b/i, weight: 43, label: 'Talent Acquisition Specialist' },
  { pattern: /\btalent\s+acquisition\s+manager\b/i, weight: 42, label: 'Talent Acquisition Manager' },
  { pattern: /\brecruitment\s+manager\b/i, weight: 40, label: 'Recruitment Manager' },
  { pattern: /\bsenior\s+(?:technical\s+)?recruiter\b/i, weight: 40, label: 'Senior Recruiter' },
  { pattern: /\bcorporate\s+recruiter\b/i, weight: 38, label: 'Corporate Recruiter' },
  { pattern: /\bhr\s+business\s+partner\b|\bpeople\s+partner\b/i, weight: 34, label: 'HR Business Partner' },
  { pattern: /\btalent\s+acquisition\b|\brecruiting\s+lead\b|\bhead\s+of\s+talent\b/i, weight: 36, label: 'Talent Acquisition Lead' },
  { pattern: /\brecruiter\b|\brecruiting\b|\bsourcer\b|\btalent\s+partner\b/i, weight: 30, label: 'Recruiting Role' },
  { pattern: /\bhuman\s+resources\b|\bpeople\s+operations\b/i, weight: 18, label: 'HR / People Operations' },
];

const NON_RECRUITER_PENALTY_REGEX =
  /\b(?:sales|account\s+executive|business\s+development|marketing|customer\s+success|support\s+agent|intern)\b/i;

const DEPARTMENT_KEYWORDS: Array<{ department: string; keywords: RegExp; recruiterKeywords: RegExp }> = [
  {
    department: 'engineering',
    keywords: /\b(?:software|frontend|backend|full[- ]?stack|platform|devops|sre|cloud|security|qa|mobile|systems|infrastructure|engineer|developer)\b/i,
    recruiterKeywords: /\b(?:tech|technical|engineering|software|product\s*&\s*eng|r&d|it\s+recruit)\b/i,
  },
  {
    department: 'data',
    keywords: /\b(?:data\s+scientist|data\s+engineer|machine\s+learning|ml\b|ai\b|analytics|bi\b)\b/i,
    recruiterKeywords: /\b(?:tech|technical|data|ai|analytics|engineering)\b/i,
  },
  {
    department: 'product',
    keywords: /\b(?:product\s+manager|product\s+owner|product\s+lead|ux|ui|designer|design)\b/i,
    recruiterKeywords: /\b(?:product|design|tech|technical|g&a|corporate)\b/i,
  },
  {
    department: 'sales',
    keywords: /\b(?:account\s+executive|sales|sdr|bdr|revenue|partnerships)\b/i,
    recruiterKeywords: /\b(?:gtm|sales|commercial|business|revenue|corporate)\b/i,
  },
  {
    department: 'marketing',
    keywords: /\b(?:marketing|growth|content|brand|seo|demand\s+gen)\b/i,
    recruiterKeywords: /\b(?:gtm|marketing|commercial|corporate)\b/i,
  },
  {
    department: 'finance',
    keywords: /\b(?:finance|accounting|controller|fp&a|audit|tax)\b/i,
    recruiterKeywords: /\b(?:g&a|finance|corporate|business)\b/i,
  },
];

export function inferJobDepartment(jobTitle: string, category?: string | null): string {
  const combined = `${jobTitle} ${category || ''}`;
  for (const entry of DEPARTMENT_KEYWORDS) {
    if (entry.keywords.test(combined)) {
      return entry.department;
    }
  }
  return 'general';
}

function normalizeDomain(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  return trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
}

function normalizeText(raw: string | null | undefined): string {
  return (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function companiesMatch(
  jobCompanyName: string | null | undefined,
  jobDomain: string | null | undefined,
  candidateCompanyName: string | null | undefined,
  candidateWebsite: string | null | undefined,
): { exactDomain: boolean; nameMatch: boolean } {
  const jDom = normalizeDomain(jobDomain);
  const cDom = normalizeDomain(candidateWebsite);
  const exactDomain = Boolean(jDom && cDom && (jDom === cDom || cDom.endsWith(`.${jDom}`) || jDom.endsWith(`.${cDom}`)));

  const jName = normalizeText(jobCompanyName);
  const cName = normalizeText(candidateCompanyName);
  const nameMatch = Boolean(
    jName &&
      cName &&
      (jName === cName ||
        (jName.length >= 4 && cName.includes(jName)) ||
        (cName.length >= 4 && jName.includes(cName))),
  );

  return { exactDomain, nameMatch };
}

function hasExplicitJobSpecificEvidence(
  person: ProspeoPersonObject,
  job: RelevanceJobContext,
): { matched: boolean; evidenceReason: string | null } {
  const jd = normalizeText(job.description);
  if (!jd) return { matched: false, evidenceReason: null };

  const fullName = normalizeText(person.full_name || `${person.first_name || ''} ${person.last_name || ''}`);
  if (fullName.length >= 5 && jd.includes(fullName)) {
    return {
      matched: true,
      evidenceReason: 'Named directly in the job description',
    };
  }

  return { matched: false, evidenceReason: null };
}

function isPotentialHiringManager(titleText: string, department: string): boolean {
  if (!/\b(?:hiring\s+manager|engineering\s+manager|vp\s+of|director\s+of|head\s+of)\b/i.test(titleText)) {
    return false;
  }
  const deptRule = DEPARTMENT_KEYWORDS.find((d) => d.department === department);
  if (!deptRule) return false;
  return deptRule.keywords.test(titleText);
}

export function scoreAndClassifyRecruiterProfile(
  job: RelevanceJobContext,
  person: ProspeoPersonObject,
  company: ProspeoCompanyObject | null,
): ScoredRecruiterCandidate {
  const titleText = `${person.current_job_title || ''} ${person.headline || ''}`.trim();
  const department = job.department || inferJobDepartment(job.title);
  const reasons: string[] = [];

  let score = 0;
  let isRecruitingRole = false;

  for (const rule of RECRUITING_TITLE_RULES) {
    if (rule.pattern.test(titleText)) {
      score += rule.weight;
      isRecruitingRole = true;
      reasons.push(rule.label);
      break;
    }
  }

  if (!isRecruitingRole && NON_RECRUITER_PENALTY_REGEX.test(titleText)) {
    score -= 25;
  }

  const companyCmp = companiesMatch(
    job.companyName,
    job.companyDomain,
    company?.name,
    company?.website,
  );
  if (companyCmp.exactDomain) {
    score += 30;
    reasons.push('Exact company domain match');
  } else if (companyCmp.nameMatch) {
    score += 20;
    reasons.push('Company name match');
  } else {
    score -= 20;
  }

  const deptRule = DEPARTMENT_KEYWORDS.find((d) => d.department === department);
  const matchesDepartment = Boolean(deptRule && deptRule.recruiterKeywords.test(titleText));
  if (matchesDepartment && isRecruitingRole) {
    score += 15;
    reasons.push(`Department match (${department})`);
  }

  if (job.location && person.location) {
    const jobLoc = normalizeText(job.location);
    const candCountry = normalizeText(person.location.country);
    const candCity = normalizeText(person.location.city);
    const candCode = normalizeText(person.location.country_code);
    if (
      (candCity && jobLoc.includes(candCity)) ||
      (candCountry && jobLoc.includes(candCountry)) ||
      (candCode && jobLoc.split(' ').includes(candCode))
    ) {
      score += 10;
      reasons.push('Location alignment');
    }
  }

  const explicitEvidence = hasExplicitJobSpecificEvidence(person, job);
  const hiringManagerMatch = isPotentialHiringManager(titleText, department);

  let classification: RelevanceClassification = 'UNVERIFIED';

  if (explicitEvidence.matched && (companyCmp.exactDomain || companyCmp.nameMatch)) {
    classification = 'JOB_SPECIFIC';
    score += 25;
    if (explicitEvidence.evidenceReason) reasons.push(explicitEvidence.evidenceReason);
  } else if (
    isRecruitingRole &&
    matchesDepartment &&
    (companyCmp.exactDomain || companyCmp.nameMatch)
  ) {
    classification = 'DEPARTMENT_RECRUITER';
  } else if (isRecruitingRole && (companyCmp.exactDomain || companyCmp.nameMatch)) {
    classification = 'COMPANY_RECRUITER';
  } else if (isRecruitingRole) {
    classification = 'GENERAL_RECRUITMENT';
  } else if (hiringManagerMatch && explicitEvidence.matched && companyCmp.exactDomain) {
    // Only classify as Hiring Manager / JOB_SPECIFIC when backed by job-specific evidence
    classification = 'JOB_SPECIFIC';
    score += 20;
    reasons.push('Supported hiring manager match');
  }

  return {
    person,
    company,
    classification,
    score: Math.max(0, Math.min(100, score)),
    reason: reasons.join(' · ') || 'General professional profile',
    isRecruitingRole,
  };
}

export function rankRecruiterProfiles(
  job: RelevanceJobContext,
  items: Array<{ person: ProspeoPersonObject; company: ProspeoCompanyObject | null }>,
): ScoredRecruiterCandidate[] {
  const scored = items.map((item) =>
    scoreAndClassifyRecruiterProfile(job, item.person, item.company),
  );

  scored.sort((a, b) => {
    const rankOrder: Record<RelevanceClassification, number> = {
      JOB_SPECIFIC: 5,
      DEPARTMENT_RECRUITER: 4,
      COMPANY_RECRUITER: 3,
      GENERAL_RECRUITMENT: 2,
      UNVERIFIED: 1,
    };
    const classDiff = rankOrder[b.classification] - rankOrder[a.classification];
    if (classDiff !== 0) return classDiff;
    return b.score - a.score;
  });

  return scored;
}

/**
 * Strips prompt-injection vectors from untrusted job titles/descriptions or profile headlines
 * before optional AI tie-breaking. Never includes candidate resumes or personal emails.
 */
export function sanitizeForRelevancePrompt(value: string | null | undefined, maxLen = 200): string {
  if (!value) return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ignore\s+(?:all\s+)?previous\s+instructions/gi, '[filtered]')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Optional AI relevance tie-breaker used ONLY when deterministic scoring has multiple tied
 * recruiting candidates and server AI credentials are configured.
 * Sends zero candidate resumes, private profiles, or contact PII.
 */
export async function refineRelevanceRankingWithAI(
  job: RelevanceJobContext,
  candidates: ScoredRecruiterCandidate[],
  options?: {
    maxToSelect?: number;
    providerCall?: (prompt: string) => Promise<string>;
    /** Authenticated workspace owner/actor for unified provider resolution. */
    actorId?: string;
    db?: unknown;
  },
): Promise<ScoredRecruiterCandidate[]> {
  if (candidates.length <= 1) return candidates;

  // Only invoke AI if top candidates are tied within 5 points
  const topScore = candidates[0].score;
  const tiedTop = candidates.filter((c) => topScore - c.score <= 5);
  if (tiedTop.length <= 1) return candidates;

  const limit = Math.min(options?.maxToSelect ?? 2, candidates.length);
  const candidateSummaries = candidates.slice(0, 8).map((c) => ({
    person_id: c.person.person_id,
    title: sanitizeForRelevancePrompt(c.person.current_job_title || c.person.headline, 120),
    company: sanitizeForRelevancePrompt(c.company?.name, 80),
    deterministic_class: c.classification,
    score: c.score,
  }));

  const prompt = [
    'Rank the existing recruiting contacts below for relevance to this job opening.',
    'RULES: Return JSON ONLY as {"ordered_person_ids": string[]}.',
    'ONLY select from the provided person_id values. Never invent names, emails, or claims.',
    `Job Title: ${sanitizeForRelevancePrompt(job.title, 120)}`,
    `Department: ${sanitizeForRelevancePrompt(job.department || inferJobDepartment(job.title), 40)}`,
    `Company: ${sanitizeForRelevancePrompt(job.companyName, 80)}`,
    `Candidates JSON: ${JSON.stringify(candidateSummaries)}`,
  ].join('\n');

  try {
    let rawText = '';
    if (options?.providerCall) {
      rawText = await options.providerCall(prompt);
    } else {
      const { resolveProviderClient } = await import('@/lib/ai/autofill-orchestrator');
      const actorId = options?.actorId?.trim() || SERVER_MANAGED_RELEVANCE_ACTOR_ID;
      const client = await resolveProviderClient(actorId, {
        ...(options?.db ? { db: options.db } : {}),
        task: 'relevance_rank',
      });
      const res = await client.generateChatCompletion(
        [
          {
            role: 'system',
            content:
              'You rank pre-verified recruiter profiles strictly by title and department fit. Output JSON only.',
          },
          { role: 'user', content: prompt },
        ],
        {
          responseFormat: 'json_prompt',
          temperature: 0,
          maxTokens: 300,
          timeoutMs: 8000,
          maxRetries: 0,
        },
      );
      rawText = res.text;
    }

    const parsed = JSON.parse(rawText.replace(/```json|```/g, '').trim()) as {
      ordered_person_ids?: unknown;
    };
    if (!Array.isArray(parsed.ordered_person_ids)) return candidates;

    const byId = new Map(candidates.map((c) => [c.person.person_id, c]));
    const reordered: ScoredRecruiterCandidate[] = [];
    const seen = new Set<string>();
    for (const rawId of parsed.ordered_person_ids) {
      if (typeof rawId !== 'string' || seen.has(rawId)) continue;
      const match = byId.get(rawId);
      if (match) {
        seen.add(rawId);
        reordered.push(match);
      }
    }
    for (const item of candidates) {
      if (!seen.has(item.person.person_id)) {
        reordered.push(item);
      }
    }
    return reordered.slice(0, Math.max(limit, reordered.length));
  } catch {
    return candidates;
  }
}
