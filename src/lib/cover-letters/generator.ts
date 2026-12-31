import { createHash } from 'node:crypto';
import { OrchestratorError, resolveProviderClient } from '../ai/autofill-orchestrator';
import {
  formatModelUnavailableMessage,
  formatPaymentRequiredMessage,
  isModelUnavailableError,
  isPaymentRequiredError,
  type AiErrorSourceContext,
} from '../ai/error-utils';
import { ProviderError, stripMarkdownFences, type ChatMessage, type GenerateCompletionOptions } from '../ai/provider-client';
import type { DnsLookupFn } from '../ai/ssrf-guard';
import { cached as cachedValue, cacheGet, cacheSet, CACHE_KEYS } from '../db/cache';
import { readResume } from '../resumes/validation';
import {
  assembleCandidateTruthContext,
  resolveCandidateOriginalResume,
} from './candidate-context';
import {
  CoverLetterError,
  GeneratedCoverLetterSchema,
  type CandidateTruthContext,
  type CoverLetterDbClient,
  type GenerateCoverLetterRequest,
  type GeneratedCoverLetter,
} from './types';

export const COVER_LETTER_GENERATION_TIMEOUT_MS = 65_000;
const FIRST_ATTEMPT_TIMEOUT_MS = 32_000;

export interface CoverLetterProviderClient {
  generateChatCompletion: (
    messages: ChatMessage[],
    options?: GenerateCompletionOptions,
  ) => Promise<{ text: string; rawJson?: unknown }>;
}

export interface GenerateCoverLetterOptions {
  db?: CoverLetterDbClient;
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  providerClient?: CoverLetterProviderClient;
  nowYear?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStage?: (stage: 'preparing' | 'drafting' | 'verifying' | 'cached') => void;
}

export interface GenerateCoverLetterResult extends GeneratedCoverLetter {
  providerMode: string;
  warning: string | null;
}

const PLACEHOLDER_REGEX =
  /\[(?:your name|company(?: name)?|job title|role|hiring manager|recipient(?: name)?|date|skills?|insert[^\]]*|todo[^\]]*|tbd)\]|\b(?:INSERT_[A-Z0-9_]+|TBD)\b/i;

function buildTruthCorpus(truth: CandidateTruthContext): string {
  const parts: string[] = [];
  if (truth.candidateName) parts.push(truth.candidateName);
  if (truth.email) parts.push(truth.email);
  if (truth.location) parts.push(truth.location);
  if (truth.summary) parts.push(truth.summary);
  if (truth.skills.length) parts.push(truth.skills.join(' '));
  for (const emp of truth.employments) {
    parts.push(emp.employer, emp.role, emp.location || '', emp.start || '', emp.end || '', emp.summary || '');
    parts.push(...emp.highlights);
  }
  for (const proj of truth.projects) {
    parts.push(proj.name, proj.description || '', ...proj.skills);
  }
  for (const ed of truth.education) {
    parts.push(ed.institution, ed.degree || '', ed.field || '', ed.year || '');
  }
  if (truth.certifications.length) parts.push(...truth.certifications);
  if (truth.resumeTextExcerpt) parts.push(truth.resumeTextExcerpt);
  return parts.join('\n').toLowerCase();
}

