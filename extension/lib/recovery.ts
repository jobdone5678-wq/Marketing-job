/**
 * Failure recovery, live-control reacquisition, post-cascade DOM reset detection,
 * and independent run metrics calculation for closed-loop universal autofill.
 */

import type { AutofillRunMetrics, FieldLifecycleRecord } from '../../src/lib/ai/autofill-api-types';
import { binaryChoice, matchChoice, normalizeLabel, offeredChoice } from './fieldKeys';
import type { FillOutcome, FramedField, LabelFill } from './protocol';

export interface RecoveryTarget {
  fieldId?: string;
  frame: number;
  form: number;
  section?: string;
  sectionIndex?: number;
  label: string;
  widgetType?: FramedField['widgetType'];
}

/**
 * Reacquires a live DOM field when its original `fieldId` became stale after a
 * React/Vue re-render or frame update, rejecting ambiguous matches.
 */
export function reacquireLiveField(
  target: RecoveryTarget,
  liveFields: readonly FramedField[],
): FramedField | undefined {
  const normLabel = normalizeLabel(target.label);

  if (target.fieldId) {
    const byId = liveFields.filter(
      (f) =>
        f.frame === target.frame &&
        (f.fieldId === target.fieldId || `${f.frame}:${f.fieldId ?? ''}` === target.fieldId) &&
        normalizeLabel(f.label) === normLabel,
    );
    if (byId.length === 1) return byId[0];
  }

  if (target.section) {
    const bySection = liveFields.filter(
      (f) =>
        f.frame === target.frame &&
        f.form === target.form &&
        f.section === target.section &&
        (target.sectionIndex === undefined || f.sectionIndex === target.sectionIndex) &&
        normalizeLabel(f.label) === normLabel &&
        (!target.widgetType || f.widgetType === target.widgetType),
    );
    if (bySection.length === 1) return bySection[0];
  }

  const byForm = liveFields.filter(
    (f) => f.frame === target.frame && f.form === target.form && normalizeLabel(f.label) === normLabel,
  );
  if (byForm.length === 1) return byForm[0];

  const uniqueAcrossFrames = liveFields.filter((f) => normalizeLabel(f.label) === normLabel);
  return uniqueAcrossFrames.length === 1 ? uniqueAcrossFrames[0] : undefined;
}

export interface DomRetryContext {
  fill: LabelFill;
  field: FramedField;
  outcome: FillOutcome | undefined;
  readLiveFields: () => Promise<FramedField[]>;
  retryWrite: (nextFill: LabelFill) => Promise<FillOutcome | undefined>;
  waitMs?: number;
}

/**
 * Attempts bounded deterministic recovery when an initial DOM write reports
 * `not_found`, `wrong_form`, `no_option`, or a transient value reset.
 */
export async function recoverDomWrite(ctx: DomRetryContext): Promise<{
  recovered: boolean;
  outcome?: FillOutcome;
  reboundField?: FramedField;
}> {
  const status = ctx.outcome?.status ?? 'not_found';
  const err = ctx.outcome?.verificationError ?? '';
  const nonRecoverable =
    status === 'filled' ||
    status === 'deferred_combobox' ||
    /requires manual review/i.test(err) ||
    ctx.field.userEdited;
  if (nonRecoverable) return { recovered: false, outcome: ctx.outcome };

  if (ctx.waitMs && ctx.waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, ctx.waitMs));
  }

  const liveFields = await ctx.readLiveFields();
  const rebound = reacquireLiveField(ctx.field, liveFields);
  if (!rebound) return { recovered: false, outcome: ctx.outcome };

  // Check if a framework already committed our intended answer asynchronously.
  const currentVal = (rebound.currentValue ?? rebound.value).trim();
  if (currentVal && valuesMatch(ctx.fill.value, currentVal, rebound)) {
    return {
      recovered: true,
      reboundField: rebound,
      outcome: {
        ...(rebound.fieldId ? { fieldId: rebound.fieldId } : {}),
        label: rebound.label,
        status: 'filled',
        verifiedValue: currentVal,
      },
    };
  }

  let nextValue = ctx.fill.value;
  if (status === 'no_option' && rebound.options?.length && !ctx.fill.choices?.length) {
    const matched = offeredChoice(ctx.fill.value, rebound.options, rebound.label);
    if (!matched) return { recovered: false, outcome: ctx.outcome, reboundField: rebound };
    nextValue = matched;
  }

  const retryFill: LabelFill = {
    ...ctx.fill,
    fieldId: rebound.fieldId,
    frame: rebound.frame,
    form: rebound.form,
    label: rebound.label,
    value: nextValue,
  };
  const nextOutcome = await ctx.retryWrite(retryFill);
  return {
    recovered: nextOutcome?.status === 'filled',
    outcome: nextOutcome,
    reboundField: rebound,
  };
}

