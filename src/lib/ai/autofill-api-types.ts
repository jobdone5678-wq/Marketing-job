import type { Field, Fill, FormContext, PlanResult, UnresolvedDiagnostic } from './planner';
import type { TokenUsageTelemetry } from './provider-client';

export type WidgetType =
  | 'text'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox_group'
  | 'checkbox'
  | 'boolean_buttons'
  | 'combobox'
  | 'date';

export type AutofillDecisionStatus =
  | 'planned'
  | 'deferred'
  | 'preserved'
  | 'requires_review'
  | 'missing_information'
  | 'unsupported'
  | 'blocked';

export type FieldLifecycleState =
  | 'discovered'
  | 'planned'
  | 'executing'
  | 'deferred'
  | 'verifying'
  | 'recovering'
  | 'verified_filled'
  | 'preserved_existing'
  | 'missing_information'
  | 'requires_review'
  | 'unsupported'
  | 'blocked_dependency'
  | 'blocked'
  | 'provider_timeout'
  | 'stale_field'
  | 'option_not_available'
  | 'failed_after_recovery'
  | 'cancelled';

export interface FieldLifecycleRecord {
  fieldId: string;
  snapshotId?: string;
  frame?: number;
  form?: number;
  label: string;
  section?: string;
  sectionIndex?: number;
  widgetType?: string;
  state: FieldLifecycleState;
  attempts: number;
  value?: string;
  reason?: string;
  reasonCode?: string;
}

export interface AutofillRunMetrics {
  discoveredQuestions: number;
  domDiscoveryCoverage: number;
  planningCoverage: number;
  eligibleFieldCompletionRate: number;
  overallFieldCompletionRate: number;
  recoverySuccessRate: number;
  remainingUnsupported: number;
  httpRequests: {
    plan: number;
    choose: number;
    generateAnswer: number;
    resume: number;
    total: number;
  };
  llmRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  executionLatencyMs: number;
}

export interface PlanApiRequest {
  candidateId: string;
  candidateVersion?: number | null;
  fields: Field[];
  context?: FormContext;
}

export interface ChooseApiRequest {
  candidateId: string;
  candidateVersion?: number | null;
  question: Field;
  options: string[];
  context?: FormContext;
}

export interface PlanApiResponse {
  ok: boolean;
  profileRevision?: number | null;
  plan?: PlanResult;
  decisions?: Array<{
    fieldId?: string;
    snapshotId?: string;
    label?: string;
    status: AutofillDecisionStatus | 'needs_review';
    reason?: string;
    reasonCode?: string;
  }>;
  fills?: Fill[];
  executableFills?: Fill[];
  unmapped?: string[];
  unresolved?: UnresolvedDiagnostic[];
  deferred?: string[];
  deferredFieldIds?: string[];
  deferredPlans?: PlanResult['deferredPlans'];
  llmRequests?: number;
  telemetry?: {
    usage?: TokenUsageTelemetry;
    durationMs?: number;
  };
  error?: string;
  code?: string;
}

export interface ChooseApiResponse {
  ok: boolean;
  choice?: string | null;
  evidenceIds?: string[];
  reason?: string;
  telemetry?: {
    usage?: TokenUsageTelemetry;
    durationMs?: number;
  };
  error?: string;
  code?: string;
}