export function verifyCoverLetterGrounding(
  generated: GeneratedCoverLetter,
  truth: CandidateTruthContext,
  options?: { nowYear?: number },
): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const fullText = `${generated.subject}\n${generated.coverLetter}`;

  if (PLACEHOLDER_REGEX.test(fullText)) {
    reasons.push('Generated text contains unfilled template placeholders.');
  }

  const truthCorpus = buildTruthCorpus(truth);
  const currentYear = options?.nowYear ?? new Date().getFullYear();

  // Verify year-duration claims (e.g. "7 years", "10+ years") against candidate truth
  const yearClaimRegex = /\b(\d{1,2})\+?\s*(?:-|\s)?years?(?:\s+of)?\b/gi;
  let match: RegExpExecArray | null;
  while ((match = yearClaimRegex.exec(generated.coverLetter)) !== null) {
    const num = match[1];
    if (!truthCorpus.includes(num)) {
      reasons.push(`Claimed duration "${match[0]}" is not supported by candidate records.`);
    }
  }

  // Verify percentage and currency metrics against candidate truth
  const metricRegex = /(?:\$\s?\d[\d,.]*[kmb]?|\b\d+(?:\.\d+)?%)/gi;
  while ((match = metricRegex.exec(generated.coverLetter)) !== null) {
    const normalizedToken = match[0].toLowerCase().replace(/\s+/g, '');
    const numericCore = normalizedToken.replace(/[^0-9.]/g, '');
    if (
      numericCore &&
      !truthCorpus.includes(normalizedToken) &&
      !truthCorpus.includes(numericCore)
    ) {
      reasons.push(`Metric "${match[0]}" is not present in candidate records.`);
    }
  }

  // Verify 4-digit historical years mentioned in letter (allow current/next year)
  const calendarYearRegex = /\b(19\d{2}|20\d{2})\b/g;
  while ((match = calendarYearRegex.exec(generated.coverLetter)) !== null) {
    const yr = Number(match[1]);
    if (yr < currentYear - 1 && !truthCorpus.includes(match[1])) {
      reasons.push(`Year "${match[1]}" is not present in candidate records.`);
    }
  }

  return { valid: reasons.length === 0, reasons };
}

function formatTruthForPrompt(truth: CandidateTruthContext): string {
  const lines: string[] = [];
  if (truth.candidateName) lines.push(`Candidate Name: ${truth.candidateName}`);
  if (truth.location) lines.push(`Location: ${truth.location}`);
  if (truth.summary) lines.push(`Summary: ${truth.summary}`);
  if (truth.skills.length) lines.push(`Verified Skills: ${truth.skills.join(', ')}`);
  if (truth.employments.length) {
    lines.push('Verified Employment History:');
    for (const emp of truth.employments) {
      const period = [emp.start, emp.end].filter(Boolean).join(' to ');
      lines.push(`- ${emp.role} at ${emp.employer}${period ? ` (${period})` : ''}`);
      if (emp.summary) lines.push(`  Summary: ${emp.summary}`);
      for (const h of emp.highlights) {
        lines.push(`  * ${h}`);
      }
    }
  }
  if (truth.projects.length) {
    lines.push('Verified Projects:');
    for (const p of truth.projects) {
      lines.push(
        `- ${p.name}${p.description ? `: ${p.description}` : ''}${p.skills.length ? ` [${p.skills.join(', ')}]` : ''}`,
      );
    }
  }
  if (truth.education.length) {
    lines.push('Verified Education:');
    for (const ed of truth.education) {
      lines.push(
        `- ${[ed.degree, ed.field, ed.institution, ed.year].filter(Boolean).join(', ')}`,
      );
    }
  }
  if (truth.certifications.length) {
    lines.push(`Verified Certifications: ${truth.certifications.join(', ')}`);
  }
  if (truth.resumeTextExcerpt) {
    lines.push(`Resume Excerpt:\n${truth.resumeTextExcerpt}`);
  }
  return lines.join('\n');
}

