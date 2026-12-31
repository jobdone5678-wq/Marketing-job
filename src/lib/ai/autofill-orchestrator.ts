/**
 * NextKinHR AI Autofill Engine: Server-Enforced Orchestrator Service
 *
 * Implements server-side planning and combobox option choice:
 * - Checks SERVER_ENABLE_STRUCTURED_AI_PLANNER feature flag (default true)
 * - Verifies candidate ownership against authenticated actor (auth.uid())
 * - Resolves AI credentials (portal BYOK with AAD decryption & SSRF guard, or server default)
 * - Enforces zero-silent-fallback on BYOK authentication failures (returns 401)
 * - Executes NextKinHR planFormBatch and chooseComboboxOption with typed grounding validation
 */

import { setTimeout as delayTimer } from 'node:timers/promises';
import { isVercelAiSdkEnabled, resolveDefaultServerAiConfig } from './server-ai-config';
import { decryptSecret } from './encryption';
import { createSafeAgent, type DnsLookupFn } from './ssrf-guard';
import { createSsrfSafeFetch } from './ssrf-fetch-adapter';
import {
  ProviderClient,
  ProviderError,
  redactSensitiveText,
  type TokenUsageTelemetry,
} from './provider-client';
import { ServerVercelProviderClient } from './server-provider-client';
import { buildVerifiedFacts } from './verified-facts';
import {
  planFormBatch,
  type Field,
  type Fill,
  type FormContext,
  type PlanResult,
  type UnresolvedDiagnostic,
} from './planner';
import { chooseComboboxOption } from './chooser';
import { isBlockedAutofillField } from './autofill-field-safety';
import { isCandidateScreeningQuestion, isPriorEmploymentQuestion } from './candidate-screening';
import { isUnreviewedResume } from '../candidate/confirmed-facts';
import { enforceClearedFactsBoundary, resolveCanonicalCandidateRecord } from '../candidate/context-resolver';
import { listScreeningAnswerBank } from '../candidate/answerbank';
import { listExperienceBank } from '../candidate/experience';
import { getDemographicPreferences } from '../candidate/demographic-preferences-store';
import { getScreeningAnswers, resolveAutofillScreening } from '../ingest/screeninganswers';
import { getUserAiProviderSecret } from './ai-provider-data';
import { experienceSkillQuestion } from './grounded';
import { findReusableAnswer } from './reusable-answers';
import { approvedAnswerEntries } from '../extension-answers/saved-answers';
import { retrieveSemanticAnswers } from './semantic-answers';
import { requestJevChoice } from './jev-choice';

export { isVercelAiSdkEnabled, resolveDefaultServerAiConfig } from './server-ai-config';

export class OrchestratorError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 500, code = 'ORCHESTRATOR_ERROR') {
    super(message);
    this.name = 'OrchestratorError';
    this.status = status;
    this.code = code;
  }
}

import type {
  PlanApiRequest,
  ChooseApiRequest,
  PlanApiResponse,
  ChooseApiResponse,
} from './autofill-api-types';
export type {
  PlanApiRequest,
  ChooseApiRequest,
  PlanApiResponse,
  ChooseApiResponse,
};

export type OrchestratorTask =
  | 'autofill_plan'
  | 'autofill_choose'
  | 'generate_answer'
  | 'cover_letter'
  | 'resume_extract'
  | 'ocr_extract'
  | 'relevance_rank'
  | 'embeddings';

export interface OrchestratorOptions {
  db?: any;
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  rateLimitRetryDelaysMs?: number[];
  signal?: AbortSignal;
  globalDeadlineMs?: number;
  task?: OrchestratorTask;
}

const DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS = [1500, 2500];
const DEFAULT_GLOBAL_DEADLINE_MS = 50_000;

function isUpstreamTransientError(err: unknown): err is ProviderError {
  return (
    err instanceof ProviderError &&
    (err.status === 429 ||
      err.status === 503 ||
      err.code === 'RATE_LIMIT' ||
      err.statusCode === 'RATE_LIMITED' ||
      err.statusCode === 'NETWORK_ERROR') &&
    err.status !== 401 &&
    err.status !== 403 &&
    err.status !== 404 &&
    err.status !== 400 &&
    err.code !== 'REDIRECT_BLOCKED' &&
    err.code !== 'SSRF_BLOCKED'
  );
}

export async function withUpstreamTransientRetry<T>(
  run: () => Promise<T>,
  delaysMs: number[] = DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
  signal?: AbortSignal,
  deadlineAt?: number,
): Promise<T> {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw new ProviderError('Request was aborted', 499, 'ABORTED', undefined, 'ABORTED');
    }
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      throw new ProviderError('Autofill global deadline exceeded', 504, 'TIMEOUT', undefined, 'TIMEOUT');
    }
    try {
      const result = await run();
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
        throw new ProviderError('Autofill global deadline exceeded', 504, 'TIMEOUT', undefined, 'TIMEOUT');
      }
      return result;
    } catch (err) {
      if (!isUpstreamTransientError(err) || attempt >= delaysMs.length || signal?.aborted) {
        throw err;
      }
      const rawDelay = Math.max(0, delaysMs[attempt] ?? 0);
      const remaining = deadlineAt !== undefined ? deadlineAt - Date.now() : Infinity;
      if (remaining <= 0) {
        throw new ProviderError('Autofill global deadline exceeded', 504, 'TIMEOUT', undefined, 'TIMEOUT');
      }
      const delay = Math.min(rawDelay, remaining);
      attempt += 1;
      if (delay > 0) {
        await delayTimer(delay, undefined, { signal });
      }
    }
  }
}