export interface ComboboxRetryContext {
  field: FramedField;
  readLiveFields: () => Promise<FramedField[]>;
  retryCombo: (target: FramedField, altSearch?: string) => Promise<string | undefined>;
  search?: string;
  waitMs?: number;
}

/**
 * Recovers transient custom-dropdown failures by re-acquiring the live widget
 * (or shortening comma-qualified queries like `"Austin, TX"` -> `"Austin"`).
 */
export async function recoverComboboxWrite(ctx: ComboboxRetryContext): Promise<{
  recovered: boolean;
  committed?: string;
  reboundField?: FramedField;
}> {
  if (ctx.waitMs && ctx.waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, ctx.waitMs));
  }
  const live = await ctx.readLiveFields().catch(() => []);
  const rebound = live.length ? reacquireLiveField(ctx.field, live) ?? ctx.field : ctx.field;
  const shortened = ctx.search?.includes(',') ? ctx.search.split(',')[0]?.trim() : ctx.search;
  const committed = await ctx.retryCombo(rebound, shortened);
  return { recovered: Boolean(committed), committed, reboundField: rebound };
}

function valuesMatch(expected: string, observed: string, field: FramedField): boolean {
  if (field.widgetType === 'checkbox') {
    const want = binaryChoice(expected);
    if (want === true) return observed === 'Yes';
    if (want === false) return observed === '' || observed === 'No';
  }
  return (
    normalizeLabel(observed) === normalizeLabel(expected) ||
    matchChoice(expected, observed, field.label)
  );
}

/**
 * Scans previously `verified_filled` records against the full current DOM to detect
 * cascading resets (e.g. changing Country clearing State or Postal code).
 */
export function detectFrameworkResets(
  ledger: ReadonlyMap<string, FieldLifecycleRecord>,
  liveFields: readonly FramedField[],
): Array<{ record: FieldLifecycleRecord; liveField: FramedField }> {
  const resets: Array<{ record: FieldLifecycleRecord; liveField: FramedField }> = [];
  for (const record of ledger.values()) {
    if (record.state !== 'verified_filled' || !record.value) continue;
    const live = reacquireLiveField(
      {
        fieldId: record.fieldId,
        frame: record.frame ?? 0,
        form: record.form ?? 0,
        section: record.section,
        sectionIndex: record.sectionIndex,
        label: record.label,
        widgetType: record.widgetType as FramedField['widgetType'],
      },
      liveFields,
    );
    if (!live || live.userEdited) continue;
    const observed = (live.currentValue ?? live.value).trim();
    if (!observed || live.invalid || !valuesMatch(record.value, observed, live)) {
      resets.push({ record, liveField: live });
    }
  }
  return resets;
}

export interface MetricsInput {
  ledger: ReadonlyMap<string, FieldLifecycleRecord>;
  accessibleControlsCount?: number;
  planningDecisionsCount: number;
  recoveryAttemptedCount: number;
  recoverySucceededCount: number;
  httpRequests: AutofillRunMetrics['httpRequests'];
  llmRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  executionLatencyMs: number;
}

function pct(num: number, den: number): number {
  return den <= 0 ? 100 : Math.round((num / den) * 1000) / 10;
}

export function computeRunMetrics(input: MetricsInput): AutofillRunMetrics {
  const records = Array.from(input.ledger.values());
  const total = records.length;
  const accessible = Math.max(total, input.accessibleControlsCount ?? total);
  const verifiedFilled = records.filter((r) => r.state === 'verified_filled').length;
  const preservedExisting = records.filter((r) => r.state === 'preserved_existing').length;
  const failedAfterRecovery = records.filter(
    (r) =>
      r.state === 'failed_after_recovery' ||
      r.state === 'provider_timeout' ||
      r.state === 'option_not_available' ||
      r.state === 'stale_field',
  ).length;
  const recoverableLeft = records.filter(
    (r) =>
      r.state === 'recovering' ||
      r.state === 'blocked_dependency' ||
      r.state === 'deferred' ||
      r.state === 'executing',
  ).length;
  const unsupported = records.filter((r) => r.state === 'unsupported' || r.state === 'blocked').length;

  const eligibleDenom = verifiedFilled + failedAfterRecovery + recoverableLeft;

  return {
    discoveredQuestions: total,
    domDiscoveryCoverage: pct(total, accessible),
    planningCoverage: pct(input.planningDecisionsCount, total),
    eligibleFieldCompletionRate: pct(verifiedFilled, eligibleDenom),
    overallFieldCompletionRate: pct(verifiedFilled + preservedExisting, total),
    recoverySuccessRate: pct(input.recoverySucceededCount, input.recoveryAttemptedCount),
    remainingUnsupported: unsupported,
    httpRequests: { ...input.httpRequests },
    llmRequests: input.llmRequests,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    totalTokens: input.totalTokens,
    executionLatencyMs: input.executionLatencyMs,
  };
}
