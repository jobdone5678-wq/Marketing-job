import { browser } from 'wxt/browser';
import { track } from './analytics';
import {
  ExtensionApiError,
  generateAutofillAnswer,
  getAutofillSessionProfile,
  getAutofillSettings,
  getDemographicPreferences,
  getReusableAnswers,
  getSavedResumeFile,
  requestAutofillChoice,
  requestAutofillPlan,
  type AutofillProfile,
  type PlanApiResponse,
} from './nextkinhr';
import { nameSome, saveChosenAnswers } from './saveAnswers';
export { saveChosenAnswers };
import { isAutofillProse, isBlockedAutofillField, isPrivateAutofillField } from './autofillSafety';
import {
  demographicChoices,
  demographicKey,
  mixedDemographicChoices,
  type DemographicPreferences,
} from '../../src/lib/profile/demographic-preferences';
import {
  hasExplicitCountryInLabel,
  inferQuestionDescriptor,
  type Field,
  type FormContext,
} from '../../src/lib/ai/planner';
import type {
  AutofillRunMetrics,
  FieldLifecycleRecord,
  FieldLifecycleState,
} from '../../src/lib/ai/autofill-api-types';
import {
  mergeDomStats,
  sanitizeDebugReport,
  type AutofillDebugReport,
  type DomScanStats,
  type FieldCheckpoints,
  type ResumeDebugSummary,
} from './autofillDebug';
import { recoverComboboxWrite, recoverDomWrite, computeRunMetrics, detectFrameworkResets } from './recovery';
import { extractCountryCodeFromLocation, US_STATE_NAME_BY_CODE } from './countryResolver';
import { validateGroundedAnswer } from '../../src/lib/ai/grounded';
import { findReusableAnswer } from '../../src/lib/ai/reusable-answers';
import { buildVerifiedFacts } from '../../src/lib/ai/verified-facts';
import { asksVisaSponsorship, matchFieldKey, normalizeLabel, offeredChoice, workAuthorizationCountry } from './fieldKeys';
import { countryLabel } from './labels';
import { profileToValues } from './form';
import { confirmedFieldValue, looksLikeApplication, planLabelFills, scopeToApplication } from './fillPlan';
import { computeStepId, getOrRotateApplicationSession, scopedResolvedKey, type ApplicationSession } from './applicationSession';
import { walkFills, type WalkHooks } from './formWalk';
import { PlanRefused } from './planRefused';
import type {
  AutofillTarget,
  ComboboxStep,
  FramedField,
  LabelFill,
  RuntimeMessage,
} from './protocol';

const CLIENT_429_RETRY_DELAY_MS = 1200;

async function waitForRetry(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  if (delayMs <= 0) return true;
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function retryOnceOnRateLimit<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (
      err instanceof ExtensionApiError &&
      (err.status === 429 || err.status === 503) &&
      (await waitForRetry(CLIENT_429_RETRY_DELAY_MS, signal))
    ) {
      return fn();
    }
    throw err;
  }
}

export interface AutofillDiagnostics {
  requiresReview: Array<{ fieldId?: string; label: string; value?: string; reason?: string }>;
  unresolved: Array<{
    fieldId?: string;
    label: string;
    reason?: string;
    reasonCode?: string;
    stage?: string;
    retryable?: boolean;
  }>;
}

/** What a fill tells the side panel, and asks of it. */
export interface FillPanel {
  /** A line for the panel's notices. */
  notice(text: string): void;
  /** Tabs the candidate explicitly authorised with "Fill it anyway". Later steps of a
   *  multi-step ATS form have no resume upload, so this keeps them from re-asking on
   *  every step while preserving the one-time confirmation on a new tab. */
  authorizedTabs?: Set<number>;
  /** Offer "Fill it anyway" with what it would run, or withdraw the offer (null). */
  offerOverride(run: ((signal: AbortSignal) => Promise<void>) | null): void;
  /** What the walk reports back. */
  walk: WalkHooks;
  /** Read the page's form again, so the checklist follows what was filled. */
  refreshPlan(): Promise<void>;
  /** A question whose answer NextKinHR now holds, so it is not offered for saving. */
  known(label: string): void;
  /** The plan refused the agent: the panel shows its upgrade offer. */
  refused(err: PlanRefused): void;
  /** Structured diagnostics for fields requiring review or unresolved after planning. */
  diagnostics?(report: AutofillDiagnostics): void;
  /** Full 14-state lifecycle ledger and independent run metrics reported at completion. */
  lifecycleReport?(report: { fields: FieldLifecycleRecord[]; metrics: AutofillRunMetrics }): void;
  /** Sanitized 7-checkpoint per-field run diagnostics for developer inspection and copying. */
  debugReport?(report: AutofillDebugReport): void;
  /** Maximum inventory fields sent per `/autofill/plan` page (defaults to 150; paginates larger forms). */
  planPageSize?: number;
  /** Set to 0 for a fast, silent run instead of the default watched walk. */
  walkDelayMs?: number;
}

function fieldKey(field: { fieldId?: string; frame?: number; form?: number; label: string }) {
  if (field.fieldId) return `${field.frame ?? 0}:${field.fieldId}`;
  return `${field.frame}:${field.form}:${normalizeLabel(field.label)}`;
}

type CapturedPlannerField = Field & {
  id: string;
  placeholder?: string;
  section?: string;
  sectionIndex?: number;
  snapshotId?: string;
  currentValue?: string;
  userEdited?: boolean;
  optionsState?: FramedField['optionsState'];
  parentFieldIds?: string[];
};

function plannerField(field: FramedField): CapturedPlannerField {
  const id = field.fieldId ? `${field.frame}:${field.fieldId}` : `${field.frame}:${field.form}:${field.index}`;
  const currentValue = field.currentValue ?? field.value;
  return {
    id,
    label: field.label,
    ...(field.name ? { name: field.name } : {}),
    type: field.tag === 'textarea' ? 'textarea' : field.type,
    required: field.required,
    combo: field.combo,
    ...(field.multiple ? { multiple: true } : {}),
    options: field.options,
    ...(field.optionsState ? { optionsState: field.optionsState } : {}),
    frame: field.frame,
    form: field.form,
    ...(field.helperText ? { helperText: field.helperText } : {}),
    ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    ...(field.section ? { section: field.section } : {}),
    ...(field.sectionIndex !== undefined ? { sectionIndex: field.sectionIndex } : {}),
    ...(field.snapshotId ? { snapshotId: field.snapshotId } : {}),
    ...(currentValue ? { currentValue } : {}),
    ...(field.userEdited !== undefined ? { userEdited: field.userEdited } : {}),
    ...(field.parentFieldIds?.length ? { parentFieldIds: field.parentFieldIds.map((parentId) => `${field.frame}:${parentId}`) } : {}),
    ...(field.widgetType ? { widgetType: field.widgetType } : {}),
  };
}

function isUpstreamLocationField(field: FramedField): boolean {
  const key = matchFieldKey(field.label, field);
  if (key === 'intendedWorkCountry' || key === 'country' || key === 'city' || key === 'location') return true;
  const desc = inferQuestionDescriptor(plannerField(field));
  return (
    desc.canonical_name === 'intended_work_country' ||
    desc.canonical_name === 'country' ||
    desc.canonical_name === 'location'
  );
}

function hasEarlierUnfilledLocation(fields: FramedField[], index: number, done?: ReadonlySet<string>): boolean {
  for (let i = 0; i < index; i++) {
    const candidate = fields[i];
    if (candidate && isUpstreamLocationField(candidate) && !done?.has(fieldKey(candidate))) return true;
  }
  return false;
}

function isLocationLinkedWorkAuth(label: string): boolean {
  return asksVisaSponsorship(label) || matchFieldKey(label) === 'visaSponsorshipNeeded' || Boolean(workAuthorizationCountry(label));
}

function splitCheckboxChoices(value: string, options?: string[]): string[] | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!options?.length) {
    const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    return parts.length ? Array.from(new Set(parts)) : undefined;
  }
  const exact = options.find((opt) => opt === trimmed || opt.toLowerCase() === trimmed.toLowerCase());
  if (exact) return [exact];

  const sorted = options.toSorted((a, b) => b.length - a.length);
  const matched: string[] = [];
  let rest = trimmed;
  while (rest.length > 0) {
    rest = rest.replace(/^[,\s]+/, '');
    if (!rest) break;
    const hit =
      sorted.find((opt) => rest.startsWith(opt) && /^(?:\s*,\s*|$)/.test(rest.slice(opt.length))) ??
      sorted.find(
        (opt) =>
          rest.toLowerCase().startsWith(opt.toLowerCase()) &&
          /^(?:\s*,\s*|$)/.test(rest.slice(opt.length)),
      );
    if (!hit) break;
    if (!matched.includes(hit)) matched.push(hit);
    rest = rest.slice(hit.length);
  }
  if (matched.length > 0 && rest.replace(/^[,\s]+/, '').length === 0) {
    return matched;
  }

  const fallbackParts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  const mapped: string[] = [];
  for (const part of fallbackParts) {
    const match = options.find((opt) => opt === part || opt.toLowerCase() === part.toLowerCase());
    if (!match) return undefined;
    if (!mapped.includes(match)) mapped.push(match);
  }
  return mapped.length ? mapped : undefined;
}

function unambiguousContextCountry(context: FormContext): string | undefined {
  const codes = new Set<string>();
  for (const raw of [context.jobTitle, context.pageTitle]) {
    if (!raw) continue;
    for (const segment of raw.split(/[-–—|,/()]+/)) {
      const token = segment.trim();
      if (!token) continue;
      if (/^[a-z]{2}$/i.test(token) && !/^(?:US|UK)$/.test(token)) continue;
      const code = extractCountryCodeFromLocation(token);
      if (code) codes.add(code);
    }
  }
  return codes.size === 1 ? Array.from(codes)[0] : undefined;
}

function fallbackLocationSearch(
  field: FramedField,
  profile: { location?: string; country?: string; intended_work_country?: string },
  values: Record<string, string>,
): string | undefined {
  if (!isUpstreamLocationField(field)) return undefined;
  const helper = field.helperText ?? '';
  if (/\bcity\b/i.test(helper) && profile.location?.trim()) {
    const location = profile.location.trim();
    if (matchFieldKey(field.label, field) !== 'intendedWorkCountry') return location;
    const country = values.intendedWorkCountry?.trim();
    const intended = extractCountryCodeFromLocation(country);
    const home = extractCountryCodeFromLocation(profile.country);
    const source = extractCountryCodeFromLocation(location);
    if (intended && (source ?? home) === intended) {
      return source ? location : [location, country].filter(Boolean).join(', ');
    }
  }
  const direct = values.intendedWorkCountry?.trim() || profile.country?.trim() || profile.location?.trim();
  return direct || undefined;
}