function mapProviderError(
  error: unknown,
  providerMode: string,
  sourceContext?: AiErrorSourceContext,
): never {
  if (error instanceof CoverLetterError) throw error;
  if (error instanceof OrchestratorError) {
    if (error.code === 'DIRECT_PROVIDER_MODE') {
      throw new CoverLetterError(
        'Your AI settings use an extension-only or local mode. Switch to Server or Portal API Key mode in AI Provider Settings to generate cover letters here.',
        422,
        'DIRECT_PROVIDER_MODE',
      );
    }
    if (error.code === 'AUTH_FAILED') {
      throw new CoverLetterError(
        'Your Portal AI API key could not be verified. Check your AI Provider Settings and try again.',
        401,
        'AUTH_FAILED',
      );
    }
    if (error.code === 'AI_NOT_CONFIGURED') {
      throw new CoverLetterError(
        'AI generation is not configured. Add an API key in AI Provider Settings or check server configuration.',
        503,
        'AI_NOT_CONFIGURED',
      );
    }
    if (error.code === 'AI_CONFIG_MISMATCH') {
      throw new CoverLetterError(error.message, 503, 'AI_CONFIG_MISMATCH');
    }
    throw new CoverLetterError(error.message, error.status || 502, 'PROVIDER_ERROR');
  }
  if (error instanceof ProviderError) {
    const context: AiErrorSourceContext = { providerMode, ...sourceContext };
    if (isPaymentRequiredError(error)) {
      throw new CoverLetterError(formatPaymentRequiredMessage(context), 402, 'PAYMENT_REQUIRED');
    }
    if (isModelUnavailableError(error)) {
      throw new CoverLetterError(formatModelUnavailableMessage(context), 404, 'MODEL_NOT_FOUND');
    }
    if (error.status === 401 || error.status === 403) {
      if (context.source === 'server_default' || (!context.source && providerMode === 'server')) {
        throw new CoverLetterError(
          'The server AI provider rejected the configured key or model access. Check the production AI credentials in Vercel.',
          503,
          'SERVER_AI_AUTH_FAILED',
        );
      }
      throw new CoverLetterError(
        'Your configured AI provider rejected the credentials. Update your API key in AI Provider Settings.',
        401,
        'AUTH_FAILED',
      );
    }
    if (error.status === 504 || error.code === 'TIMEOUT') {
      throw new CoverLetterError(
        'Cover letter generation timed out waiting on the AI provider. Please retry.',
        504,
        'PROVIDER_ERROR',
      );
    }
    if (error.code === 'TRUNCATED_RESPONSE') {
      throw new CoverLetterError(
        'The AI provider ran out of output tokens before completing the cover letter. Please retry.',
        502,
        'PROVIDER_ERROR',
      );
    }
    throw new CoverLetterError(
      error.message || 'AI provider failed to generate a cover letter.',
      error.status >= 400 ? error.status : 502,
      'PROVIDER_ERROR',
    );
  }
  throw new CoverLetterError(
    'Unable to generate cover letter right now. Please try again.',
    502,
    'PROVIDER_ERROR',
  );
}

async function getDb(injectedDb?: CoverLetterDbClient): Promise<CoverLetterDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as CoverLetterDbClient;
}