/**
 * Checks server feature flag SERVER_ENABLE_STRUCTURED_AI_PLANNER.
 * Enabled by default (undefined or 'true'); disabled if set to 'false' or '0'.
 */
export function checkFeatureFlag(): void {
  const flag = process.env.SERVER_ENABLE_STRUCTURED_AI_PLANNER;
  if (flag === 'false' || flag === '0') {
    throw new OrchestratorError(
      'Structured AI planner is disabled on this server',
      403,
      'FEATURE_DISABLED'
    );
  }
}

async function getDb(options?: OrchestratorOptions): Promise<any> {
  if (options?.db) return options.db;
  const admin = await import('@/lib/db/admin');
  return admin.database();
}

async function loadDemographicPreferencesSafe(actorId: string, db: any) {
  try {
    return await getDemographicPreferences(actorId, db);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (
      err?.code === '42P01' ||
      err?.code === 'PGRST205' ||
      msg.includes('does not exist') ||
      msg.includes('no such table') ||
      msg.includes('unknown table') ||
      msg.includes('not implemented')
    ) {
      return { enabled: false, answers: {} };
    }
    throw err;
  }
}

async function loadProfileFallback(actorId: string, db: any): Promise<Record<string, unknown> | undefined> {
  try {
    const { data, error } = await db
      .from('profiles')
      .select('full_name, email, phone, contacts, candidate_contacts')
      .eq('id', actorId)
      .maybeSingle();
    if (error || !data || typeof data !== 'object') return undefined;
    return data as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function loadUserProfileSafe(actorId: string, db: any): Promise<Record<string, unknown> | undefined> {
  try {
    const { data, error } = await db
      .from('user_profiles')
      .select('specializations, skills, seniorities, job_languages, location_preferences')
      .eq('user_id', actorId)
      .maybeSingle();
    if (error || !data || typeof data !== 'object') return undefined;
    return data as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function collectSkillsAsked(fields: Field[]): Set<string> {
  const skillsAsked = new Set<string>();
  const addSkill = (raw?: string) => {
    const clean = raw?.trim().toLowerCase();
    if (clean) skillsAsked.add(clean);
  };
  for (const field of fields) {
    const direct = experienceSkillQuestion(field.label);
    if (direct) addSkill(direct);
    const labelLower = field.label.toLowerCase();
    const extraMatch =
      labelLower.match(
        /\b(?:hands[- ]on|practical|working|proficient|proficiency|familiar(?:ity)?|experience)\s+(?:with|in|using)\s+([a-z][a-z0-9.+# -]{0,40}?)(?:\s*[?*.,]|$)/i,
      )?.[1] ??
      labelLower.match(/\byears\s+of\s+([a-z][a-z0-9.+# -]{0,40}?)\s+experience\b/i)?.[1];
    if (extraMatch && !/\b(?:and|or|relevant|total|professional|work)\b/i.test(extraMatch)) {
      addSkill(extraMatch);
    }
    if (
      field.options?.length &&
      /\b(?:skills?|tech(?:nolog(?:y|ies))?|tools?|frameworks?|libraries|languages?|stack|proficienc(?:y|ies)|experience)\b/i.test(
        field.label,
      )
    ) {
      for (const opt of field.options) {
        addSkill(opt);
      }
    }
  }
  return skillsAsked;
}

type FactBundle = {
  typedScreening: Awaited<ReturnType<typeof getScreeningAnswers>>;
  entries: Awaited<ReturnType<typeof listScreeningAnswerBank>>;
  experience: Awaited<ReturnType<typeof listExperienceBank>> | null;
  demographics: Awaited<ReturnType<typeof loadDemographicPreferencesSafe>>;
  profileFallback: Record<string, unknown> | undefined;
  userProfileFallback: Record<string, unknown> | undefined;
};

/**
 * The six reads below are the same for every plan/choose call in a session.
 * Cache them as one bundle keyed by the candidate's monotonic version: any
 * candidate write bumps `version`, so the key changes and the cache
 * self-invalidates. Injected `db` (tests/PGlite) bypasses the cache.
 */
async function loadFactBundle(
  actorId: string,
  candidate: { id?: string; version?: number },
  needsExperienceBank: boolean,
  db: any,
  options?: OrchestratorOptions,
): Promise<FactBundle> {
  const load = async (): Promise<FactBundle> => {
    const [typedScreening, entries, experience, demographics, profileFallback, userProfileFallback] =
      await Promise.all([
        getScreeningAnswers(actorId, db),
        listScreeningAnswerBank(actorId, { db, sendableOnly: true }),
        needsExperienceBank ? listExperienceBank(actorId, { db, tailorableOnly: true }) : undefined,
        loadDemographicPreferencesSafe(actorId, db),
        loadProfileFallback(actorId, db),
        loadUserProfileSafe(actorId, db),
      ]);
    return {
      typedScreening,
      entries,
      experience: experience ?? null,
      demographics,
      profileFallback,
      userProfileFallback,
    };
  };

  // Test/injected clients stay authoritative and deterministic.
  if (options?.db) return load();

  const { cached } = await import('../db/cache');
  const version = typeof candidate.version === 'number' ? candidate.version : 0;
  const key = `facts:${actorId}:${candidate.id ?? 'none'}:v${version}:exp${needsExperienceBank ? 1 : 0}`;
  return cached(key, load, { ttlSeconds: 60 });
}

async function loadVerifiedFacts(
  actorId: string,
  candidate: Parameters<typeof buildVerifiedFacts>[0],
  fields: Field[],
  db: any,
  options?: OrchestratorOptions,
) {
  const skillsAsked = collectSkillsAsked(fields);
  const needsExperienceBank =
    skillsAsked.size > 0 ||
    fields.some((field) =>
      isPriorEmploymentQuestion(field.label) ||
      /\b(?:experience|work history|employment|employer|company|job title|title|role|career|background|summary|project|skill|tech\w*|tool\w*|stack|framework\w*|qualification|education|school|degree|university|college|major|field of study|gpa|graduation|grad date|certif\w*|licen[cs]\w*|start date|end date|currently work|city|location)\b/i.test(
        field.label,
      ),
    );
  const { typedScreening, entries, experience, demographics, profileFallback, userProfileFallback } =
    await loadFactBundle(
      actorId,
      candidate as { id?: string; version?: number },
      needsExperienceBank,
      db,
      options,
    );
  const canonicalCandidate = resolveCanonicalCandidateRecord(
    candidate as Record<string, any>,
    profileFallback as Record<string, any> | null,
  ) as Parameters<typeof buildVerifiedFacts>[0] & { confirmed_facts?: Record<string, any> };
  const clearedSet = new Set<string>(
    Array.isArray(canonicalCandidate.confirmed_facts?.explicitlyClearedFields)
      ? canonicalCandidate.confirmed_facts.explicitlyClearedFields.map((k: unknown) => String(k))
      : [],
  );
  const formatPeriod = (p?: { year: number; month?: number | null } | null) =>
    p?.year
      ? p.month != null
        ? `${p.year}-${String(p.month).padStart(2, '0')}`
        : String(p.year)
      : '';
  const hydratedDraft: Record<string, any> = { ...canonicalCandidate };
  const existingEmp = Array.isArray(hydratedDraft.employment_history) ? hydratedDraft.employment_history : [];
  if (!clearedSet.has('workHistory') && existingEmp.length === 0 && experience?.employments?.length) {
    hydratedDraft.employment_history = experience.employments
      .filter((e) => e.kind === 'job')
      .map((e) => ({
        employer: e.company ?? '',
        title: e.role ?? '',
        location: e.location ?? '',
        start: formatPeriod(e.start),
        end: e.current ? 'Present' : formatPeriod(e.end),
        current: Boolean(e.current),
      }));
  }
  if (userProfileFallback) {
    const locPref =
      userProfileFallback.location_preferences && typeof userProfileFallback.location_preferences === 'object'
        ? (userProfileFallback.location_preferences as Record<string, any>)
        : undefined;
    if (
      !clearedSet.has('skills') &&
      !hydratedDraft.primary_skills &&
      !hydratedDraft.skills &&
      Array.isArray(userProfileFallback.skills) &&
      userProfileFallback.skills.length > 0
    ) {
      hydratedDraft.primary_skills = userProfileFallback.skills;
    }
    if (
      !clearedSet.has('target_job_titles') &&
      !hydratedDraft.target_job_titles &&
      Array.isArray(userProfileFallback.specializations) &&
      userProfileFallback.specializations.length > 0
    ) {
      hydratedDraft.target_job_titles = userProfileFallback.specializations;
    }
    if (
      !hydratedDraft.job_languages &&
      Array.isArray(userProfileFallback.job_languages) &&
      userProfileFallback.job_languages.length > 0
    ) {
      hydratedDraft.job_languages = userProfileFallback.job_languages;
    }
    if (
      !clearedSet.has('preferred_work_type') &&
      !hydratedDraft.preferred_work_type &&
      Array.isArray(locPref?.work_modes) &&
      locPref.work_modes.length > 0
    ) {
      hydratedDraft.preferred_work_type = locPref.work_modes.join(', ');
    }
    if (!clearedSet.has('location.whereBased') && !hydratedDraft.current_city && typeof locPref?.base?.city === 'string' && locPref.base.city.trim()) {
      hydratedDraft.current_city = locPref.base.city.trim();
    }
    if (!hydratedDraft.country && !hydratedDraft.current_country && typeof locPref?.base?.country === 'string' && locPref.base.country.trim()) {
      hydratedDraft.country = locPref.base.country.trim();
    }
    if (
      !clearedSet.has('location.openToRelocation') &&
      hydratedDraft.open_to_relocation == null &&
      typeof locPref?.relocation?.open === 'boolean'
    ) {
      hydratedDraft.open_to_relocation = locPref.relocation.open;
    }
    if (!hydratedDraft.preferred_locations && locPref?.relocation) {
      const relocTargets = [
        ...(Array.isArray(locPref.relocation.cities) ? locPref.relocation.cities : []),
        ...(Array.isArray(locPref.relocation.countries) ? locPref.relocation.countries : []),
      ]
        .map((v: unknown) => String(v || '').trim())
        .filter(Boolean);
      if (relocTargets.length > 0) {
        hydratedDraft.preferred_locations = relocTargets.join(', ');
      }
    }
  }
  const hydratedCandidate = hydratedDraft as Parameters<typeof buildVerifiedFacts>[0];
  // Candidate-approved answers saved by /generate-answer are confirmed truth too.
  // Without this they influence prose generation but never /autofill/plan or /choose.
  const approvedSaved = approvedAnswerEntries(candidate.confirmed_facts?.saved_answers);
  // pgvector is a retrieval hint for differently-phrased candidate-approved
  // answers. It is best-effort and never bypasses buildVerifiedFacts/grounding.
  const exactAnswers = new Map(fields.flatMap(({ label }) => {
    const entry = findReusableAnswer(label, entries) ?? findReusableAnswer(label, approvedSaved);
    return entry ? [[label, entry.answer] as const] : [];
  }));
  const semantic = await retrieveSemanticAnswers(
    actorId,
    fields.filter((field) => !exactAnswers.has(field.label) && !isCandidateScreeningQuestion(field.label, field.name, field.section))
      .map((field) => field.label),
    { db, signal: options?.signal, fetchFn: options?.fetchFn },
  );
  const answers = fields.flatMap(({ label }) => {
    const answer = exactAnswers.get(label) ?? semantic.get(label)?.answer;
    return answer ? [{ question: label, answer }] : [];
  });
  const screening = resolveAutofillScreening(typedScreening, candidate.confirmed_facts?.screeningAnswers);
  const facts = enforceClearedFactsBoundary(
    buildVerifiedFacts(hydratedCandidate, answers, screening, demographics),
    candidate.confirmed_facts,
  );
  // cv_import is a tailorable, reviewed provenance (TAILORABLE_PROVENANCES) —
  // resume-imported skills are confirmed candidate truth and must reach the
  // planner just like manually confirmed ones. Unreviewed agent_inferred atoms
  // stay out.
  const eligibleSkillProvenances = new Set(['cv_import', 'stated_in_chat', 'manual']);
  const skills = new Set([
    ...(experience?.atoms.flatMap((atom) => {
      if (!eligibleSkillProvenances.has(atom.provenance)) return [];
      return (atom.skills ?? []).map((skill) => skill.trim().toLowerCase()).filter((skill) => skillsAsked.has(skill));
    }) ?? []),
    ...(experience?.employments.flatMap((emp) =>
      (emp.stack ?? []).map((skill) => skill.trim().toLowerCase()).filter((skill) => skillsAsked.has(skill)),
    ) ?? []),
  ]);
  if (skills.size && !clearedSet.has('skills')) {
    const id = 'experience_bank.skills';
    facts.set(id, {
      id,
      value: [...skills],
      type: 'string[]',
      category: 'skill',
      source: 'experience_bank',
      provenance: 'user_confirmed',
    });
  }
  return enforceClearedFactsBoundary(facts, candidate.confirmed_facts);
}

/**
 * Resolves the appropriate ProviderClient for the authenticated actor.
 * For portal BYOK, decrypts secret using AAD (userId:origin) and binds socket IP via SSRF safe agent.
 * For default mode, routes via server .env keys.
 * Fails with 401 if BYOK secret is missing, corrupted, or rejected by upstream provider.
 */
export async function resolveProviderClient(
  actorId: string,
  options?: OrchestratorOptions
): Promise<ProviderClient> {
  const db = await getDb(options);
  const config = await loadProviderConfig(actorId, db);
  return buildProviderClient(actorId, db, config, options);
}

async function loadProviderConfig(actorId: string, db: any) {
  const { data: config, error: configError } = await db
    .from('user_ai_provider_configs')
    .select('*')
    .eq('user_id', actorId)
    .maybeSingle();
  if (configError) {
    throw new OrchestratorError('Could not load AI provider settings', 503, 'CONFIG_UNAVAILABLE');
  }
  return config;
}

function isPortalMode(config: Awaited<ReturnType<typeof loadProviderConfig>>): boolean {
  return Boolean(config && config.mode !== 'server' && (
    config.mode === 'portal' || config.mode === 'portal_byok' || config.routing === 'portal' ||
    config.routing === 'proxy' || config.credential_source === 'portal'
  ));
}

async function loadProviderResolverModule(): Promise<any | null> {
  try {
    const mod: any = await import('./providers/resolver');
    return mod && typeof mod.resolveProviderSelection === 'function' ? mod : null;
  } catch {
    return null;
  }
}

async function loadFallbackClientModule(): Promise<any | null> {
  try {
    const mod: any = await import('./providers/fallback-client');
    return mod && typeof mod.FallbackProviderClient === 'function' ? mod : null;
  } catch {
    return null;
  }
}

function mapProviderResolutionError(err: any): OrchestratorError {
  if (err instanceof OrchestratorError) return err;
  const code = typeof err?.code === 'string' ? err.code : '';
  const message = String(err?.message || 'AI provider resolution failed');
  const status = typeof err?.status === 'number' ? err.status : undefined;
  if (code === 'AUTH_FAILED') {
    return new OrchestratorError('Custom provider authentication failed', 401, 'AUTH_FAILED');
  }
  if (code === 'SSRF_BLOCKED') {
    return new OrchestratorError(message, status ?? 400, 'SSRF_BLOCKED');
  }
  if (code === 'LOCAL_ENDPOINT_BLOCKED') {
    return new OrchestratorError(message, status ?? 400, 'LOCAL_ENDPOINT_BLOCKED');
  }
  if (code === 'EMBEDDING_SEPARATE_PROFILE') {
    return new OrchestratorError(message, 400, code);
  }
  if (code === 'AI_CONFIG_MISMATCH') {
    return new OrchestratorError(message, 503, 'AI_CONFIG_MISMATCH');
  }
  if (code === 'AI_NOT_CONFIGURED') {
    return new OrchestratorError(message, 503, 'AI_NOT_CONFIGURED');
  }
  if (code === 'CONFIG_UNAVAILABLE') {
    return new OrchestratorError(message, 503, 'CONFIG_UNAVAILABLE');
  }
  if (
    code === 'UNKNOWN_PROVIDER' ||
    code === 'MODEL_REQUIRED' ||
    code === 'CAPABILITY_UNSUPPORTED' ||
    code === 'BASE_URL_REQUIRED' ||
    code === 'INVALID_CONFIG' ||
    code === 'FALLBACK_CONSENT_REQUIRED'
  ) {
    return new OrchestratorError(message, status ?? 400, code);
  }
  return new OrchestratorError(message, status ?? 500, code || 'PROVIDER_RESOLUTION_ERROR');
}

function adapterProviderIdForSelection(selection: any): string | undefined {
  const providerId = typeof selection?.providerId === 'string' ? selection.providerId : undefined;
  if (!providerId) return undefined;
  if (providerId === 'google' && /\/openai\/?$/i.test(String(selection?.baseUrl ?? ''))) {
    return 'custom';
  }
  return providerId;
}

async function buildClientFromSelection(
  actorId: string,
  db: any,
  selection: any,
  options: OrchestratorOptions | undefined,
  task: OrchestratorTask,
): Promise<ProviderClient> {
  const useSdk = isVercelAiSdkEnabled();
  const ClientClass = useSdk ? ServerVercelProviderClient : ProviderClient;
  const fallbackEntries: any[] = Array.isArray(selection?.fallbackChain)
    ? selection.fallbackChain
    : [];
  const fallbackModule = fallbackEntries.length > 0 ? await loadFallbackClientModule() : null;
  const wrapFallback = Boolean(fallbackModule?.FallbackProviderClient && fallbackEntries.length > 0);

  const buildEndpointClient = (
    endpoint: any,
    attemptIndex: number,
    fallbackUsed: boolean,
  ): ProviderClient => {
    const safeAgent = endpoint?.safeAgent;
    const baseUrl = endpoint?.validatedUrl || endpoint?.baseUrl;
    const fetchFn = useSdk
      ? options?.fetchFn
      : safeAgent
        ? createSsrfSafeFetch(safeAgent, options?.fetchFn)
        : options?.fetchFn;
    return new ClientClass({
      baseUrl,
      model: endpoint?.modelId,
      apiKey: endpoint?.apiKey,
      agent: endpoint?.agent,
      timeoutMs: 45_000,
      fetchFn,
      headers: endpoint?.headers,
      organization: endpoint?.organization,
      project: endpoint?.project,
      providerId: adapterProviderIdForSelection(endpoint),
      apiStyle: endpoint?.apiStyle,
      authType: endpoint?.authType,
      db,
      credentialId: endpoint?.credentialId ?? null,
      telemetry: {
        userId: actorId,
        task,
        providerId: endpoint?.providerId,
        modelId: endpoint?.modelId,
        attemptIndex,
        selectedProviderId: selection?.providerId,
        selectedModelId: selection?.modelId,
        capability: selection?.capability ?? 'language',
        consentVersion: selection?.fallbackPolicy?.consent_version ?? null,
        fallbackUsed,
        db,
        credentialId: endpoint?.credentialId ?? null,
        cooldownSeconds: selection?.fallbackPolicy?.cooldown_seconds ?? null,
        recordUsageAndHealth: !wrapFallback,
      },
    } as any);
  };

  if (selection?.source === 'server_default') {
    const baseUrl = selection?.validatedUrl || selection?.baseUrl || '';
    if (
      !selection?.apiKey &&
      !options?.fetchFn &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(baseUrl)
    ) {
      throw new OrchestratorError(
        'Server AI is not configured. Add OPENAI_API_KEY, AI_PROVIDER_DEFAULT_API_KEY, or AI_GATEWAY_API_KEY (or use Portal API key mode).',
        503,
        'AI_NOT_CONFIGURED',
      );
    }
  }

  const primaryClient = buildEndpointClient(selection, 0, false);
  const attachSelectionMeta = <T extends ProviderClient>(client: T): T => {
    const meta = client as T & { selectionSource?: string; resolvedProviderId?: string };
    if (typeof selection?.source === 'string') meta.selectionSource = selection.source;
    if (typeof selection?.providerId === 'string') meta.resolvedProviderId = selection.providerId;
    return client;
  };
  if (!wrapFallback) return attachSelectionMeta(primaryClient);

  try {
    const chain = [
      {
        providerId: selection.providerId,
        modelId: selection.modelId,
        client: primaryClient,
        credentialId: selection.credentialId ?? null,
      },
      ...fallbackEntries.map((entry, index) => ({ 
        providerId: entry.providerId,
        modelId: entry.modelId,
        client: buildEndpointClient(entry, index + 1, true),
        credentialId: entry.credentialId ?? null,
      })),
    ];
    return attachSelectionMeta(
      new fallbackModule.FallbackProviderClient({
        chain,
        policy: selection.fallbackPolicy,
        consentVersion: selection.fallbackPolicy?.consent_version ?? null,
        userId: actorId,
        task,
        db,
        capability: selection.capability ?? 'language',
        selectedProviderId: selection.providerId,
        selectedModelId: selection.modelId,
        cooldownSeconds: selection.fallbackPolicy?.cooldown_seconds ?? null,
      }),
    );
  } catch {
    return attachSelectionMeta(primaryClient);
  }
}

async function buildProviderClient(
  actorId: string,
  db: any,
  config: Awaited<ReturnType<typeof loadProviderConfig>>,
  options?: OrchestratorOptions,
): Promise<ProviderClient> {
  if (config?.mode === 'extension_byok') {
    throw new OrchestratorError(
      'Select Server or Portal API key to use NextKinHR AI autofill.',
      422,
      'DIRECT_PROVIDER_MODE',
    );
  }

  const task: OrchestratorTask = options?.task ?? 'autofill_plan';
  const resolverModule = await loadProviderResolverModule();
  if (resolverModule) {
    let selection: any;
    try {
      selection = await resolverModule.resolveProviderSelection({
        userId: actorId,
        task,
        capability: 'language',
        db,
        fetchFn: options?.fetchFn,
        dnsLookup: options?.dnsLookup,
        signal: options?.signal,
        legacyConfig: config ?? null,
      });
    } catch (err: any) {
      if (config?.mode === 'local') {
        throw new OrchestratorError(
          err?.code === 'LOCAL_ENDPOINT_BLOCKED'
            ? 'Local AI provider is not enabled. Set AI_ALLOW_LOCAL_ENDPOINTS=1 and configure a loopback Ollama or LM Studio endpoint.'
            : 'Select Server or Portal API key to use NextKinHR AI autofill.',
          422,
          'DIRECT_PROVIDER_MODE',
        );
      }
      throw mapProviderResolutionError(err);
    }
    if (config?.mode === 'local') {
      if (!selection?.isLocal || !selection?.localEndpointAllowed) {
        throw new OrchestratorError(
          'Local AI provider is not enabled. Set AI_ALLOW_LOCAL_ENDPOINTS=1 and configure a loopback Ollama or LM Studio endpoint.',
          422,
          'DIRECT_PROVIDER_MODE',
        );
      }
    }
    return buildClientFromSelection(actorId, db, selection, options, task);
  }

  return buildProviderClientLegacy(actorId, db, config, options);
}

async function buildProviderClientLegacy(
  actorId: string,
  db: any,
  config: Awaited<ReturnType<typeof loadProviderConfig>>,
  options?: OrchestratorOptions,
): Promise<ProviderClient> {
  if (config?.mode === 'extension_byok' || config?.mode === 'local') {
    throw new OrchestratorError(
      'Select Server or Portal API key to use NextKinHR AI autofill.',
      422,
      'DIRECT_PROVIDER_MODE',
    );
  }

  if (isPortalMode(config)) {
    // 2. Portal BYOK mode
    const secret = await getUserAiProviderSecret(actorId, db);

    if (!secret || !secret.encrypted_api_key || !secret.iv || !secret.auth_tag) {
      throw new OrchestratorError(
        'Custom provider authentication failed',
        401,
        'AUTH_FAILED'
      );
    }

    let apiKey: string;
    try {
      const destination = new URL(config.base_url || secret.key_origin);
      if (destination.origin !== new URL(secret.key_origin).origin) throw new Error('Provider origin changed');
      apiKey = decryptSecret(
        {
          encrypted: secret.encrypted_api_key,
          iv: secret.iv,
          authTag: secret.auth_tag,
        },
        actorId,
        secret.key_origin
      );
    } catch {
      throw new OrchestratorError(
        'Custom provider authentication failed',
        401,
        'AUTH_FAILED'
      );
    }

    const targetUrl = config.base_url || secret.key_origin;
    let safeAgent;
    try {
      safeAgent = await createSafeAgent(targetUrl, {
        allowCustom: true,
        dnsLookup: options?.dnsLookup,
      });
    } catch (err: any) {
      throw new OrchestratorError(
        err.message || 'SSRF verification failed',
        400,
        'SSRF_BLOCKED'
      );
    }

    const useSdk = isVercelAiSdkEnabled();
    const ClientClass = useSdk ? ServerVercelProviderClient : ProviderClient;
    return new ClientClass({
      baseUrl: safeAgent.validatedUrl,
      apiKey,
      model: config.model_id || 'default',
      agent: safeAgent.agent,
      timeoutMs: 45_000,
      fetchFn: useSdk ? options?.fetchFn : createSsrfSafeFetch(safeAgent, options?.fetchFn),
    });
  }

  // 3. Default server provider
  const {
    baseUrl: defaultBaseUrl,
    apiKey: defaultApiKey,
    model: defaultModel,
    configurationError,
  } = resolveDefaultServerAiConfig();
  if (configurationError) {
    throw new OrchestratorError(configurationError, 503, 'AI_CONFIG_MISMATCH');
  }

  if (
    !defaultApiKey &&
    !options?.fetchFn &&
    !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(defaultBaseUrl)
  ) {
    throw new OrchestratorError(
      'Server AI is not configured. Add OPENAI_API_KEY, AI_PROVIDER_DEFAULT_API_KEY, or AI_GATEWAY_API_KEY (or use Portal API key mode).',
      503,
      'AI_NOT_CONFIGURED'
    );
  }

  let safeAgent;
  try {
    safeAgent = await createSafeAgent(defaultBaseUrl, {
      allowCustom: true,
      dnsLookup: options?.dnsLookup,
    });
  } catch (err: any) {
    throw new OrchestratorError(
      err.message || 'SSRF verification failed for server provider',
      500,
      'SSRF_BLOCKED'
    );
  }

  const useSdk = isVercelAiSdkEnabled();
  const ClientClass = useSdk ? ServerVercelProviderClient : ProviderClient;
  return new ClientClass({
    baseUrl: safeAgent.validatedUrl,
    apiKey: defaultApiKey,
    model: defaultModel,
    agent: safeAgent.agent,
    timeoutMs: 45_000,
    fetchFn: useSdk ? options?.fetchFn : createSsrfSafeFetch(safeAgent, options?.fetchFn),
  });
}

/**
 * Executes batch form planning on the server.
 */
export async function executePlan(
  req: PlanApiRequest,
  actorId: string,
  options?: OrchestratorOptions
): Promise<PlanApiResponse> {
  checkFeatureFlag();

  if (!req || !req.candidateId) {
    throw new OrchestratorError('candidateId is required', 400, 'BAD_REQUEST');
  }

  const db = await getDb(options);
  const { data: candidate, error } = await db
    .from('candidates')
    .select('*')
    .eq('id', req.candidateId)
    .eq('user_id', actorId)
    .maybeSingle();

  if (error || !candidate) {
    throw new OrchestratorError(
      'Candidate not found or unauthorized',
      404,
      'NOT_FOUND'
    );
  }
  if (candidate.provenance_status !== 'confirmed' || isUnreviewedResume(candidate.confirmed_facts ?? {})) {
    throw new OrchestratorError('Save a confirmed candidate profile before using AI autofill.', 422);
  }
  if (
    typeof req.candidateVersion === 'number' &&
    typeof candidate.version === 'number' &&
    req.candidateVersion !== candidate.version
  ) {
    throw new OrchestratorError(
      'Candidate profile changed since autofill began. Refresh the panel and re-run autofill.',
      409,
      'PROFILE_REVISION_STALE',
    );
  }

  const deadlineAt =
    options?.globalDeadlineMs !== undefined
      ? Date.now() + Math.max(1, options.globalDeadlineMs)
      : Date.now() + DEFAULT_GLOBAL_DEADLINE_MS;

  try {
    const ids = (req.fields ?? []).flatMap((field) => field?.id ? [field.id] : []);
    if (new Set(ids).size !== ids.length) throw new OrchestratorError('Duplicate field IDs', 400, 'BAD_REQUEST');
    const fields = (req.fields || []).filter((field) => field && !field.localDisposition && !isBlockedAutofillField(field));
    const facts = await loadVerifiedFacts(actorId, candidate, fields, db, options);
    const planResult = await planFormBatch(
      fields,
      facts,
      () => resolveProviderClient(actorId, { ...options, task: 'autofill_plan' }),
      {
        ...req.context,
        ...(req.context?.batchSize === undefined ? { wholeForm: true } : {}),
        signal: options?.signal ?? req.context?.signal,
        deadlineAt,
        runWithRetry: (fn) =>
          withUpstreamTransientRetry(
            fn,
            options?.rateLimitRetryDelaysMs,
            options?.signal ?? req.context?.signal,
            deadlineAt,
          ),
      },
      candidate.confirmed_facts?.date_of_birth,
    );
    const unresolvedByFieldId = new Map(
      planResult.unresolved.flatMap((item) => (item.fieldId ? [[item.fieldId, item] as const] : [])),
    );
    const mapUnresolvedDecisionStatus = (reasonCode?: string) => {
      if (
        reasonCode === 'MISSING_FACT' ||
        reasonCode === 'MISSING_FACTS' ||
        reasonCode === 'SKILL_DURATION_UNKNOWN' ||
        reasonCode === 'DEMOGRAPHIC_DISABLED_OR_UNSET' ||
        reasonCode === 'DEMOGRAPHIC_ETHNICITY_UNCONFIRMED'
      ) {
        return 'missing_information' as const;
      }
      if (reasonCode === 'UNSUPPORTED_OPTION' || reasonCode === 'FORMAT_MISMATCH') {
        return 'unsupported' as const;
      }
      return 'requires_review' as const;
    };
    return {
      ok: true,
      profileRevision: typeof candidate.version === 'number' ? candidate.version : null,
      plan: planResult,
      decisions: (req.fields ?? []).map((field) => {
        const address = { fieldId: field.id, snapshotId: field.snapshotId, label: field.label };
        if (field.localDisposition) return { ...address, status: field.localDisposition };
        if (isBlockedAutofillField(field)) {
          return { ...address, status: 'blocked', reason: 'Requires manual entry' };
        }
        if (field.userEdited || (field.currentValue ?? field.value)?.trim()) {
          return { ...address, status: 'preserved' };
        }
        if (field.id && planResult.executableFills.some((fill) => fill.fieldId === field.id)) {
          return { ...address, status: 'planned' };
        }
        if (field.id && planResult.deferredFieldIds?.includes(field.id)) {
          return { ...address, status: 'deferred' };
        }
        const diag = field.id ? unresolvedByFieldId.get(field.id) : undefined;
        return {
          ...address,
          status: mapUnresolvedDecisionStatus(diag?.reasonCode),
          reason: diag?.reason || 'Review this question before filling',
          ...(diag?.reasonCode ? { reasonCode: diag.reasonCode } : {}),
        };
      }),
      fills: planResult.fills,
      executableFills: planResult.executableFills,
      unmapped: planResult.unmapped,
      unresolved: planResult.unresolved,
      deferred: planResult.deferred,
      deferredFieldIds: planResult.deferredFieldIds,
      deferredPlans: planResult.deferredPlans,
      ...(planResult.llmRequests !== undefined ? { llmRequests: planResult.llmRequests } : {}),
      telemetry: planResult.telemetry,
    };
  } catch (err: any) {
    throw mapOrchestratorProviderError(err);
  }
}

function mapOrchestratorProviderError(err: unknown): unknown {
  if (!(err instanceof ProviderError)) return err;
  if (err.status === 401 || err.code === 'AUTH_FAILED') {
    return new OrchestratorError('Custom provider authentication failed', 401, 'AUTH_FAILED');
  }
  if (err.status === 429 || err.code === 'RATE_LIMIT' || err.statusCode === 'RATE_LIMITED') {
    return new OrchestratorError(
      'AI provider rate-limited this request (HTTP 429). Wait a moment or switch models in AI Provider Settings.',
      429,
      'UPSTREAM_RATE_LIMITED',
    );
  }
  if (err.status === 503) {
    return new OrchestratorError(
      'AI provider returned HTTP 503 (Service Unavailable). Check your AI provider key, model, or retry shortly.',
      503,
      'UPSTREAM_UNAVAILABLE',
    );
  }
  if (err.statusCode === 'ABORTED') {
    return new OrchestratorError('Autofill request was aborted', 499, 'ABORTED');
  }
  if (err.statusCode === 'TIMEOUT') {
    return new OrchestratorError('Autofill request timed out', 504, 'TIMEOUT');
  }
  if (err.statusCode === 'INVALID_RESPONSE') {
    return new OrchestratorError(redactSensitiveText(err.message), 502, err.code || 'INVALID_RESPONSE');
  }
  return err;
}

/**
 * Executes combobox option choice on the server.
 */
export async function executeChoose(
  req: ChooseApiRequest,
  actorId: string,
  options?: OrchestratorOptions
): Promise<ChooseApiResponse> {
  checkFeatureFlag();

  if (!req || !req.candidateId) {
    throw new OrchestratorError('candidateId is required', 400, 'BAD_REQUEST');
  }

  if (!req.question || !Array.isArray(req.options)) {
    throw new OrchestratorError('question and options array are required', 400, 'BAD_REQUEST');
  }
  if (isBlockedAutofillField({ ...req.question, options: req.options })) {
    throw new OrchestratorError('This question requires manual review.', 422);
  }

  const db = await getDb(options);
  const { data: candidate, error } = await db
    .from('candidates')
    .select('*')
    .eq('id', req.candidateId)
    .eq('user_id', actorId)
    .maybeSingle();

  if (error || !candidate) {
    throw new OrchestratorError(
      'Candidate not found or unauthorized',
      404,
      'NOT_FOUND'
    );
  }
  if (candidate.provenance_status !== 'confirmed' || isUnreviewedResume(candidate.confirmed_facts ?? {})) {
    throw new OrchestratorError('Save a confirmed candidate profile before using AI autofill.', 422);
  }
  if (
    typeof req.candidateVersion === 'number' &&
    typeof candidate.version === 'number' &&
    req.candidateVersion !== candidate.version
  ) {
    throw new OrchestratorError(
      'Candidate profile changed since autofill began. Refresh the panel and re-run autofill.',
      409,
      'PROFILE_REVISION_STALE',
    );
  }

  const deadlineAt =
    options?.globalDeadlineMs !== undefined
      ? Date.now() + Math.max(1, options.globalDeadlineMs)
      : Date.now() + DEFAULT_GLOBAL_DEADLINE_MS;

  try {
    const facts = await loadVerifiedFacts(actorId, candidate, [req.question], db, options);
    const jevKey = process.env.TYPESAFE_API_KEY?.trim();
    let config: ReturnType<typeof loadProviderConfig> | undefined;
    const getConfig = () => config ??= loadProviderConfig(actorId, db);
    const chooseResult = await withUpstreamTransientRetry(
      () =>
        chooseComboboxOption(
          req.question,
          req.options,
          facts,
          async () =>
            buildProviderClient(actorId, db, await getConfig(), { ...options, task: 'autofill_choose' }),
          jevKey ? async (label, offered, profile) => {
            const settings = await getConfig();
            if (isPortalMode(settings) || (settings?.mode && settings.mode !== 'server')) return undefined;
            return requestJevChoice(jevKey, label, offered, profile, options?.fetchFn);
          } : undefined,
          req.context,
          candidate.confirmed_facts?.date_of_birth,
        ),
      options?.rateLimitRetryDelaysMs,
      options?.signal ?? req.context?.signal,
      deadlineAt,
    );
    return {
      ok: true,
      choice: chooseResult.choice,
      evidenceIds: chooseResult.evidenceIds || [],
      reason: chooseResult.reason,
      telemetry: chooseResult.telemetry,
    };
  } catch (err: any) {
    throw mapOrchestratorProviderError(err);
  }
}