function fallbackComboSearch(
  field: FramedField,
  profile: AutofillProfile,
  values: Record<string, string>,
  bank: ReadonlyArray<{ question?: string; answer: string }> = [],
): string | undefined {
  const loc = fallbackLocationSearch(field, profile, values);
  if (loc) return loc;

  if (matchFieldKey(field.label, field) === 'state' && values.state?.trim()) {
    const rawState = values.state.trim();
    const fullName = US_STATE_NAME_BY_CODE[rawState.toUpperCase()];
    return fullName ? fullName.replace(/\b\w/g, (ch) => ch.toUpperCase()) : rawState;
  }

  const norm = normalizeLabel(field.label);
  const rowIdx = typeof field.sectionIndex === 'number' && field.sectionIndex >= 0 ? field.sectionIndex : undefined;
  const eduList = Array.isArray(profile.education_history) ? profile.education_history : [];
  const empList = Array.isArray(profile.employment_history) ? profile.employment_history : [];
  const eduRow = rowIdx !== undefined ? eduList[rowIdx] : eduList[0];
  const empRow = rowIdx !== undefined ? empList[rowIdx] : empList[0];

  if (/\b(?:school|university|college|institution|alma mater)\b/.test(norm)) {
    const val = eduRow?.institution?.trim() || (rowIdx === undefined || rowIdx === 0 ? profile.university?.trim() : '');
    return val || undefined;
  }
  if (/\b(?:degree|education level|highest (?:degree|education|qualification))\b/.test(norm)) {
    const val = eduRow?.degree?.trim() || (rowIdx === undefined || rowIdx === 0 ? profile.degree?.trim() : '');
    return val || undefined;
  }
  if (/\b(?:major|field of study|discipline|concentration|area of study|coursework)\b/.test(norm)) {
    const val = eduRow?.major?.trim() || (rowIdx === undefined || rowIdx === 0 ? profile.major?.trim() : '');
    return val || undefined;
  }
  if (/\b(?:employer|company|organization)\b/.test(norm) && !/\bhow did you\b/.test(norm)) {
    const val = empRow?.employer?.trim() || (rowIdx === undefined || rowIdx === 0 ? profile.current_employer?.trim() : '');
    return val || undefined;
  }
  if (/\b(?:job title|position|role)\b/.test(norm) && !/\bsource\b/.test(norm)) {
    const val = empRow?.title?.trim() || (rowIdx === undefined || rowIdx === 0 ? profile.current_job_title?.trim() : '');
    return val || undefined;
  }
  if (/\b(?:certif\w*|licen[cs]\w*)\b/.test(norm) && !/\b(?:driver|authorized)\b/.test(norm)) {
    return profile.certifications?.[0]?.trim() || undefined;
  }
  if (/\bphone\b.*\b(?:country|code|prefix|dial)\b|\b(?:country|dialing)\s*code\b/.test(norm)) {
    const dialMatch = profile.phone?.trim().match(/^\+(\d{1,3})\b/);
    const countrySeed = profile.country?.trim() || values.country?.trim();
    return countrySeed || (dialMatch ? `+${dialMatch[1]}` : undefined);
  }
  if (/\b(?:how did you hear|where did you (?:hear|learn|find)|application source|referral source)\b/.test(norm) && bank.length) {
    const hit = findReusableAnswer(field.label, bank as Parameters<typeof findReusableAnswer>[1]);
    return hit?.answer?.trim() || undefined;
  }
  return undefined;
}

async function ask(message: RuntimeMessage) {
  return (await browser.runtime.sendMessage(message)) as RuntimeMessage | undefined;
}

async function jobContext(target: AutofillTarget): Promise<FormContext> {
  const reply = await ask({ kind: 'GET_PAGE_SNAPSHOT', target }).catch(() => undefined);
  if (reply?.kind !== 'PAGE_SNAPSHOT' || !reply.snapshot.url) return {};
  const { jobPosting, headline, title, url } = reply.snapshot;
  if (!URL.canParse(url)) return {};
  const page = new URL(url);
  return {
    pageTitle: title.slice(0, 300),
    jobTitle: (jobPosting?.title || headline).slice(0, 300),
    company: jobPosting?.company?.slice(0, 300),
    jobDescription: jobPosting?.description?.slice(0, 5000),
    url: page.origin + page.pathname,
  };
}

export async function runAutofill(token: string, panel: FillPanel, signal: AbortSignal) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
  const target = { tabId: tab.id, url: tab.url };
  await fillApplication(token, panel, signal, target);
}

const scopeSectionKey = (f: { frame: number; form: number; section?: string }) =>
  `${f.frame}:${f.form}:${f.section ?? ''}`;

