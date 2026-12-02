import type { AutofillRunMetrics, FieldLifecycleState } from '../../src/lib/ai/autofill-api-types';

export type DomExclusionReason =
  | 'inert'
  | 'disabled_or_readonly'
  | 'nested_editor'
  | 'submit_or_reset'
  | 'combo_trigger_with_inner'
  | 'nested_choice'
  | 'unsafe_choice_button'
  | 'stored_resume_choice'
  | 'non_fillable_type'
  | 'hidden'
  | 'non_boolean_button';

export interface DomScanStats {
  rawControls: number;
  excluded: Partial<Record<DomExclusionReason, number>>;
}

export interface FieldCheckpoints {
  domDiscovery: string;
  classification: string;
  candidateContext: string;
  aiPlanning: string;
  grounding: string;
  execution: string;
  verification: string;
}

export interface AutofillFieldDebugTrace {
  fieldId: string;
  frame?: number;
  form?: number;
  label: string;
  widgetType?: string;
  section?: string;
  sectionIndex?: number;
  required: boolean;
  checkpoints: FieldCheckpoints;
  retries: number;
  finalState: FieldLifecycleState;
  reason?: string;
  reasonCode?: string;
}

export interface ResumeDebugSummary {
  status: string;
  reason?: string;
  code?: string;
}

export interface CompletionSummary {
  requiredTotal: number;
  requiredFilled: number;
  requiredPercent: number;
  optionalTotal: number;
  optionalFilled: number;
  newlyAutofilled: number;
  preExistingFilled: number;
  requiresReview: number;
  missingInformation: number;
  failed: number;
  resumeStatus: string;
}

export interface AutofillDebugReport {
  runId: string;
  timestamp: string;
  urlOriginPath: string;
  resumeStatus: ResumeDebugSummary;
  completionSummary?: CompletionSummary;
  domSummary: {
    rawControls: number;
    excludedByReason: Record<string, number>;
    logicalQuestions: number;
    scopedQuestions: number;
  };
  metrics: AutofillRunMetrics;
  fields: AutofillFieldDebugTrace[];
}

const SECRET_PATTERN = /\b(?:bearer|token|secret|password|apikey|api_key|authorization|cookie)\b\s*[:=]\s*[^\s,;]+/gi;

function sanitizeText(value: string | undefined, maxLen = 180): string | undefined {
  if (!value) return undefined;
  return value.replace(SECRET_PATTERN, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Strips query parameters, tokens, and candidate answer values so debug reports
 * are safe to paste into issue trackers.
 */
export function sanitizeDebugReport(report: AutofillDebugReport): AutofillDebugReport {
  let urlOriginPath = 'unknown';
  try {
    if (URL.canParse(report.urlOriginPath)) {
      const parsed = new URL(report.urlOriginPath);
      urlOriginPath = `${parsed.origin}${parsed.pathname}`;
    } else if (report.urlOriginPath) {
      urlOriginPath = report.urlOriginPath.split(/[?#]/)[0] ?? 'unknown';
    }
  } catch {
    urlOriginPath = 'unknown';
  }

  return {
    runId: report.runId,
    timestamp: report.timestamp,
    urlOriginPath,
    resumeStatus: {
      status: report.resumeStatus.status,
      ...(report.resumeStatus.reason ? { reason: sanitizeText(report.resumeStatus.reason, 160) } : {}),
      ...(report.resumeStatus.code ? { code: report.resumeStatus.code } : {}),
    },
    ...(report.completionSummary ? { completionSummary: { ...report.completionSummary } } : {}),
    domSummary: {
      rawControls: report.domSummary.rawControls,
      excludedByReason: { ...report.domSummary.excludedByReason },
      logicalQuestions: report.domSummary.logicalQuestions,
      scopedQuestions: report.domSummary.scopedQuestions,
    },
    metrics: { ...report.metrics, httpRequests: { ...report.metrics.httpRequests } },
    fields: report.fields.map((field) => ({
      fieldId: field.fieldId,
      ...(field.frame !== undefined ? { frame: field.frame } : {}),
      ...(field.form !== undefined ? { form: field.form } : {}),
      label: sanitizeText(field.label, 140) || '(unlabelled)',
      ...(field.widgetType ? { widgetType: field.widgetType } : {}),
      ...(field.section ? { section: sanitizeText(field.section, 80) } : {}),
      ...(field.sectionIndex !== undefined ? { sectionIndex: field.sectionIndex } : {}),
      required: field.required,
      checkpoints: { ...field.checkpoints },
      retries: field.retries,
      finalState: field.finalState,
      ...(field.reason ? { reason: sanitizeText(field.reason, 160) } : {}),
      ...(field.reasonCode ? { reasonCode: field.reasonCode } : {}),
    })),
  };
}

export function formatSanitizedDebugReport(report: AutofillDebugReport): string {
  return JSON.stringify(sanitizeDebugReport(report), null, 2);
}

export function mergeDomStats(parts: ReadonlyArray<DomScanStats | undefined>): DomScanStats {
  let rawControls = 0;
  const excluded: Partial<Record<DomExclusionReason, number>> = {};
  for (const part of parts) {
    if (!part) continue;
    rawControls += part.rawControls;
    for (const [key, count] of Object.entries(part.excluded) as Array<[DomExclusionReason, number]>) {
      if (count > 0) excluded[key] = (excluded[key] ?? 0) + count;
    }
  }
  return { rawControls, excluded };
}