export async function generateCoverLetter(
  actorId: string,
  request: GenerateCoverLetterRequest,
  options?: GenerateCoverLetterOptions,
): Promise<GenerateCoverLetterResult> {
  options?.onStage?.('preparing');
  const db = await getDb(options?.db);

  const [truthResult, resumeMetaResult, providerMode] = await Promise.all([
    assembleCandidateTruthContext(actorId, options?.db),
    resolveCandidateOriginalResume(actorId, null, {
      db: options?.db,
      includeBytes: false,
    }).catch((err) => {
      if (err instanceof CoverLetterError && err.code === 'RESUME_TOO_LARGE') {
        return {
          hasOriginalFile: true,
          documentId: null,
          filename: null,
          sizeBytes: null,
          oversized: true,
          attachment: null,
          warning: err.message,
        };
      }
      throw err;
    }),
    cachedValue(
      CACHE_KEYS.aiProviderMode(actorId),
      async () => {
        try {
          const { data: cfg } = await db
            .from('user_ai_provider_configs')
            .select('mode')
            .eq('user_id', actorId)
            .maybeSingle();
          return cfg?.mode ? String(cfg.mode) : 'server';
        } catch {
          return 'server';
        }
      },
      { ttlSeconds: 15, db: options?.db },
    ),
  ]);

  let truth = truthResult;
  let resumeStatus = resumeMetaResult;

  // If the candidate uploaded a valid PDF/DOCX that hasn't been saved into confirmed_facts yet,
  // download the file bytes and extract text directly so they are not blocked unnecessarily.
  if (!truth.hasProfileData && resumeStatus.hasOriginalFile && !resumeStatus.oversized) {
    const withBytes = await resolveCandidateOriginalResume(actorId, truth.candidateName, {
      db: options?.db,
      includeBytes: true,
    }).catch((err) => {
      if (err instanceof CoverLetterError && err.code === 'RESUME_TOO_LARGE') {
        return {
          hasOriginalFile: true,
          documentId: null,
          filename: null,
          sizeBytes: null,
          oversized: true,
          attachment: null,
          warning: err.message,
        };
      }
      throw err;
    });
    resumeStatus = withBytes;
    if (withBytes.attachment) {
      try {
        const parsed = await readResume(
          withBytes.attachment.bytes,
          withBytes.attachment.rawFilename,
        );
        if (parsed.text.trim().length > 0) {
          truth = {
            ...truth,
            resumeTextExcerpt: parsed.text.trim().slice(0, 4000),
            hasProfileData: true,
          };
        }
      } catch {
        // Leave hasProfileData false if unreadable
      }
    }
  }

  if (!resumeStatus.hasOriginalFile && !truth.hasProfileData) {
    throw new CoverLetterError(
      'Upload a resume or complete your candidate profile before generating a cover letter.',
      422,
      'NO_CANDIDATE_DATA',
    );
  }

  if (!truth.hasProfileData) {
    throw new CoverLetterError(
      'Your profile has no readable experience or skills yet. Complete your profile or upload a readable PDF/DOCX resume first.',
      422,
      'NO_CANDIDATE_DATA',
    );
  }

  const companyDisplay = request.companyName?.trim() || 'the hiring team';
  const cleanRecipientName = request.recipientName
    ? request.recipientName.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const jdText = request.jobDescription?.trim().slice(0, 8000) || 'Not provided.';
  const truthPrompt = formatTruthForPrompt(truth);

  const canUseCache = !request.regenerate && !options?.db && !options?.providerClient;
  const cacheDigest = canUseCache
    ? createHash('sha256')
        .update(
          JSON.stringify({
            jobTitle: request.jobTitle,
            companyDisplay,
            cleanRecipientName,
            jdText,
            truthPrompt,
            providerMode,
          }),
        )
        .digest('hex')
        .slice(0, 24)
    : null;

  if (canUseCache && cacheDigest) {
    const cachedGen = await cacheGet<GenerateCoverLetterResult>(
      CACHE_KEYS.coverLetterGenerated(actorId, cacheDigest),
    );
    if (cachedGen) {
      options?.onStage?.('cached');
      return cachedGen;
    }
  }

  let client: CoverLetterProviderClient;
  try {
    client =
      options?.providerClient ??
      (await resolveProviderClient(actorId, {
        db: options?.db ?? db,
        fetchFn: options?.fetchFn,
        dnsLookup: options?.dnsLookup,
        task: 'cover_letter',
      }));
  } catch (error) {
    mapProviderError(error, providerMode);
  }

  const clientMeta = client as {
    model?: string;
    baseUrl?: string;
    resolvedProviderId?: string;
    providerId?: string;
    selectionSource?: string;
  };
  const sourceContext: AiErrorSourceContext = {
    providerMode,
    providerId: clientMeta.resolvedProviderId ?? clientMeta.providerId ?? null,
    modelId: typeof clientMeta.model === 'string' ? clientMeta.model : null,
    baseUrl: typeof clientMeta.baseUrl === 'string' ? clientMeta.baseUrl : null,
    source: clientMeta.selectionSource ?? null,
  };

  options?.onStage?.('drafting');

  const systemPrompt = [
    'You write concise, professional job-application cover letters and email subject lines.',
    'STRICT ANTI-HALLUCINATION RULES:',
    '1. Every skill, job title, employer, project, degree, certification, duration, and metric you mention MUST come strictly from the VERIFIED CANDIDATE DATA below.',
    '2. NEVER invent, exaggerate, or extrapolate experience, years, employers, credentials, or metrics to match the job description.',
    '3. If the job requires something absent from the candidate data, do not claim it; focus only on relevant verified strengths.',
    '4. NEVER include bracketed placeholders like [Company], [Your Name], or [Date]. Sign off using the candidate name if provided, otherwise end cleanly (e.g., "Sincerely," without a placeholder).',
    '5. Opening greeting rule: if Target Recipient Name is provided, you may address the opening greeting to that recipient (e.g., "Dear <Target Recipient Name>,"). If no Target Recipient Name is provided, use a neutral professional greeting such as "Dear Hiring Team," and NEVER invent a recipient or hiring manager name.',
    '6. Keep the cover letter concise (3–4 short paragraphs, roughly 160–260 words) and plain text (no markdown formatting).',
    'Respond with valid JSON only (no markdown fences or commentary) matching: {"subject": string, "coverLetter": string, "groundedFactsUsed": string[]}.',
  ].join('\n');

  const userPrompt = [
    `Target Job Title: ${request.jobTitle}`,
    `Target Company: ${companyDisplay}`,
    cleanRecipientName ? `Target Recipient Name: ${cleanRecipientName}` : '',
    `Target Job Description:\n${jdText}`,
    '',
    'VERIFIED CANDIDATE DATA (ONLY FACTUAL SOURCE ALLOWED):',
    truthPrompt,
    request.regenerate
      ? '\nGenerate a fresh phrasing while remaining 100% grounded in the verified candidate data.'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const timeoutBudgetMs = options?.timeoutMs ?? COVER_LETTER_GENERATION_TIMEOUT_MS;
  const deadlineAt = Date.now() + timeoutBudgetMs;
  let lastGroundingReasons: string[] = [];
  let previousProviderFailure: 'truncated' | 'timeout' | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (options?.signal?.aborted) {
      throw new CoverLetterError('Cover letter generation was canceled.', 499, 'PROVIDER_ERROR');
    }
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 500) {
      throw new CoverLetterError(
        'Cover letter generation timed out waiting on the AI provider. Please retry.',
        504,
        'PROVIDER_ERROR',
      );
    }

    const messages =
      attempt === 0
        ? [
            { role: 'system' as const, content: systemPrompt },
            { role: 'user' as const, content: userPrompt },
          ]
        : [
            { role: 'system' as const, content: systemPrompt },
            { role: 'user' as const, content: userPrompt },
            {
              role: 'user' as const,
              content: previousProviderFailure
                ? 'Return a short, complete JSON response with a concise cover letter and only the verified facts you used.'
                : `Your previous draft failed factual grounding checks: ${lastGroundingReasons.join('; ')}. Rewrite strictly using only facts explicitly stated in VERIFIED CANDIDATE DATA.`,
            },
          ];

    let completion: { text: string; rawJson?: unknown };
    try {
      completion = await client.generateChatCompletion(messages, {
        responseFormat: 'json_prompt',
        temperature: attempt === 0 ? 0.3 : 0.1,
        reasoningEffort: 'low',
        // Reasoning models can spend part of this budget before emitting any JSON.
        maxTokens: previousProviderFailure === 'truncated' ? 4000 : 2400,
        timeoutMs: attempt === 0 ? Math.min(remainingMs, FIRST_ATTEMPT_TIMEOUT_MS) : remainingMs,
        maxRetries: 0,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (attempt === 0 && !options?.signal?.aborted && error instanceof ProviderError) {
        if (error.code === 'TRUNCATED_RESPONSE') {
          previousProviderFailure = 'truncated';
          continue;
        }
        if (error.status === 504 || error.code === 'TIMEOUT') {
          previousProviderFailure = 'timeout';
          continue;
        }
      }
      mapProviderError(error, providerMode, sourceContext);
    }

    let candidateJson: unknown = completion.rawJson;
    if (!candidateJson && completion.text) {
      try {
        candidateJson = JSON.parse(stripMarkdownFences(completion.text));
      } catch {
        candidateJson = null;
      }
    }

    const parsed = GeneratedCoverLetterSchema.safeParse(candidateJson);
    if (!parsed.success) {
      lastGroundingReasons = ['Model output did not match required JSON cover letter format.'];
      continue;
    }

    options?.onStage?.('verifying');
    const check = verifyCoverLetterGrounding(parsed.data, truth, { nowYear: options?.nowYear });
    if (!check.valid) {
      lastGroundingReasons = check.reasons;
      continue;
    }

    const warning = !resumeStatus.hasOriginalFile
      ? 'No original PDF or DOCX resume is on record. You can still save this cover letter draft to Gmail, then attach your resume manually before sending.'
      : resumeStatus.warning;

    const generatedResult: GenerateCoverLetterResult = {
      ...parsed.data,
      providerMode,
      warning,
    };

    if (canUseCache && cacheDigest) {
      cacheSet(
        CACHE_KEYS.coverLetterGenerated(actorId, cacheDigest),
        generatedResult,
        1800,
      );
    }

    return generatedResult;
  }

  throw new CoverLetterError(
    `Generated cover letter could not pass factual grounding verification (${lastGroundingReasons.join('; ')}). Try regenerating.`,
    502,
    'GROUNDING_FAILED',
  );
}