async function fillApplication(
  token: string,
  panel: FillPanel,
  signal: AbortSignal,
  target: AutofillTarget,
  force = false
) {
  const stopped = () => signal.aborted || panel.walk.stopped();
  const startedAt = Date.now();
  const runId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `run-${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
  const done = new Set<string>();
  const scopes = new Set<string>();
  const inventory = new Map<string, FramedField>();
  const lifecycle = new Map<string, FieldLifecycleRecord>();
  const checkpoints = new Map<string, FieldCheckpoints>();
  const plannedDecisionFieldIds = new Set<string>();
  const committedValues = new Map<string, string>();
  const failedFieldIds = new Set<string>();
  const issues: string[] = [];
  const requiresReviewItems: AutofillDiagnostics['requiresReview'] = [];
  const unresolvedDiagnostics: AutofillDiagnostics['unresolved'] = [];
  const seenDiagnosticKeys = new Set<string>();
  const httpRequests = { plan: 0, choose: 0, generateAnswer: 0, resume: 0, total: 0 };
  let totalLlmRequests = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let recoveryAttemptedCount = 0;
  let recoverySucceededCount = 0;
  let accessibleControlsEstimate = 0;
  let initialDomStats: DomScanStats = { rawControls: 0, excluded: {} };
  let initialLogicalQuestions = 0;
  let resumeStatusSummary: ResumeDebugSummary = { status: 'not_present' };
  let recoveredInCurrentWalk = false;

  const setCheckpoint = (id: string, patch: Partial<FieldCheckpoints>, field?: FramedField) => {
    const prev = checkpoints.get(id) ?? {
      domDiscovery: 'discovered',
      classification: field?.widgetType ?? field?.type ?? 'unknown',
      candidateContext: 'pending',
      aiPlanning: 'pending',
      grounding: 'pending',
      execution: 'pending',
      verification: 'pending',
    };
    checkpoints.set(id, { ...prev, ...patch });
  };

  const setLifecycle = (
    field: FramedField,
    state: FieldLifecycleState,
    patch: Partial<Pick<FieldLifecycleRecord, 'value' | 'reason' | 'reasonCode' | 'attempts'>> = {},
  ) => {
    const id = plannerField(field).id;
    const prev = lifecycle.get(id);
    lifecycle.set(id, {
      fieldId: id,
      snapshotId: field.snapshotId ?? prev?.snapshotId,
      frame: field.frame,
      form: field.form,
      label: field.label,
      ...(field.section ? { section: field.section } : prev?.section ? { section: prev.section } : {}),
      ...(field.sectionIndex !== undefined
        ? { sectionIndex: field.sectionIndex }
        : prev?.sectionIndex !== undefined
          ? { sectionIndex: prev.sectionIndex }
          : {}),
      ...(field.widgetType ? { widgetType: field.widgetType } : prev?.widgetType ? { widgetType: prev.widgetType } : {}),
      state,
      attempts: patch.attempts ?? prev?.attempts ?? 0,
      ...(patch.value !== undefined ? { value: patch.value } : prev?.value !== undefined ? { value: prev.value } : {}),
      ...(patch.reason !== undefined ? { reason: patch.reason } : prev?.reason !== undefined ? { reason: prev.reason } : {}),
      ...(patch.reasonCode !== undefined
        ? { reasonCode: patch.reasonCode }
        : prev?.reasonCode !== undefined
          ? { reasonCode: prev.reasonCode }
          : {}),
    });
  };
  const registerDiscoveredFields = (allFields: FramedField[]) => {
    for (const field of allFields) {
      if (!scopes.has(`${field.frame}:${field.form}`)) continue;
      const id = plannerField(field).id;
      inventory.set(id, field);
      if (!checkpoints.has(id)) {
        const val = (field.currentValue ?? field.value).trim();
        setCheckpoint(
          id,
          {
            domDiscovery: `frame:${field.frame}:form:${field.form}`,
            classification: `${field.widgetType ?? field.type}${field.combo ? ':combo' : ''}${field.required ? ':required' : ''}`,
            ...(val ? { execution: 'pre_filled', verification: 'preserved_existing' } : {}),
            ...(field.unavailable ? { execution: `unavailable:${field.unavailable}`, verification: 'unsupported' } : {}),
          },
          field,
        );
      }
      if (!lifecycle.has(id)) {
        const val = (field.currentValue ?? field.value).trim();
        const initialState: FieldLifecycleState =
          field.userEdited || val ? 'preserved_existing' : field.unavailable ? 'unsupported' : 'discovered';
        setLifecycle(field, initialState, ...(val ? [{ value: val }] : []));
      }
    }
  };
  const recordRequiresReview = (entry: AutofillDiagnostics['requiresReview'][number]) => {
    const diagKey = `review:${entry.fieldId ?? entry.label}`;
    if (seenDiagnosticKeys.has(diagKey)) return;
    seenDiagnosticKeys.add(diagKey);
    requiresReviewItems.push(entry);
  };
  const recordUnresolved = (entry: AutofillDiagnostics['unresolved'][number]) => {
    const diagKey = `unresolved:${entry.fieldId ?? entry.label}:${entry.reasonCode ?? ''}`;
    if (seenDiagnosticKeys.has(diagKey)) return;
    seenDiagnosticKeys.add(diagKey);
    unresolvedDiagnostics.push(entry);
  };
  let started = false;
  let hasNextStep = false;
  let usedAi = false;
  let planningFailed = false;
  let resumeAttached = false;
  const hooks: WalkHooks = {
    ...panel.walk,
    stopped,
    delayMs: panel.walkDelayMs,
    unresolved(fill, status, verificationError) {
      const id = fill.fieldId ? `${fill.frame ?? 0}:${fill.fieldId}` : undefined;
      const field = id ? inventory.get(id) : undefined;
      if (field) {
        setCheckpoint(fieldKey(field), { execution: `failed:${status}`, verification: verificationError ? 'rejected' : 'failed' }, field);
        setLifecycle(
          field,
          status === 'not_fillable' && /manual review/i.test(verificationError ?? '')
            ? 'requires_review'
            : 'failed_after_recovery',
          {
            reason: verificationError || `The form did not accept this fill (${status}).`,
            reasonCode: `DOM_${status.toUpperCase()}`,
          },
        );
      }
      recordUnresolved({
        ...(fill.fieldId ? { fieldId: fieldKey({ ...fill, frame: fill.frame ?? 0 }) } : {}),
        label: fill.label,
        reason: verificationError || `The form did not accept this fill (${status}).`,
        reasonCode: `DOM_${status.toUpperCase()}`,
        stage: 'dom',
        retryable: false,
      });
    },
    answered(label, frame, form, fieldId) {
      done.add(fieldKey({ fieldId, label, frame, form }));
      if (fieldId) {
        const id = `${frame ?? 0}:${fieldId}`;
        const field = inventory.get(id);
        if (field) {
          setCheckpoint(id, { execution: 'committed', verification: 'verified_filled' }, field);
          setLifecycle(field, 'verified_filled', {
            value: committedValues.get(id) ?? field.currentValue ?? field.value,
          });
        }
      }
      panel.known(label);
      panel.walk.answered(label, frame, form, fieldId);
    },
    async recover(fill, outcome) {
      const id = fill.fieldId
        ? `${fill.frame ?? 0}:${fill.fieldId}`
        : `${fill.frame ?? 0}:${fill.form ?? 0}:${normalizeLabel(fill.label)}`;
      const sourceField =
        inventory.get(id) ??
        Array.from(inventory.values()).find((f) => normalizeLabel(f.label) === normalizeLabel(fill.label));
      if (!sourceField) return undefined;
      const prevAttempts = lifecycle.get(plannerField(sourceField).id)?.attempts ?? 1;
      if (prevAttempts >= 3) return undefined;
      setLifecycle(sourceField, 'recovering', { attempts: prevAttempts + 1 });
      recoveryAttemptedCount += 1;
      const recovered = await recoverDomWrite({
        fill,
        field: sourceField,
        outcome,
        waitMs: panel.walkDelayMs === 0 ? 0 : 120,
        readLiveFields: async () => {
          const reply = await ask({ kind: 'GET_FRAMED_FORM', target });
          if (reply?.kind !== 'FRAMED_FORM') return [];
          registerDiscoveredFields(reply.fields);
          return reply.fields;
        },
        retryWrite: async (nextFill) => {
          const applied = (await browser.runtime.sendMessage({
            kind: 'FILL_BY_LABEL',
            fills: [nextFill],
            reveal: true,
            target,
          } satisfies RuntimeMessage)) as RuntimeMessage | undefined;
          return applied?.kind === 'FILL_OUTCOMES' ? applied.outcomes[0] : undefined;
        },
      });
      if (recovered.reboundField) {
        inventory.set(plannerField(recovered.reboundField).id, recovered.reboundField);
      }
      if (recovered.recovered && recovered.outcome) {
        recoverySucceededCount += 1;
        recoveredInCurrentWalk = true;
        const reboundId = recovered.reboundField ? plannerField(recovered.reboundField).id : id;
        committedValues.set(reboundId, recovered.outcome.verifiedValue ?? fill.value);
        return {
          outcome: recovered.outcome,
          fill: recovered.reboundField
            ? {
                ...fill,
                fieldId: recovered.reboundField.fieldId,
                frame: recovered.reboundField.frame,
                form: recovered.reboundField.form,
                label: recovered.reboundField.label,
              }
            : fill,
        };
      }
      return recovered.outcome ? { outcome: recovered.outcome } : undefined;
    },
  };
  const walk = async (fills: LabelFill[]) => {
    for (const f of fills) {
      if (f.fieldId) {
        const id = `${f.frame ?? 0}:${f.fieldId}`;
        committedValues.set(id, f.value);
        const rec = inventory.get(id);
        if (rec) setLifecycle(rec, 'executing', { attempts: (lifecycle.get(id)?.attempts ?? 0) + 1, value: f.value });
      }
    }
    await walkFills(
      fills.map((fill) => ({ ...fill, onlyEmpty: true })),
      hooks,
      target
    );
  };
  async function fillCombobox(
    field: { fieldId?: string; label: string; frame: number; form: number },
    choose: (options: string[], multiple: boolean) => Promise<string | string[] | undefined>,
    search?: string,
    exact = false,
    allowRecovery = true,
  ): Promise<string | undefined> {
    const step = async (
      targetField: { fieldId?: string; label: string; frame: number; form: number },
      action: ComboboxStep['action'],
      value = '',
      expectedSelections?: string[],
      waitMs?: number,
    ) => {
      if (stopped() && action !== 'clear') return;
      const reply = await ask({
        kind: 'COMBOBOX_STEP', target,
        step: {
          action, label: targetField.label, value, frame: targetField.frame, form: targetField.form,
          ...(targetField.fieldId ? { fieldId: targetField.fieldId } : {}),
          onlyEmpty: !expectedSelections?.length, expectedSelections, exact,
          ...(waitMs ? { waitMs } : {}),
        },
      });
      return reply?.kind === 'COMBOBOX_REPLY' ? reply.reply : undefined;
    };

    const runAttempt = async (
      targetField: { fieldId?: string; label: string; frame: number; form: number },
      searchTerm: string | undefined,
      waitMs?: number,
    ): Promise<{ committed?: string; recoverable: boolean; stage: string; code: string }> => {
      hooks.filling(targetField.label);
      const id = targetField.fieldId ? `${targetField.frame}:${targetField.fieldId}` : undefined;
      let queried = false;
      try {
        const openReply = await step(targetField, 'open');
        const opened = openReply?.status === 'opened';
        if (!opened) {
          if (id) setCheckpoint(id, { execution: `combo_open:${openReply?.status ?? 'no_reply'}`, verification: 'failed' });
          return { recoverable: true, stage: 'open', code: 'COMBO_OPEN_FAILED' };
        }
        let offer = await step(targetField, 'options');
        let options = offer?.options ?? [];
        let chosen = options.length && !stopped() ? await choose(options, offer?.multiple === true) : undefined;
        if (searchTerm && (!chosen || (Array.isArray(chosen) && !chosen.length)) && !stopped() &&
            !isBlockedAutofillField({ ...targetField, options })) {
          queried = (await step(targetField, 'query', searchTerm, undefined, waitMs))?.status === 'queried';
          if (queried) {
            offer = await step(targetField, 'options');
            options = offer?.options ?? [];
            chosen = options.length && !stopped() ? await choose(options, offer?.multiple === true) : undefined;
          }
          const cityOnly = searchTerm.includes(',') ? searchTerm.split(',')[0]?.trim() : '';
          if (cityOnly && !options.length && !stopped()) {
            const cityQueried = (await step(targetField, 'query', cityOnly, undefined, waitMs))?.status === 'queried';
            if (cityQueried) {
              queried = true;
              offer = await step(targetField, 'options');
              options = offer?.options ?? [];
              chosen = options.length && !stopped() ? await choose(options, offer?.multiple === true) : undefined;
            }
          }
        }
        if (stopped()) return { recoverable: false, stage: 'aborted', code: 'ABORTED' };
        if (!options.length) {
          if (id) setCheckpoint(id, { execution: 'combo_empty_options', verification: 'failed' });
          return { recoverable: true, stage: 'options', code: searchTerm ? 'COMBO_SEARCH_EMPTY' : 'COMBO_EMPTY_OPTIONS' };
        }
        const choices = Array.isArray(chosen) ? chosen : chosen ? [chosen] : [];
        if (!choices.length || (choices.length > 1 && !offer?.multiple)) {
          if (id) setCheckpoint(id, { grounding: 'no_matching_choice', execution: 'combo_unselected' });
          return { recoverable: false, stage: 'resolve', code: 'COMBO_NO_MATCHING_OPTION' };
        }
        const committed: string[] = [];
        let lastCommittedDisplay = '';
        for (const choice of choices) {
          if (stopped() || !options.includes(choice)) {
            return { recoverable: false, stage: 'resolve', code: 'COMBO_OPTION_MISMATCH' };
          }
          if (committed.length && (await step(targetField, 'open'))?.status !== 'opened') {
            return { recoverable: true, stage: 'reopen', code: 'COMBO_REOPEN_FAILED' };
          }
          let activeChoice = choice;
          let activeOptions = options;
          const seenSignatures = new Set<string>([activeOptions.map(normalizeLabel).join('\u0001')]);
          const MAX_HIERARCHY_DEPTH = 4;
          let hierarchySelected = false;
          for (let depth = 0; depth < MAX_HIERARCHY_DEPTH; depth++) {
            const selReply = await step(targetField, 'select', activeChoice, committed.slice());
            if (selReply?.status === 'submenu_opened' && selReply.options?.length && !offer?.multiple) {
              const nextSig = selReply.options.map(normalizeLabel).join('\u0001');
              if (seenSignatures.has(nextSig)) {
                return { recoverable: false, stage: 'select', code: 'COMBO_HIERARCHY_CYCLE' };
              }
              seenSignatures.add(nextSig);
              activeOptions = selReply.options;
              const nextPick = await choose(activeOptions, false);
              const nextChoice = Array.isArray(nextPick) ? nextPick[0] : nextPick;
              if (!nextChoice || !activeOptions.includes(nextChoice)) {
                if (id) setCheckpoint(id, { grounding: 'no_matching_choice', execution: 'combo_submenu_unmatched' });
                return { recoverable: false, stage: 'resolve', code: 'COMBO_NO_MATCHING_OPTION' };
              }
              activeChoice = nextChoice;
              continue;
            }
            if (selReply?.status !== 'selected') {
              if (id) setCheckpoint(id, { execution: `combo_select:${selReply?.status ?? 'failed'}`, verification: 'failed' });
              return { recoverable: true, stage: 'select', code: 'COMBO_DID_NOT_COMMIT' };
            }
            hierarchySelected = true;
            break;
          }
          if (!hierarchySelected) {
            return { recoverable: false, stage: 'select', code: 'COMBO_HIERARCHY_MAX_DEPTH' };
          }
          const verified = await step(targetField, 'verify', activeChoice);
          if (verified?.status !== 'verified') {
            if (id) setCheckpoint(id, { execution: 'combo_committed', verification: `combo_verify:${verified?.status ?? 'failed'}` });
            return { recoverable: true, stage: 'verify', code: 'COMBO_VERIFY_MISMATCH' };
          }
          const display = verified.committed?.trim() || activeChoice;
          committed.push(activeChoice);
          lastCommittedDisplay = display;
          hooks.wrote();
        }
        hooks.answered(targetField.label, targetField.frame, targetField.form, targetField.fieldId);
        return {
          committed: choices.length === 1 ? lastCommittedDisplay : committed.join(', '),
          recoverable: false,
          stage: 'verify',
          code: 'VERIFIED',
        };
      } finally {
        if (queried) await step(targetField, 'clear').catch(() => undefined);
        hooks.filling(null);
      }
    };

    try {
      const first = await runAttempt(field, search);
      if (first.committed) return first.committed;
      if (first.recoverable && allowRecovery && !stopped()) {
        const sourceId = field.fieldId ? `${field.frame}:${field.fieldId}` : `${field.frame}:${field.form}:${normalizeLabel(field.label)}`;
        const sourceField = inventory.get(sourceId);
        if (sourceField) {
          recoveryAttemptedCount += 1;
          setLifecycle(sourceField, 'recovering', {
            attempts: (lifecycle.get(sourceId)?.attempts ?? 1) + 1,
            reasonCode: first.code,
          });
          const recovery = await recoverComboboxWrite({
            field: sourceField,
            search,
            waitMs: panel.walkDelayMs === 0 ? 0 : 80,
            readLiveFields: async () => {
              const reply = await ask({ kind: 'GET_FRAMED_FORM', target });
              if (reply?.kind !== 'FRAMED_FORM') return [];
              registerDiscoveredFields(reply.fields);
              return reply.fields;
            },
            retryCombo: async (rebound, altSearch) => {
              const retried = await runAttempt(rebound, altSearch ?? search, 3500);
              return retried.committed;
            },
          });
          if (recovery.recovered && recovery.committed) {
            recoverySucceededCount += 1;
            recoveredInCurrentWalk = true;
            return recovery.committed;
          }
        }
      }
      return undefined;
    } catch (err) {
      if (err instanceof PlanRefused || (err instanceof ExtensionApiError && [401, 403, 429].includes(err.status))) {
        throw err;
      }
      if (!stopped()) issues.push(field.label);
      return undefined;
    }
  }
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (stopped() || tab?.id !== target.tabId || tab.url !== target.url) return;
    const observed = await ask({ kind: 'GET_FRAMED_FORM', target });
    if (stopped()) return;
    if (observed?.kind !== 'FRAMED_FORM' || (!observed.fields.length && !observed.uploads.some((upload) => upload.resume))) {
      panel.notice('No form fields found on this page.');
      return;
    }
    const authorized = force || panel.authorizedTabs?.has(target.tabId) === true;
    if (!authorized && !observed.fields.some((field) => field.applicationForm) && !looksLikeApplication(observed.uploads, observed.easyApply)) {
      panel.notice(
        "This doesn't look like the application form. Open the application, or choose Fill it anyway."
      );
      panel.offerOverride((nextSignal) => {
        panel.authorizedTabs?.add(target.tabId);
        return fillApplication(token, panel, nextSignal, target, true);
      });
      return;
    }
    const resumeUploadsAll = observed.uploads.filter((upload) => upload.resume);
    const scoped = scopeToApplication(
      observed.fields,
      resumeUploadsAll.length ? resumeUploadsAll : observed.uploads,
    );
    const scopeEvidence = [...scoped, ...(resumeUploadsAll.length ? resumeUploadsAll : observed.uploads.slice(0, 1))];
    for (const { frame, form } of scopeEvidence) {
      scopes.add(`${frame}:${form}`);
    }
    if (scopes.size === 0) {
      panel.notice('No form fields found on this page.');
      return;
    }
    panel.offerOverride(null);
    started = true;
    initialDomStats = observed.domStats ?? mergeDomStats([]);
    initialLogicalQuestions = observed.fields.length;
    for (const field of scoped) inventory.set(plannerField(field).id, field);
    accessibleControlsEstimate = scoped.reduce((sum, f) => sum + (f.controlCount ?? 1), 0);
    registerDiscoveredFields(scoped);
    const knownFieldIds = new Set(scoped.map((f) => plannerField(f).id));
    const committedParentsByScope = new Map<string, string[]>();
    const dynamicParentsByFieldId = new Map<string, string[]>();
    const recoverableRetryKeys = new Set<string>();
    const previouslyResolved: Record<string, string> = {};
    let appSession: ApplicationSession | null = null;
    const recordCommittedParent = (f: FramedField) => {
      const pid = f.fieldId ?? `${f.form}:${f.index}`;
      const fullParentId = `${f.frame}:${pid}`;
      for (const key of [scopeSectionKey(f), `${f.frame}:${f.form}`]) {
        const list = committedParentsByScope.get(key) ?? [];
        if (!list.includes(pid)) list.push(pid);
        committedParentsByScope.set(key, list);
      }
      // Invalidate any dependent child decisions so refreshed child options can replan.
      for (const candidate of inventory.values()) {
        const deps = candidate.parentFieldIds ?? [];
        if (!deps.some((d) => d === pid || `${candidate.frame}:${d}` === fullParentId)) continue;
        const cKey = fieldKey(candidate);
        if (!done.has(cKey)) recoverableRetryKeys.add(cKey);
      }
    };
    const recordResolvedValue = (f: FramedField, val: string, labelCount = 1) => {
      if (!val.trim() || isPrivateAutofillField(f) || isBlockedAutofillField(f)) return;
      const scopedKey = scopedResolvedKey(f);
      if (f.section || f.sectionIndex !== undefined || labelCount > 1) {
        previouslyResolved[`${f.section ? `${f.section} ` : ''}${f.sectionIndex !== undefined ? `#${f.sectionIndex + 1} ` : ''}${f.label}`.trim()] = val;
      } else {
        previouslyResolved[f.label] = val;
      }
      if (appSession) {
        appSession.resolvedFields[scopedKey] = {
          label: f.label,
          value: val,
          stepId: appSession.currentStepId,
          section: f.section,
          sectionIndex: f.sectionIndex,
          fingerprint: f.fieldFingerprint,
        };
      }
    };
    const uniqueFields = (fields: FramedField[]) => {
      const counts = new Map<string, number>();
      for (const field of fields) {
        const key = fieldKey(field);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return fields.filter((field) => {
        const key = fieldKey(field);
        const currentVal = (field.currentValue ?? field.value).trim();
        const sessionEdit = appSession?.manualEdits[scopedResolvedKey(field)];
        if (field.userEdited && appSession) {
          appSession.manualEdits[scopedResolvedKey(field)] = currentVal ? 'edited' : 'cleared';
        }
        return (
          scopes.has(`${field.frame}:${field.form}`) &&
          counts.get(key) === 1 &&
          !done.has(key) &&
          !field.unavailable &&
          !field.userEdited &&
          !sessionEdit &&
          !currentVal &&
          field.label.trim() &&
          field.label.length <= 2000 &&
          !(field.type === 'radio' && !field.options?.length && /^(?:yes|no)$/i.test(normalizeLabel(field.label))) &&
          !isBlockedAutofillField(field)
        );
      });
    };
    const recordResolvedFromForm = (allFields: FramedField[]) => {
      const labelCounts = new Map<string, number>();
      for (const f of allFields) {
        if (!scopes.has(`${f.frame}:${f.form}`)) continue;
        const norm = normalizeLabel(f.label);
        labelCounts.set(norm, (labelCounts.get(norm) ?? 0) + 1);
      }
      for (const f of allFields) {
        const val = (f.currentValue ?? f.value).trim();
        if (!f.unavailable && scopes.has(`${f.frame}:${f.form}`) && val) {
          recordResolvedValue(f, val, labelCounts.get(normalizeLabel(f.label)) ?? 1);
        }
      }
    };
    const attachConditionalParents = (allFields: FramedField[]): FramedField[] =>
      allFields.map((f) => {
        if (!scopes.has(`${f.frame}:${f.form}`)) return f;
        const id = plannerField(f).id;
        if (!knownFieldIds.has(id)) {
          knownFieldIds.add(id);
          const parents =
            committedParentsByScope.get(scopeSectionKey(f)) ??
            committedParentsByScope.get(`${f.frame}:${f.form}`);
          if (parents?.length) {
            dynamicParentsByFieldId.set(id, [...parents]);
          }
        }
        const extra = dynamicParentsByFieldId.get(id);
        if (!extra?.length) return f;
        const merged = Array.from(new Set([...(f.parentFieldIds ?? []), ...extra]));
        return { ...f, parentFieldIds: merged };
      });
    const remaining = async () => {
      const reply = await ask({ kind: 'GET_FRAMED_FORM', target });
      if (reply?.kind !== 'FRAMED_FORM') return [];
      for (const field of reply.fields) {
        if (field.applicationForm) scopes.add(`${field.frame}:${field.form}`);
      }
      const annotated = attachConditionalParents(reply.fields);
      for (const field of annotated) {
        if (scopes.has(`${field.frame}:${field.form}`)) inventory.set(plannerField(field).id, field);
      }
      registerDiscoveredFields(annotated);
      recordResolvedFromForm(annotated);
      return uniqueFields(annotated);
    };

    // Capture page context before writing any candidate data into the form.
    const contextRequest = jobContext(target);
    if (stopped()) return;
    const { data: profile, meta } = await getAutofillSessionProfile(token, signal);
    if (stopped()) return;
    let profileRevision = typeof meta?.profileRevision === 'number' ? meta.profileRevision : undefined;
    const candidateId = meta?.candidateId;
    hasNextStep = observed.hasNextStep === true;
    if (candidateId) {
      const allEmptyOnStep = scoped.every((f) => !(f.currentValue ?? f.value).trim());
      appSession = getOrRotateApplicationSession({
        tabId: target.tabId,
        url: target.url,
        candidateId,
        candidateVersion: profileRevision,
        stepId: computeStepId(target.url, scoped),
        allEmpty: allEmptyOnStep,
      });
      if (appSession.isForwardStepAdvance) {
        for (const r of Object.values(appSession.resolvedFields)) {
          if (!r.value || r.stepId === appSession.currentStepId) continue;
          const contextKey =
            r.section || r.sectionIndex !== undefined
              ? `${r.section ? `${r.section} ` : ''}${r.sectionIndex !== undefined ? `#${r.sectionIndex + 1} ` : ''}${r.label}`.trim()
              : r.label;
          if (!previouslyResolved[contextKey]) previouslyResolved[contextKey] = r.value;
        }
      }
    }
    const resumeUploads = observed.uploads.filter((upload) => upload.resume && scopes.has(`${upload.frame}:${upload.form}`));
    const [upload] = resumeUploads;
    let resumeAttempted = false;
    if (resumeUploads.length > 1) {
      resumeStatusSummary = { status: 'ambiguous_upload_target', reason: 'Multiple resume inputs found', code: 'AMBIGUOUS_UPLOAD_TARGET' };
      panel.notice('Multiple résumé fields found. Choose where to attach the résumé manually.');
    } else if (upload?.hasFile) {
      resumeStatusSummary = { status: 'already_attached' };
    } else if (upload && !upload.hasFile && !candidateId) {
      resumeStatusSummary = { status: 'missing_candidate', reason: 'No confirmed candidate profile active', code: 'MISSING_CANDIDATE' };
      panel.notice('Save a confirmed candidate profile with a résumé to attach it automatically.');
    } else if (upload?.documentKey && !upload.hasFile && candidateId) {
      try {
        httpRequests.resume += 1;
        httpRequests.total += 1;
        const resume = await getSavedResumeFile(candidateId, token, signal);
        if (stopped()) return;
        resumeAttempted = true;
        const reply = await ask({
          kind: 'ATTACH_SAVED_RESUME', target, frame: upload.frame, form: upload.form,
          documentKey: upload.documentKey, resume,
        });
        if (stopped()) return;
        const status = reply?.kind === 'ATTACH_SAVED_RESUME_RESULT' ? reply.status : 'unavailable';
        const replyCode = reply?.kind === 'ATTACH_SAVED_RESUME_RESULT' ? reply.reasonCode : undefined;
        const replyReason = reply?.kind === 'ATTACH_SAVED_RESUME_RESULT' ? reply.reason : undefined;
        if (status === 'attached') {
          resumeAttached = true;
          resumeStatusSummary = { status: 'attached' };
          panel.notice('Saved résumé attached. Review it before submitting.');
        } else if (status === 'incompatible') {
          resumeStatusSummary = {
            status: replyCode ?? 'incompatible_file_type',
            reason: replyReason ?? 'Accepted extensions rejected file type',
            code: (replyCode ?? 'incompatible_file_type').toUpperCase(),
          };
          panel.notice('This form does not accept the saved résumé’s file type.');
        } else if (status === 'already_attached') {
          resumeStatusSummary = { status: 'already_attached' };
        } else {
          const derivedStatus = replyCode ?? (status === 'unavailable' ? 'missing_file_input' : 'file_assignment_failed');
          resumeStatusSummary = {
            status: derivedStatus,
            reason: replyReason ?? `Resume attachment returned ${status}`,
            code: derivedStatus.toUpperCase(),
          };
          panel.notice('Could not attach the saved résumé. Attach it directly on the form.');
        }
      } catch (err) {
        if (stopped()) return;
        const missingDoc = err instanceof ExtensionApiError && err.status === 404;
        resumeStatusSummary = {
          status: missingDoc ? 'missing_document' : 'storage_download_failed',
          reason: err instanceof Error ? err.message : 'Resume fetch error',
          code: missingDoc ? 'MISSING_DOCUMENT' : 'STORAGE_DOWNLOAD_FAILED',
        };
        panel.notice(missingDoc
          ? 'No saved résumé is available for this candidate.'
          : 'Could not load or attach the saved résumé.');
      }
    }
    const values = profileToValues(profile);
    let sectionsExpanded = false;
    if (observed.repeatableSections?.length && !stopped()) {
      const empRecords = Array.isArray(profile.employment_history) ? profile.employment_history : [];
      const eduRecords = Array.isArray(profile.education_history) ? profile.education_history : [];
      const rowValuesBySection = new Map<string, Map<number, Record<string, string>>>();
      for (const f of scoped) {
        const val = (f.currentValue ?? f.value).trim();
        if (!val || f.sectionIndex === undefined) continue;
        const kindKey = /\b(?:education|school|degree|academic)\b/i.test(f.section ?? '') ? 'education' : 'work_experience';
        let byIdx = rowValuesBySection.get(kindKey);
        if (!byIdx) {
          byIdx = new Map();
          rowValuesBySection.set(kindKey, byIdx);
        }
        const rowMap = byIdx.get(f.sectionIndex) ?? {};
        rowMap[normalizeLabel(f.label)] = normalizeLabel(val);
        byIdx.set(f.sectionIndex, rowMap);
      }
      for (const sec of observed.repeatableSections) {
        if (stopped() || !sec.addAvailable) continue;
        const records = sec.kind === 'education' ? eduRecords : empRecords;
        if (!records.length) continue;
        const existingRows = Array.from(rowValuesBySection.get(sec.kind)?.values() ?? []);
        const missingCount = records.filter((rec) => {
          const primary = normalizeLabel(
            sec.kind === 'education'
              ? ((rec as { institution?: string }).institution ?? '')
              : ((rec as { employer?: string }).employer ?? ''),
          );
          const secondary = normalizeLabel(
            sec.kind === 'education'
              ? ((rec as { degree?: string }).degree ?? '')
              : ((rec as { title?: string }).title ?? ''),
          );
          if (!primary && !secondary) return false;
          // Deduplicate pre-populated / resume-parsed cards before adding new rows.
          return !existingRows.some((rowVals) => {
            const texts = Object.values(rowVals);
            return (!primary || texts.some((v) => v.includes(primary))) && (!secondary || texts.some((v) => v.includes(secondary)));
          });
        }).length;
        const rowsNeeded = Math.max(0, sec.kind === 'education'
          ? Math.min(eduRecords.length, existingRows.length + missingCount) - sec.existingCount
          : Math.min(empRecords.length, existingRows.length + missingCount) - sec.existingCount);
        for (let addIdx = 0; addIdx < rowsNeeded && !stopped(); addIdx++) {
          const addReply = await ask({
            kind: 'EXPAND_REPEATABLE_SECTION',
            target,
            frame: sec.frame,
            sectionKind: sec.kind,
          });
          if (addReply?.kind === 'EXPAND_REPEATABLE_SECTION_RESULT' && addReply.added) {
            sectionsExpanded = true;
          } else {
            break;
          }
        }
      }
    }
    const initialUnfilled = resumeAttempted || sectionsExpanded ? await remaining() : uniqueFields(scoped);
    const phaseALabelFields = initialUnfilled.filter(
      (field) => !field.combo && !isLocationLinkedWorkAuth(field.label),
    );
    const phaseAFills = planLabelFills(phaseALabelFields, values, profile.authorized_countries);
    for (const pf of phaseAFills) {
      if (pf.fieldId) {
        const pid = `${pf.frame ?? 0}:${pf.fieldId}`;
        plannedDecisionFieldIds.add(pid);
        setCheckpoint(pid, { candidateContext: 'matched_profile', aiPlanning: 'deterministic', grounding: 'confirmed_profile' });
      }
    }
    await walk(phaseAFills);
    for (const f of phaseALabelFields) {
      if (done.has(fieldKey(f))) recordCommittedParent(f);
    }
    if (stopped()) return;
    const phaseARemaining = await remaining();
    for (let i = 0; i < phaseARemaining.length; i++) {
      if (stopped()) return;
      const field = phaseARemaining[i];
      if (!field) continue;
      if (isLocationLinkedWorkAuth(field.label)) continue;
      const confirmedValue = confirmedFieldValue(field.label, values, profile.authorized_countries, field).trim();
      const searchHint =
        confirmedValue &&
        (/\bcity\b/i.test(field.helperText ?? '') ||
          /\bcity\b/i.test(field.label) ||
          matchFieldKey(field.label, field) === 'state')
          ? fallbackComboSearch(field, profile, values) ?? confirmedValue
          : confirmedValue;
      if (!field.combo || !confirmedValue) continue;
      const pid = plannerField(field).id;
      plannedDecisionFieldIds.add(pid);
      setCheckpoint(pid, { candidateContext: 'matched_profile', aiPlanning: 'deterministic_combo', grounding: 'confirmed_profile' }, field);
      const committed = await fillCombobox(field, async (options) => {
        if (isBlockedAutofillField({ ...field, options })) return;
        return offeredChoice(confirmedValue, options, field.label);
      }, searchHint);
      if (committed) recordCommittedParent(field);
    }

    if (stopped()) return;
    remainingPhases: {
    let fields = await remaining();
    if (stopped()) return;
    if (!fields.length) break remainingPhases;

    const hasDemographicCandidate = fields.some(
      (field) => inferQuestionDescriptor(plannerField(field)).category === 'demographics',
    );
    if (hasDemographicCandidate && !stopped()) {
      const demographicPrefs: DemographicPreferences = await getDemographicPreferences(token, signal).catch(
        () => ({ enabled: false, answers: {} }),
      );
      if (stopped()) return;
      if (demographicPrefs.enabled && Object.keys(demographicPrefs.answers).length > 0) {
        const demoFills: LabelFill[] = [];
        for (const field of fields) {
          if (stopped()) return;
          if (isBlockedAutofillField(field)) continue;
          const desc = inferQuestionDescriptor(plannerField(field));
          if (desc.category !== 'demographics' && desc.intent !== 'demographic') continue;
          const dKey = desc.demographicKey ?? demographicKey(field.label);
          const pickFromOptions = (options: string[]): string[] => {
            if (dKey) {
              const saved = demographicPrefs.answers[dKey];
              return saved?.length ? demographicChoices(dKey, saved, options) : [];
            }
            return mixedDemographicChoices(demographicPrefs.answers, options);
          };
          if (field.combo) {
            const pid = plannerField(field).id;
            plannedDecisionFieldIds.add(pid);
            setCheckpoint(pid, { candidateContext: 'matched_demographics', aiPlanning: 'deterministic', grounding: 'confirmed_demographics' }, field);
            await fillCombobox(field, async (options, multiple) => {
              if (isBlockedAutofillField({ ...field, options })) return;
              const picked = pickFromOptions(options);
              if (!picked.length) return undefined;
              return multiple ? picked : picked.length === 1 ? picked[0] : undefined;
            });
          } else if (field.options?.length) {
            const picked = pickFromOptions(field.options);
            const isMulti =
              field.widgetType === 'checkbox_group' || Boolean(field.multiple) || field.type === 'checkbox';
            if (picked.length && (isMulti || picked.length === 1)) {
              const pid = plannerField(field).id;
              plannedDecisionFieldIds.add(pid);
              setCheckpoint(pid, { candidateContext: 'matched_demographics', aiPlanning: 'deterministic', grounding: 'confirmed_demographics' }, field);
              demoFills.push({
                ...(field.fieldId ? { fieldId: field.fieldId } : {}),
                label: field.label,
                frame: field.frame,
                form: field.form,
                value: picked.join(', '),
                ...(isMulti ? { choices: picked } : {}),
              });
            }
          }
        }
        if (demoFills.length && !stopped()) {
          await walk(demoFills);
          fields = await remaining();
          if (stopped()) return;
          if (!fields.length) break remainingPhases;
        }
      }
    }

    if (!candidateId) {
      panel.notice('Save a confirmed candidate profile in the portal to use AI autofill.');
      break remainingPhases;
    }

    const bank = await getReusableAnswers(token, signal).catch(() => []);
    if (stopped()) return;
    const bankFills: LabelFill[] = [];
    for (let i = 0; i < fields.length; i++) {
      if (stopped()) return;
      const field = fields[i];
      if (!field) continue;
      if (isBlockedAutofillField(field)) continue;
      if (isLocationLinkedWorkAuth(field.label) && !hasExplicitCountryInLabel(field.label) && hasEarlierUnfilledLocation(fields, i, done)) continue;
      const entry = findReusableAnswer(field.label, bank);
      if (!entry) continue;
      const facts = buildVerifiedFacts({ ...profile, expected_salary: profile.desired_salary },
        [{ question: field.label, answer: entry.answer }], meta?.screening);
      const descriptor = inferQuestionDescriptor(plannerField(field));
      const grounded = (value: string) => validateGroundedAnswer(value, facts, descriptor).action === 'fill';
      const choice = (options: string[]) => {
        const value = offeredChoice(entry.answer, options, field.label);
        return value && grounded(value) ? value : undefined;
      };
      if (field.combo) {
        const pid = plannerField(field).id;
        plannedDecisionFieldIds.add(pid);
        setCheckpoint(pid, { candidateContext: 'answer_bank', aiPlanning: 'deterministic', grounding: 'validated_bank' }, field);
        await fillCombobox(field, async (options) =>
          isBlockedAutofillField({ ...field, options }) ? undefined : choice(options),
          grounded(entry.answer) ? entry.answer : undefined);
      } else {
        const value = field.options?.length ? choice(field.options) :
          /^(?:text|textarea|email|tel|url|number|date)$/.test(descriptor.type ?? '') && grounded(entry.answer)
            ? entry.answer : undefined;
        if (value) {
          const pid = plannerField(field).id;
          plannedDecisionFieldIds.add(pid);
          setCheckpoint(pid, { candidateContext: 'answer_bank', aiPlanning: 'deterministic', grounding: 'validated_bank' }, field);
          bankFills.push({
            fieldId: field.fieldId,
            ...(field.fieldFingerprint ? { fieldFingerprint: field.fieldFingerprint } : {}),
            label: field.label,
            frame: field.frame,
            form: field.form,
            value,
          });
        }
      }
    }
    if (bankFills.length && !stopped()) await walk(bankFills);
    if (bank.length && !stopped()) fields = await remaining();
    if (stopped()) return;
    if (!fields.length) break remainingPhases;

    const [{ jobDescription, ...context }, settings] = await Promise.all([
      contextRequest,
      getAutofillSettings(token, signal),
    ]);
    if (stopped()) return;
    if (settings.mode === 'extension_byok' || settings.mode === 'local') {
      panel.notice(
        'Select Server or Portal API key in AI provider mode to use NextKinHR AI autofill.'
      );
      break remainingPhases;
    }

    const phaseBAttempts = new Map<string, number>();
    const MAX_PHASE_B_ATTEMPTS = 2;
    const terminalNonRetryStates = new Set<FieldLifecycleState>([
      'verified_filled',
      'preserved_existing',
      'missing_information',
      'requires_review',
      'unsupported',
      'blocked',
    ]);
    const committedByFieldId = new Map<string, string>();
    const failedLocationFields: FramedField[] = [];
    // Send complete scoped inventories (up to 150 fields per page); paginate seamlessly for larger 200-500+ field forms.
    const batchSize = Math.max(1, Math.min(200, panel.planPageSize ?? 150));
    const maxSafetyPasses = 25;
    let reportedPlanError = false;
    let abortAiPlanning = false;
    usedAi = true;

    const markFailedField = (field: FramedField) => {
      const id = plannerField(field).id;
      failedFieldIds.add(id);
      if (isUpstreamLocationField(field) && !failedLocationFields.some((f) => plannerField(f).id === id)) {
        failedLocationFields.push(field);
      }
    };

    const findFailedEarlierLocation = (field: FramedField): FramedField | undefined => {
      let latest: FramedField | undefined;
      for (const loc of failedLocationFields) {
        if (loc.frame === field.frame && loc.form === field.form && loc.index < field.index) {
          if (!latest || loc.index > latest.index) latest = loc;
        }
      }
      return latest;
    };

    const reportBatchError = (error: unknown): boolean => {
      if (error instanceof PlanRefused) {
        panel.refused(error);
        return true;
      }
      if (!reportedPlanError) {
        const status = error instanceof ExtensionApiError ? error.status : undefined;
        const reason =
          error instanceof ExtensionApiError
            ? error.message.replace(/\s*\(HTTP \d+\)$/, '').trim()
            : '';
        const unavailableReasons: Record<string, string> = {
          AI_NOT_CONFIGURED: 'Server AI has no provider key configured (HTTP 503).',
          CONFIG_UNAVAILABLE: 'NextKinHR could not load AI provider settings (HTTP 503). Retry shortly.',
          UPSTREAM_UNAVAILABLE: 'The AI provider is unavailable (HTTP 503). Run Test Connection in AI Provider Settings or retry shortly.',
        };
        const code = error instanceof ExtensionApiError ? error.code : undefined;
        const message =
          status === 503
            ? code && Object.hasOwn(unavailableReasons, code)
              ? unavailableReasons[code]
              : 'NextKinHR could not complete AI planning (HTTP 503). Retry shortly.'
            : status === 504
              ? 'AI planning timed out (HTTP 504).'
              : status === 429
                ? 'AI provider rate-limited a batch (HTTP 429). Wait a moment or switch AI models in AI Provider Settings;'
                : reason && (!status || !reason.includes(`HTTP ${status}`))
                  ? `${reason}${status ? ` (HTTP ${status})` : ''}.`
                  : `AI planning could not complete a batch${status ? ` (HTTP ${status})` : ''}.`;
        panel.notice(
          status === 429
            ? `${message} autofill will still check the remaining fields.`
            : `${message} Autofill will check the remaining fields.`,
        );
        reportedPlanError = true;
      }
      // Only abort the entire AI pass on hard auth failures (401/403) or billing/plan refusals.
      // Transient 429 rate limits isolate the batch/combo so subsequent fields and prose answers still run.
      return error instanceof ExtensionApiError && [401, 403].includes(error.status);
    };

    const replanSingleField = async (
      pField: Field & { id: string },
      extraResolved?: Record<string, string>,
    ): Promise<NonNullable<PlanApiResponse['executableFills']>[number] | undefined> => {
      try {
        const replan = await retryOnceOnRateLimit(
          () =>
            requestAutofillPlan(
              {
                candidateId,
                fields: [pField],
                context: {
                  ...context,
                  previouslyResolved: { ...previouslyResolved, ...extraResolved },
                },
              },
              token,
              signal,
            ),
          signal,
        );
        if (!replan.ok) return undefined;
        return (replan.executableFills ?? []).find(
          (f) => f.fieldId === pField.id && f.grounded === true && typeof f.value === 'string' && f.value.trim(),
        );
      } catch (err) {
        if (stopped()) return undefined;
        if (reportBatchError(err)) {
          abortAiPlanning = true;
        }
        return undefined;
      }
    };

    const runPhaseBCombo = async (field: FramedField, search?: string): Promise<string | undefined> => {
      const id = plannerField(field).id;
      try {
        const committed = await fillCombobox(
          field,
          async (options, multiple) => {
            if (isBlockedAutofillField({ ...field, options })) return;
            const question = { ...plannerField(field), options };
            if (multiple && inferQuestionDescriptor(question).category === 'demographics') {
              // Opening the menu supplies the option list the grounded multi-select planner needs.
              httpRequests.plan += 1;
              httpRequests.total += 1;
              const result = await retryOnceOnRateLimit(() => requestAutofillPlan({
                candidateId, fields: [{ ...question, type: 'select', widgetType: 'select', multiple: true, combo: false, optionsState: 'loaded' }],
                context,
              }, token, signal), signal);
              totalLlmRequests += result.llmRequests ?? (result.telemetry?.usage || result.telemetry?.durationMs !== undefined ? 1 : 0);
              totalInputTokens += result.telemetry?.usage?.inputTokens ?? result.telemetry?.usage?.promptTokens ?? 0;
              totalOutputTokens += result.telemetry?.usage?.outputTokens ?? result.telemetry?.usage?.completionTokens ?? 0;
              totalTokens += result.telemetry?.usage?.totalTokens ?? 0;
              const fill = result.ok && result.executableFills?.find((item) =>
                item.fieldId === id && item.grounded && !item.requiresReview);
              return fill ? splitCheckboxChoices(fill.value, options) : undefined;
            }
            const cappedOptions =
              options.length > 500
                ? (() => {
                    const tokens = (search ?? '')
                      .toLowerCase()
                      .split(/[\s,/-]+/)
                      .map((t) => t.trim())
                      .filter((t) => t.length >= 2);
                    if (!tokens.length) return options.slice(0, 500);
                    const matched = options.filter((opt) =>
                      tokens.some((tok) => opt.toLowerCase().includes(tok)),
                    );
                    const rest = options.filter(
                      (opt) => !tokens.some((tok) => opt.toLowerCase().includes(tok)),
                    );
                    return [...matched, ...rest].slice(0, 500);
                  })()
                : options;
            httpRequests.choose += 1;
            httpRequests.total += 1;
            const result = await retryOnceOnRateLimit(
              () =>
                requestAutofillChoice(
                  {
                    candidateId,
                    question: plannerField(field),
                    options: cappedOptions,
                    context: {
                      ...context,
                      ...(field.helperText ? { helperText: field.helperText } : {}),
                      previouslyResolved: { ...previouslyResolved },
                    },
                  },
                  token,
                  signal,
                ),
              signal,
            );
            totalLlmRequests += result.telemetry?.usage || result.telemetry?.durationMs !== undefined ? 1 : 0;
            totalInputTokens += result.telemetry?.usage?.inputTokens ?? result.telemetry?.usage?.promptTokens ?? 0;
            totalOutputTokens += result.telemetry?.usage?.outputTokens ?? result.telemetry?.usage?.completionTokens ?? 0;
            totalTokens += result.telemetry?.usage?.totalTokens ?? 0;
            return result.ok ? result.choice ?? undefined : undefined;
          },
          search,
        );
        if (committed) {
          committedByFieldId.set(id, committed);
          committedValues.set(id, committed);
          setCheckpoint(id, { execution: 'combo_committed', verification: 'verified_filled' }, field);
          setLifecycle(field, 'verified_filled', { value: committed });
          recordResolvedValue(field, committed);
          recordCommittedParent(field);
        } else {
          markFailedField(field);
          setCheckpoint(id, { execution: 'combo_failed', verification: 'failed' }, field);
          setLifecycle(field, 'failed_after_recovery', { reason: 'Custom dropdown selection did not commit', reasonCode: 'COMBO_FAILED' });
        }
        return committed;
      } catch (err) {
        if (stopped()) return undefined;
        markFailedField(field);
        setCheckpoint(id, { execution: 'combo_error', verification: 'error' }, field);
        setLifecycle(field, 'failed_after_recovery', { reason: err instanceof Error ? err.message : 'Combobox choice failed', reasonCode: 'COMBO_ERROR' });
        if (reportBatchError(err)) {
          abortAiPlanning = true;
        }
        return undefined;
      }
    };

    for (let pass = 0; pass < maxSafetyPasses; pass++) {
      if (stopped() || abortAiPlanning) break;
      const passFields = pass === 0 ? fields : await remaining();
      if (stopped()) return;
      const candidates = passFields.filter((field) => {
        const key = fieldKey(field);
        const attempts = phaseBAttempts.get(key) ?? 0;
        const state = lifecycle.get(plannerField(field).id)?.state;
        const eligibleByAttempt = attempts === 0 || (attempts < MAX_PHASE_B_ATTEMPTS && recoverableRetryKeys.has(key));
        return (
          eligibleByAttempt &&
          (!state || !terminalNonRetryStates.has(state)) &&
          !field.unavailable &&
          field.label.length <= 500 &&
          (field.helperText?.length ?? 0) <= 1000 &&
          (field.options?.length ?? 0) <= 500 &&
          !isBlockedAutofillField(field) &&
          !(field.tag === 'textarea' && isAutofillProse(field.label))
        );
      });
      if (!candidates.length) break;

      let wroteInPass = false;
      recoveredInCurrentWalk = false;

      const executePlanChunk = async (
        batch: FramedField[],
        includeInventoryDispositions: boolean,
        allowSplitRecovery: boolean,
      ): Promise<boolean> => {
        if (stopped() || abortAiPlanning || !batch.length) return false;
        let plannedBatch: Field[] = batch.map(plannerField);
        // Include local decisions once. Protected controls contribute identity only.
        if (includeInventoryDispositions && inventory.size <= batchSize && batch.every((f) => f.fieldId && f.snapshotId)) {
          const eligible = new Map(plannedBatch.map((f) => [f.id, f]));
          plannedBatch = Array.from(inventory, ([id, f]): Field => {
            const pending = eligible.get(id);
            if (pending) return pending;
            const localDisposition = isBlockedAutofillField(f) ? 'blocked' :
              done.has(fieldKey(f)) || f.userEdited || (f.currentValue ?? f.value).trim() ? 'preserved' :
              f.tag === 'textarea' && isAutofillProse(f.label) ? 'deferred' : 'needs_review';
            return { id, snapshotId: f.snapshotId, label: '', localDisposition };
          });
        }
        const byId = new Map(batch.map((field) => [plannerField(field).id, field]));
        const byLabel = new Map<string, FramedField | undefined>();
        for (const field of batch) {
          const label = normalizeLabel(field.label);
          byLabel.set(label, byLabel.has(label) ? undefined : field);
        }

        let plan: PlanApiResponse;
        try {
          httpRequests.plan += 1;
          httpRequests.total += 1;
          plan = await retryOnceOnRateLimit(
            () =>
              requestAutofillPlan(
                {
                  candidateId,
                  ...(typeof profileRevision === 'number' ? { candidateVersion: profileRevision } : {}),
                  fields: plannedBatch,
                  context: { ...context, previouslyResolved: { ...previouslyResolved } },
                },
                token,
                signal,
              ),
            signal,
          );
          if (typeof plan.profileRevision === 'number') {
            profileRevision = plan.profileRevision;
          }
          if (!plan.ok) throw new Error(plan.error || 'The server could not plan autofill.');
          totalLlmRequests += plan.llmRequests ?? (plan.plan?.batchCount ?? (plan.telemetry?.usage || plan.telemetry?.durationMs !== undefined ? 1 : 0));
          totalInputTokens += plan.telemetry?.usage?.inputTokens ?? plan.telemetry?.usage?.promptTokens ?? 0;
          totalOutputTokens += plan.telemetry?.usage?.outputTokens ?? plan.telemetry?.usage?.completionTokens ?? 0;
          totalTokens += plan.telemetry?.usage?.totalTokens ?? 0;
          for (const d of plan.decisions ?? []) {
            if (!d.fieldId) continue;
            plannedDecisionFieldIds.add(d.fieldId);
            const f = byId.get(d.fieldId);
            if (!f) continue;
            setCheckpoint(
              d.fieldId,
              {
                aiPlanning: d.status,
                candidateContext: d.status === 'missing_information' ? 'missing_fact' : 'evaluated',
                grounding: d.status === 'planned' ? 'validated' : d.reasonCode ?? d.status,
              },
              f,
            );
            if (d.status === 'planned') setLifecycle(f, 'planned');
            else if (d.status === 'deferred') setLifecycle(f, 'deferred');
            else if (d.status === 'preserved') setLifecycle(f, 'preserved_existing');
            else if (d.status === 'missing_information') setLifecycle(f, 'missing_information', { reason: d.reason, reasonCode: d.reasonCode });
            else if (d.status === 'unsupported') setLifecycle(f, 'unsupported', { reason: d.reason, reasonCode: d.reasonCode });
            else if (d.status === 'requires_review' || d.status === 'needs_review') setLifecycle(f, 'requires_review', { reason: d.reason, reasonCode: d.reasonCode });
          }
          for (const f of plan.fills ?? []) {
            if (f.fieldId && byId.has(f.fieldId)) plannedDecisionFieldIds.add(f.fieldId);
          }
          for (const dp of plan.deferredPlans ?? []) {
            if (dp.fieldId && byId.has(dp.fieldId)) plannedDecisionFieldIds.add(dp.fieldId);
          }
          for (const id of plan.deferredFieldIds ?? []) {
            if (byId.has(id)) plannedDecisionFieldIds.add(id);
          }
        } catch (error) {
          if (stopped()) return false;
          planningFailed = true;
          const isAuthOrPlanError =
            error instanceof PlanRefused ||
            (error instanceof ExtensionApiError && [401, 403].includes(error.status));
          const errStatus = error instanceof ExtensionApiError ? error.status : undefined;
          const isTimeout = errStatus === 504;
          const isProviderDown = errStatus === 503 || error instanceof TypeError;
          if (allowSplitRecovery && batch.length > 6 && !isAuthOrPlanError) {
            const subSize = batch.length > 24 ? 12 : Math.max(4, Math.min(8, Math.ceil(batch.length / 3)));
            let consecutiveProviderDown = 0;
            for (let subStart = 0; subStart < batch.length; subStart += subSize) {
              if (stopped() || abortAiPlanning) break;
              const subBatch = batch.slice(subStart, subStart + subSize);
              if (consecutiveProviderDown >= 3) {
                for (const field of subBatch) {
                  if (stopped() || abortAiPlanning) break;
                  if (field.combo) {
                    if (
                      isLocationLinkedWorkAuth(field.label) &&
                      !hasExplicitCountryInLabel(field.label) &&
                      findFailedEarlierLocation(field) &&
                      !unambiguousContextCountry(context)
                    ) {
                      markFailedField(field);
                      continue;
                    }
                    const committed = await runPhaseBCombo(field, fallbackComboSearch(field, profile, values, bank));
                    if (committed) wroteInPass = true;
                  } else if (isUpstreamLocationField(field)) {
                    markFailedField(field);
                  }
                }
                continue;
              }
              const subSucceeded = await executePlanChunk(subBatch, false, isTimeout && subBatch.length > 4);
              if (subSucceeded) {
                consecutiveProviderDown = 0;
              } else if (isProviderDown) {
                consecutiveProviderDown += 1;
              }
            }
            return false;
          }
          if (reportBatchError(error)) {
            abortAiPlanning = true;
            return false;
          }
          const isProviderBusyOrDown = error instanceof ExtensionApiError && (error.status === 429 || error.status === 503);
          if (isProviderBusyOrDown) {
            for (const f of batch) phaseBAttempts.set(fieldKey(f), MAX_PHASE_B_ATTEMPTS);
          }
          // Batch fault isolation: continue handling comboboxes from this failed batch before moving to the next batch.
          for (const field of batch) {
            if (stopped() || abortAiPlanning) break;
            if (isTimeout) {
              const pid = plannerField(field).id;
              setCheckpoint(pid, { aiPlanning: 'provider_timeout', execution: 'skipped_timeout', verification: 'failed' }, field);
              setLifecycle(field, 'provider_timeout', { reason: 'AI planning request timed out (HTTP 504)', reasonCode: 'PROVIDER_TIMEOUT' });
            }
            if (field.combo) {
              if (
                isLocationLinkedWorkAuth(field.label) &&
                !hasExplicitCountryInLabel(field.label) &&
                findFailedEarlierLocation(field) &&
                !unambiguousContextCountry(context)
              ) {
                markFailedField(field);
                continue;
              }
              const committed = await runPhaseBCombo(field, fallbackComboSearch(field, profile, values, bank));
              if (committed) wroteInPass = true;
            } else if (isUpstreamLocationField(field)) {
              markFailedField(field);
            }
          }
          return false;
        }
        if (stopped()) return false;

        const fillById = new Map<string, NonNullable<PlanApiResponse['executableFills']>[number]>();
        for (const fill of plan.executableFills ?? []) {
          const targetField = fill.fieldId
            ? byId.get(fill.fieldId)
            : byLabel.get(normalizeLabel(fill.label));
          if (!targetField) continue;
          const requiresReview = (fill as typeof fill & { requiresReview?: boolean }).requiresReview === true;
          const targetId = plannerField(targetField).id;
          plannedDecisionFieldIds.add(targetId);
          if (requiresReview) {
            setCheckpoint(targetId, { aiPlanning: 'requires_review', grounding: 'requires_review' }, targetField);
            recordRequiresReview({
              fieldId: targetId,
              label: targetField.label,
              value: fill.value,
              reason: 'Requires manual review before filling',
            });
            recordUnresolved({
              fieldId: targetId,
              label: targetField.label,
              reason: 'Requires manual review before filling',
              reasonCode: 'REQUIRES_REVIEW',
              stage: 'planner',
              retryable: false,
            });
            continue;
          }
          if (fill.grounded === true && typeof fill.value === 'string' && fill.value.trim()) {
            setCheckpoint(targetId, { aiPlanning: 'planned', candidateContext: 'matched_ai', grounding: 'validated' }, targetField);
            fillById.set(targetId, fill);
          }
        }
        for (const fill of plan.fills ?? []) {
          const targetField = fill.fieldId
            ? byId.get(fill.fieldId)
            : byLabel.get(normalizeLabel(fill.label));
          if (targetField) {
            plannedDecisionFieldIds.add(plannerField(targetField).id);
          }
          const requiresReview = (fill as typeof fill & { requiresReview?: boolean }).requiresReview === true;
          if (!requiresReview) continue;
          recordRequiresReview({
            fieldId: fill.fieldId ?? (targetField ? plannerField(targetField).id : undefined),
            label: targetField?.label ?? fill.label,
            value: fill.value,
            reason: 'Requires manual review before filling',
          });
        }
        const planUnresolved = (plan as PlanApiResponse & {
          unresolved?: AutofillDiagnostics['unresolved'];
        }).unresolved;
        for (const item of planUnresolved ?? []) {
          const targetField = item.fieldId
            ? byId.get(item.fieldId)
            : byLabel.get(normalizeLabel(item.label));
          if (targetField) {
            plannedDecisionFieldIds.add(plannerField(targetField).id);
          }
          recordUnresolved(item);
        }

        const deferredPlanById = new Map<string, NonNullable<PlanApiResponse['deferredPlans']>[number]>();
        for (const dp of plan.deferredPlans ?? []) {
          const targetField = dp.fieldId
            ? byId.get(dp.fieldId)
            : byLabel.get(normalizeLabel(dp.label));
          if (targetField) {
            const dpId = plannerField(targetField).id;
            plannedDecisionFieldIds.add(dpId);
            deferredPlanById.set(dpId, dp);
          }
        }
        for (const defId of plan.deferredFieldIds ?? []) {
          const targetField = byId.get(defId);
          if (targetField) {
            plannedDecisionFieldIds.add(defId);
            if (!deferredPlanById.has(defId)) {
              deferredPlanById.set(defId, { fieldId: defId, label: targetField.label });
            }
          }
        }
        const hasExplicitDeferred = Array.isArray(plan.deferredPlans) || Array.isArray(plan.deferredFieldIds);

        const batchTentativeValueById = new Map<string, string>();
        for (const [id, dp] of deferredPlanById.entries()) {
          if (dp.searchQuery) batchTentativeValueById.set(id, dp.searchQuery);
        }
        for (const [id, f] of fillById.entries()) {
          if (!batchTentativeValueById.has(id)) batchTentativeValueById.set(id, f.value);
        }

        for (const field of batch) {
          if (stopped() || abortAiPlanning) break;
          const pField = plannerField(field);
          const id = pField.id;

          if (field.combo) {
            let dp = deferredPlanById.get(id);
            if (!dp) {
              const planned = fillById.get(id);
              if (hasExplicitDeferred && !planned) {
                markFailedField(field);
                continue;
              }
              dp = {
                fieldId: id,
                label: field.label,
                ...(planned?.value?.trim() ? { searchQuery: planned.value.trim() } : {}),
                dependsOnFieldId: planned?.dependsOnFieldId,
              };
            }
            const failedEarlierLoc = !dp.dependsOnFieldId && isLocationLinkedWorkAuth(field.label) && !hasExplicitCountryInLabel(field.label)
              ? findFailedEarlierLocation(field)
              : undefined;
            const depId = dp.dependsOnFieldId ?? (failedEarlierLoc ? plannerField(failedEarlierLoc).id : undefined);
            if (depId && failedFieldIds.has(depId) && !unambiguousContextCountry(context)) {
              markFailedField(field);
              continue;
            }
            const searchQuery = dp.searchQuery ?? fallbackComboSearch(field, profile, values, bank);
            const committed = await runPhaseBCombo(field, searchQuery);
            if (committed) wroteInPass = true;
            continue;
          }

          let fill = fillById.get(id);
          if (!fill) {
            if (isUpstreamLocationField(field)) markFailedField(field);
            continue;
          }

          const failedEarlierLoc = !fill.dependsOnFieldId && isLocationLinkedWorkAuth(field.label) && !hasExplicitCountryInLabel(field.label)
            ? findFailedEarlierLocation(field)
            : undefined;
          const depId = fill.dependsOnFieldId ?? (failedEarlierLoc ? plannerField(failedEarlierLoc).id : undefined);
          if (depId) {
            if (failedFieldIds.has(depId)) {
              const ctxCountry = unambiguousContextCountry(context);
              if (!ctxCountry) {
                markFailedField(field);
                continue;
              }
              const tentativeVal = batchTentativeValueById.get(depId);
              const tentativeCountry = tentativeVal ? extractCountryCodeFromLocation(tentativeVal) : undefined;
              if (ctxCountry !== tentativeCountry) {
                const depLabel = byId.get(depId)?.label ?? failedEarlierLoc?.label ?? 'work location';
                const updated = await replanSingleField(pField, { [depLabel]: countryLabel(ctxCountry) });
                if (abortAiPlanning) break;
                if (!updated) {
                  markFailedField(field);
                  continue;
                }
                fill = updated;
              }
            } else if (byId.has(depId)) {
              const committedVal = committedByFieldId.get(depId);
              if (committedVal !== undefined) {
                const tentativeVal = batchTentativeValueById.get(depId);
                const committedCountry = extractCountryCodeFromLocation(committedVal);
                const tentativeCountry = tentativeVal ? extractCountryCodeFromLocation(tentativeVal) : undefined;
                if (committedCountry !== tentativeCountry || (!committedCountry && committedVal !== tentativeVal)) {
                  const updated = await replanSingleField(pField);
                  if (abortAiPlanning) break;
                  if (!updated) {
                    markFailedField(field);
                    continue;
                  }
                  fill = updated;
                }
              }
            }
          }

          let choices: string[] | undefined;
          if (field.widgetType === 'checkbox_group' || field.multiple || (field.type === 'checkbox' && (field.options?.length ?? 0) > 1)) {
            choices = splitCheckboxChoices(fill.value, field.options);
            if (!choices?.length && field.options?.length) continue;
          }
          const labelFill: LabelFill = {
            ...(field.fieldId ? { fieldId: field.fieldId } : {}),
            ...(field.fieldFingerprint ? { fieldFingerprint: field.fieldFingerprint } : {}),
            label: field.label,
            value: choices ? choices.join(', ') : fill.value,
            frame: field.frame,
            form: field.form,
            ...(choices ? { choices } : {}),
          };
          await walk([labelFill]);
          if (done.has(fieldKey(field))) {
            wroteInPass = true;
            committedByFieldId.set(id, labelFill.value);
            recordResolvedValue(field, labelFill.value);
            recordCommittedParent(field);
          } else {
            markFailedField(field);
            recoverableRetryKeys.add(fieldKey(field));
          }
        }
        return true;
      };

      for (let start = 0; start < candidates.length; start += batchSize) {
        if (stopped() || abortAiPlanning) break;
        const batch = candidates.slice(start, start + batchSize);
        for (const field of batch) recoverableRetryKeys.delete(fieldKey(field));
        await executePlanChunk(batch, pass === 0 && start === 0, true);
        for (const field of batch) {
          const k = fieldKey(field);
          phaseBAttempts.set(k, (phaseBAttempts.get(k) ?? 0) + 1);
        }
      }

      if (!wroteInPass && !recoveredInCurrentWalk) break;
    }

    if (stopped()) return;
    if (abortAiPlanning) break remainingPhases;
    let reportedProseError = false;
    for (const field of await remaining()) {
      if (stopped()) return;
      if (field.tag !== 'textarea' || field.combo || !isAutofillProse(field.label)) continue;
      hooks.filling(field.label);
      const pid = plannerField(field).id;
      plannedDecisionFieldIds.add(pid);
      setCheckpoint(pid, { candidateContext: 'experience_bank', aiPlanning: 'prose_generation' }, field);
      try {
        httpRequests.generateAnswer += 1;
        httpRequests.total += 1;
        const result = await retryOnceOnRateLimit(
          () =>
            generateAutofillAnswer(
              {
                candidateId,
                questionId: pid,
                fieldLabel: field.label,
                fieldType: 'textarea',
                jobTitle: context.jobTitle,
                companyName: context.company,
                jobDescription,
              },
              token,
              signal
            ),
          signal,
        );
        if (result.ok && result.answer?.trim() && !stopped()) {
          totalLlmRequests += 1;
          setCheckpoint(pid, { grounding: 'prose_grounded' }, field);
          await walk([
            { fieldId: field.fieldId, label: field.label, value: result.answer, frame: field.frame, form: field.form },
          ]);
        }
      } catch (err) {
        if (!stopped()) {
          const reason =
            err instanceof ExtensionApiError
              ? `${err.message.replace(/\s*\(HTTP \d+\)$/, '').trim()} (HTTP ${err.status})`
              : err instanceof Error && err.message.trim()
                ? err.message.trim()
                : 'Prose answer generation failed';
          issues.push(field.label);
          setCheckpoint(pid, { execution: 'prose_error', verification: 'failed' }, field);
          setLifecycle(field, 'failed_after_recovery', { reason, reasonCode: 'PROSE_ERROR' });
          if (!reportedProseError) {
            panel.notice(`AI draft failed for an open-ended question: ${reason}`);
            reportedProseError = true;
          }
        }
      }
    }
    }

    // Stage 3: Final complete DOM scan & verification to catch and recover cascading framework resets.
    if (!stopped()) {
      const finalRead = await ask({ kind: 'GET_FRAMED_FORM', target });
      if (finalRead?.kind === 'FRAMED_FORM' && !stopped()) {
        registerDiscoveredFields(finalRead.fields);
        let verifiedFieldsSnapshot = finalRead.fields;
        const resets = detectFrameworkResets(lifecycle, finalRead.fields);
        if (resets.length > 0) {
          const resetFills: LabelFill[] = [];
          const comboResets: Array<{ value: string; liveField: FramedField }> = [];
          for (const { record, liveField } of resets) {
            if (!record.value) continue;
            done.delete(fieldKey(liveField));
            recoveryAttemptedCount += 1;
            setLifecycle(liveField, 'recovering', { attempts: record.attempts + 1, value: record.value });
            if (liveField.combo) {
              comboResets.push({ value: record.value, liveField });
            } else {
              resetFills.push({
                ...(liveField.fieldId ? { fieldId: liveField.fieldId } : {}),
                label: liveField.label,
                value: record.value,
                frame: liveField.frame,
                form: liveField.form,
              });
            }
          }
          if (resetFills.length && !stopped()) {
            const prevRecovered = recoveredInCurrentWalk;
            recoveredInCurrentWalk = false;
            await walk(resetFills);
            for (const rf of resetFills) {
              if (done.has(fieldKey(rf))) recoverySucceededCount += 1;
            }
            recoveredInCurrentWalk = prevRecovered;
          }
          for (const { value, liveField } of comboResets) {
            if (stopped()) break;
            const committed = await fillCombobox(
              liveField,
              async (options) =>
                isBlockedAutofillField({ ...liveField, options })
                  ? undefined
                  : offeredChoice(value, options, liveField.label),
              value,
              false,
              false,
            );
            if (committed) {
              recoverySucceededCount += 1;
              setLifecycle(liveField, 'verified_filled', { value: committed });
            } else {
              setLifecycle(liveField, 'failed_after_recovery', {
                reason: 'Combobox value reset by portal and recovery failed',
                reasonCode: 'FRAMEWORK_RESET',
              });
            }
          }
          if (!stopped()) {
            const postRecoveryRead = await ask({ kind: 'GET_FRAMED_FORM', target });
            if (postRecoveryRead?.kind === 'FRAMED_FORM' && !stopped()) {
              registerDiscoveredFields(postRecoveryRead.fields);
              verifiedFieldsSnapshot = postRecoveryRead.fields;
            }
          }
        }
        // Reconcile verified_filled records and done set strictly against observed final DOM values.
        const remainingResets = detectFrameworkResets(lifecycle, verifiedFieldsSnapshot);
        for (const { record, liveField } of remainingResets) {
          done.delete(fieldKey(liveField));
          setLifecycle(liveField, 'failed_after_recovery', {
            reason: liveField.invalid || 'Field value was cleared or rejected by portal after write',
            reasonCode: 'FINAL_DOM_MISMATCH',
          });
          setCheckpoint(record.fieldId, { verification: 'failed_dom_reconcile' }, liveField);
        }
      }
    }
  } catch (err) {
    if (stopped()) return;
    planningFailed = true;
    if (err instanceof PlanRefused) panel.refused(err);
    else panel.notice(`Autofill could not finish: ${err instanceof Error ? err.message : 'error'}`);
  } finally {
    hooks.filling(null);
    if (started && (!signal.aborted || panel.walk.stopped())) {
      if (!signal.aborted) await panel.refreshPlan();
      if (!stopped()) {
        const diagnosed = new Set([...requiresReviewItems, ...unresolvedDiagnostics].map((entry) => entry.fieldId));
        for (const [id, field] of inventory) {
          if (done.has(fieldKey(field)) || diagnosed.has(id) || field.userEdited || (field.currentValue ?? field.value).trim()) continue;
          const diagReason =
            field.unavailable === 'disabled'
              ? 'The portal disabled this field.'
              : field.unavailable === 'read_only'
                ? 'The portal marked this field read-only.'
                : isBlockedAutofillField(field)
                  ? 'Answer this question manually.'
                  : !field.label.trim()
                    ? 'The portal did not identify this question.'
                    : 'Review this question and enter a confirmed answer.';
          const nextState: FieldLifecycleState = field.unavailable
            ? 'unsupported'
            : failedFieldIds.has(id)
              ? 'failed_after_recovery'
              : isBlockedAutofillField(field)
                ? 'requires_review'
                : 'missing_information';
          const existingState = lifecycle.get(id)?.state;
          if (existingState === 'discovered' || existingState === 'planned' || existingState === 'executing' || existingState === 'deferred') {
            // Never asked is not the same as not on file: the panel must not say the profile lacks it.
            const neverPlanned = planningFailed && nextState === 'missing_information';
            setLifecycle(field, nextState, { reason: diagReason, ...(neverPlanned ? { reasonCode: 'PLANNER_UNAVAILABLE' } : {}) });
          }
          recordUnresolved({
            fieldId: id, label: field.label,
            reason: diagReason,
            stage: 'planner', reasonCode: 'MANUAL_ENTRY', retryable: false,
          });
        }
      } else {
        for (const rec of lifecycle.values()) {
          if (rec.state === 'discovered' || rec.state === 'planned' || rec.state === 'executing' || rec.state === 'deferred' || rec.state === 'recovering') {
            lifecycle.set(rec.fieldId, { ...rec, state: 'cancelled' });
          }
        }
      }
      const count = done.size;
      track('autofill', { mode: usedAi ? 'agent' : 'basic', filled: count });
      if (stopped()) panel.notice(`Autofill stopped after ${count} completed fields.`);
      else if (count)
        panel.notice(
          hasNextStep
            ? `✓ Autofilled ${count} field${count === 1 ? '' : 's'} — review, then continue to the next step.`
            : `✓ Autofilled ${count} field${count === 1 ? '' : 's'} — review before submitting.`
        );
      else if (!resumeAttached) {
        const allHandled =
          lifecycle.size > 0 &&
          Array.from(lifecycle.values()).every(
            (r) => r.state === 'preserved_existing' || r.state === 'verified_filled' || r.state === 'unsupported',
          );
        if (!allHandled) panel.notice('No fields were filled. Review the remaining questions.');
      }
      if (issues.length) panel.notice(`Could not complete: ${nameSome(issues)}.`);
      if (requiresReviewItems.length) {
        panel.notice(`Review required before filling: ${nameSome(requiresReviewItems.map((r) => r.label))}.`);
      }
      if (unresolvedDiagnostics.some((item) =>
        item.reasonCode === 'DEMOGRAPHIC_ETHNICITY_UNCONFIRMED' && (!item.fieldId || !done.has(item.fieldId)),
      )) {
        panel.notice('The Race option also specifies Hispanic or Latino origin. Confirm that preference in your profile or answer the field on the form.');
      }
      panel.diagnostics?.({
        requiresReview: requiresReviewItems,
        unresolved: unresolvedDiagnostics,
      });
      const computedMetrics = computeRunMetrics({
        ledger: lifecycle,
        accessibleControlsCount: accessibleControlsEstimate,
        planningDecisionsCount: plannedDecisionFieldIds.size,
        recoveryAttemptedCount,
        recoverySucceededCount,
        httpRequests,
        llmRequests: totalLlmRequests,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        totalTokens,
        executionLatencyMs: Date.now() - startedAt,
      });
      panel.lifecycleReport?.({
        fields: Array.from(lifecycle.values()),
        metrics: computedMetrics,
      });
      const summaryStats = (() => {
        const recs = Array.from(lifecycle.values());
        let requiredTotal = 0;
        let requiredFilled = 0;
        let optionalTotal = 0;
        let optionalFilled = 0;
        let newlyAutofilled = 0;
        let preExistingFilled = 0;
        let requiresReview = 0;
        let missingInformation = 0;
        let failed = 0;
        for (const rec of recs) {
          const isReq = inventory.get(rec.fieldId)?.required === true;
          const isFilled = rec.state === 'verified_filled' || rec.state === 'preserved_existing';
          if (isReq) {
            requiredTotal += 1;
            if (isFilled) requiredFilled += 1;
          } else {
            optionalTotal += 1;
            if (isFilled) optionalFilled += 1;
          }
          if (rec.state === 'verified_filled') newlyAutofilled += 1;
          else if (rec.state === 'preserved_existing') preExistingFilled += 1;
          else if (rec.state === 'requires_review') requiresReview += 1;
          else if (rec.state === 'missing_information') missingInformation += 1;
          else if (
            rec.state === 'failed_after_recovery' ||
            rec.state === 'provider_timeout' ||
            rec.state === 'option_not_available' ||
            rec.state === 'stale_field'
          ) {
            failed += 1;
          }
        }
        return {
          requiredTotal,
          requiredFilled,
          requiredPercent: requiredTotal > 0 ? Math.round((requiredFilled / requiredTotal) * 100) : 100,
          optionalTotal,
          optionalFilled,
          newlyAutofilled,
          preExistingFilled,
          requiresReview,
          missingInformation,
          failed,
          resumeStatus: resumeStatusSummary.status,
        };
      })();
      panel.debugReport?.(
        sanitizeDebugReport({
          runId,
          timestamp: new Date(startedAt).toISOString(),
          urlOriginPath: target.url,
          resumeStatus: resumeStatusSummary,
          completionSummary: summaryStats,
          domSummary: {
            rawControls: initialDomStats.rawControls || accessibleControlsEstimate,
            excludedByReason: initialDomStats.excluded as Record<string, number>,
            logicalQuestions: initialLogicalQuestions || inventory.size,
            scopedQuestions: inventory.size,
          },
          metrics: computedMetrics,
          fields: Array.from(lifecycle.values(), (rec) => {
            const inv = inventory.get(rec.fieldId);
            const trace = checkpoints.get(rec.fieldId) ?? {
              domDiscovery: 'discovered',
              classification: rec.widgetType ?? 'unknown',
              candidateContext: 'pending',
              aiPlanning: plannedDecisionFieldIds.has(rec.fieldId) ? 'planned' : 'unplanned',
              grounding: rec.reasonCode ?? 'unknown',
              execution: rec.state,
              verification: rec.state,
            };
            const item: AutofillDebugReport['fields'][number] = {
              fieldId: rec.fieldId,
              label: rec.label,
              required: inv?.required === true,
              checkpoints: trace,
              retries: rec.attempts,
              finalState: rec.state,
            };
            if (rec.frame !== undefined) item.frame = rec.frame;
            if (rec.form !== undefined) item.form = rec.form;
            if (rec.widgetType) item.widgetType = rec.widgetType;
            if (rec.section) item.section = rec.section;
            if (rec.sectionIndex !== undefined) item.sectionIndex = rec.sectionIndex;
            if (rec.reason) item.reason = rec.reason;
            if (rec.reasonCode) item.reasonCode = rec.reasonCode;
            return item;
          }),
        }),
      );
    }
  }
}
