import { applicationUrlKey } from '../../src/lib/jobs/application-state';
import { normalizeLabel } from './fieldKeys';

export interface ResolvedSessionField {
  label: string;
  value: string;
  stepId: string;
  section?: string;
  sectionIndex?: number;
  fingerprint?: string;
}

export interface ApplicationSession {
  applicationId: string;
  candidateId: string;
  candidateVersion: number | null;
  tabId: number;
  currentStepId: string;
  completedStepIds: string[];
  resolvedFields: Record<string, ResolvedSessionField>;
  manualEdits: Record<string, 'edited' | 'cleared'>;
  isForwardStepAdvance?: boolean;
}

/** Computes a stable canonical application identifier so job switches reset continuity. */
export function computeApplicationId(url: string): string {
  const key = applicationUrlKey(url);
  if (key) return key;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

/** Computes a step signature resilient to same-URL SPA step transitions (Workday/LinkedIn/iCIMS). */
export function computeStepId(
  url: string,
  fields: ReadonlyArray<{ label: string; section?: string; sectionIndex?: number }>,
): string {
  const labels = fields
    .slice(0, 8)
    .map((f) => `${normalizeLabel(f.section ?? '')}:${f.sectionIndex ?? ''}:${normalizeLabel(f.label)}`)
    .join('|');
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    path = '';
  }
  return `${path}#${labels || 'empty'}`;
}

/** Builds a collision-free resolved-context key scoped by fingerprint or section+row+label. */
export function scopedResolvedKey(field: {
  label: string;
  frame?: number;
  form?: number;
  section?: string;
  sectionIndex?: number;
  fieldFingerprint?: string;
}): string {
  if (field.fieldFingerprint) return field.fieldFingerprint;
  return `${field.frame ?? 0}:${field.form ?? 0}:${normalizeLabel(field.section ?? '')}:${field.sectionIndex ?? ''}:${normalizeLabel(field.label)}`;
}

const sessions = new Map<number, ApplicationSession>();

/**
 * Returns an active `ApplicationSession` for `tabId`, resetting automatically if
 * `applicationId`, `candidateId`, or `candidateVersion` changed.
 */
export function getOrRotateApplicationSession(params: {
  tabId: number;
  url: string;
  candidateId: string;
  candidateVersion?: number | null;
  stepId: string;
  allEmpty?: boolean;
}): ApplicationSession {
  const applicationId = computeApplicationId(params.url);
  const version = typeof params.candidateVersion === 'number' ? params.candidateVersion : null;
  const existing = sessions.get(params.tabId);
  if (
    existing &&
    existing.applicationId === applicationId &&
    existing.candidateId === params.candidateId &&
    existing.candidateVersion === version &&
    !(params.allEmpty && existing.completedStepIds.includes(params.stepId))
  ) {
    if (existing.currentStepId !== params.stepId) {
      if (existing.currentStepId && !existing.completedStepIds.includes(existing.currentStepId)) {
        existing.completedStepIds.push(existing.currentStepId);
      }
      existing.currentStepId = params.stepId;
      existing.isForwardStepAdvance = true;
    } else {
      existing.isForwardStepAdvance = false;
    }
    return existing;
  }

  const created: ApplicationSession = {
    applicationId,
    candidateId: params.candidateId,
    candidateVersion: version,
    tabId: params.tabId,
    currentStepId: params.stepId,
    completedStepIds: [],
    resolvedFields: {},
    manualEdits: {},
    isForwardStepAdvance: false,
  };
  sessions.set(params.tabId, created);
  return created;
}

export function clearApplicationSession(tabId: number): void {
  sessions.delete(tabId);
}
