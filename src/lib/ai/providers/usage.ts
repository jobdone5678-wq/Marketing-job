import { getCatalogModels } from './catalog';
import {
  recordAiRequestEvent,
  recordProviderHealth,
  getProviderHealth,
  type RecordAiRequestEventInput,
} from './store';

export interface UsageTokenLike {
  inputTokens?: number | null;
  outputTokens?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
}

export interface UsageCostEstimate {
  estimatedCostUsd: number | null;
  priceSnapshot: {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
  } | null;
  modelFound: boolean;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Computes estimated USD cost from bundled catalog pricing (prices are USD per
 * million tokens). Returns null when the model or its pricing is unknown; never
 * invents a price.
 */
export function estimateUsageCost(input: {
  providerId?: string | null;
  modelId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
}): UsageCostEstimate {
  const providerId = input.providerId?.trim();
  const modelId = input.modelId?.trim();
  if (!providerId || !modelId) {
    return { estimatedCostUsd: null, priceSnapshot: null, modelFound: false };
  }

  const entry = getCatalogModels(providerId).find((model) => model.modelId === modelId);
  if (!entry) {
    return { estimatedCostUsd: null, priceSnapshot: null, modelFound: false };
  }

  const priceSnapshot = {
    input: entry.cost.input,
    output: entry.cost.output,
    cacheRead: entry.cost.cacheRead,
    cacheWrite: entry.cost.cacheWrite,
  };

  if (entry.cost.input === null || entry.cost.output === null) {
    return { estimatedCostUsd: null, priceSnapshot, modelFound: true };
  }

  const inputTokens = finiteNumberOrNull(input.inputTokens) ?? 0;
  const outputTokens = finiteNumberOrNull(input.outputTokens) ?? 0;
  const cacheReadTokens = finiteNumberOrNull(input.cacheReadTokens) ?? 0;
  const cacheWriteTokens = finiteNumberOrNull(input.cacheWriteTokens) ?? 0;

  const total =
    (inputTokens * entry.cost.input +
      outputTokens * entry.cost.output +
      cacheReadTokens * (entry.cost.cacheRead ?? 0) +
      cacheWriteTokens * (entry.cost.cacheWrite ?? 0)) /
    1_000_000;

  return {
    estimatedCostUsd: Number.isFinite(total) ? total : null,
    priceSnapshot,
    modelFound: true,
  };
}

export function normalizeUsageTokens(
  usage: UsageTokenLike | null | undefined,
): {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
} {
  if (!usage || typeof usage !== 'object') {
    return {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    };
  }
  return {
    inputTokens: finiteNumberOrNull(usage.inputTokens ?? usage.promptTokens),
    outputTokens: finiteNumberOrNull(usage.outputTokens ?? usage.completionTokens),
    cacheReadTokens: finiteNumberOrNull(usage.cacheReadTokens ?? usage.cacheRead),
    cacheWriteTokens: finiteNumberOrNull(usage.cacheWriteTokens ?? usage.cacheWrite),
  };
}

export interface AttemptTelemetryInput {
  db?: unknown;
  userId?: string | null;
  task?: string | null;
  capability?: string | null;
  selectedProviderId?: string | null;
  selectedModelId?: string | null;
  attemptIndex?: number;
  providerId?: string | null;
  modelId?: string | null;
  credentialId?: string | null;
  success: boolean;
  usage?: UsageTokenLike | null;
  error?: unknown;
  latencyMs?: number | null;
  timeToFirstTokenMs?: number | null;
  fallbackUsed?: boolean;
  consentVersion?: number | null;
  cooldownSeconds?: number | null;
}

function pickErrorFields(error: unknown): {
  errorCode: string | null;
  httpStatus: number | null;
  retryable: boolean;
} {
  if (!error || typeof error !== 'object') {
    return { errorCode: error ? 'ERROR' : null, httpStatus: null, retryable: false };
  }
  const err = error as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    responseBody?: unknown;
    message?: unknown;
    name?: unknown;
  };
  const status = typeof err.status === 'number' ? err.status : null;
  const code = typeof err.code === 'string' && err.code ? err.code : null;
  const statusCode = typeof err.statusCode === 'string' ? err.statusCode : null;
  const errorCode = code ?? statusCode ?? (err.message ? 'ERROR' : null);

  const isRetryable =
    status === 429 ||
    status === 504 ||
    (typeof status === 'number' && status >= 500 && status <= 599) ||
    code === 'RATE_LIMIT' ||
    code === 'RATE_LIMITED' ||
    code === 'TIMEOUT' ||
    code === 'NETWORK_ERROR' ||
    code === 'FETCH_ERROR' ||
    statusCode === 'RATE_LIMITED' ||
    statusCode === 'TIMEOUT' ||
    statusCode === 'NETWORK_ERROR';

  return { errorCode, httpStatus: status, retryable: isRetryable };
}

export async function recordUsageEventBestEffort(input: {
  db?: unknown;
  userId?: string | null;
  task?: string | null;
  capability?: string | null;
  selectedProviderId?: string | null;
  selectedModelId?: string | null;
  attemptIndex?: number;
  attemptProviderId?: string | null;
  attemptModelId?: string | null;
  status?: string | null;
  errorCode?: string | null;
  httpStatus?: number | null;
  usage?: UsageTokenLike | null;
  latencyMs?: number | null;
  timeToFirstTokenMs?: number | null;
  fallbackUsed?: boolean;
  consentVersion?: number | null;
}): Promise<void> {
  const userId = input.userId;
  if (!userId) return;
  try {
    const tokens = normalizeUsageTokens(input.usage);
    const providerId = input.attemptProviderId ?? input.selectedProviderId ?? null;
    const modelId = input.attemptModelId ?? input.selectedModelId ?? null;
    const cost = estimateUsageCost({
      providerId,
      modelId,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      cacheReadTokens: tokens.cacheReadTokens,
      cacheWriteTokens: tokens.cacheWriteTokens,
    });

    const event: RecordAiRequestEventInput = {
      task: input.task ?? null,
      capability: input.capability ?? null,
      selected_provider_id: input.selectedProviderId ?? null,
      selected_model_id: input.selectedModelId ?? null,
      attempt_index: input.attemptIndex ?? 0,
      attempt_provider_id: input.attemptProviderId ?? null,
      attempt_model_id: input.attemptModelId ?? null,
      status: input.status ?? null,
      error_code: input.errorCode ?? null,
      http_status: input.httpStatus ?? null,
      input_tokens: tokens.inputTokens,
      output_tokens: tokens.outputTokens,
      cache_read_tokens: tokens.cacheReadTokens,
      cache_write_tokens: tokens.cacheWriteTokens,
      estimated_cost_usd: cost.estimatedCostUsd,
      price_snapshot: cost.priceSnapshot,
      latency_ms:
        typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)
          ? Math.max(0, Math.round(input.latencyMs))
          : null,
      time_to_first_token_ms:
        typeof input.timeToFirstTokenMs === 'number' && Number.isFinite(input.timeToFirstTokenMs)
          ? Math.max(0, Math.round(input.timeToFirstTokenMs))
          : null,
      fallback_used: input.fallbackUsed === true,
      consent_version: input.consentVersion ?? null,
    };
    await recordAiRequestEvent(userId, event, input.db);
  } catch {
    // Best-effort telemetry must never break generation.
  }
}

export async function recordProviderHealthBestEffort(input: {
  db?: unknown;
  userId?: string | null;
  providerId?: string | null;
  credentialId?: string | null;
  success: boolean;
  error?: unknown;
  cooldownSeconds?: number | null;
}): Promise<void> {
  const providerId = input.providerId?.trim();
  if (!providerId) return;
  try {
    const userId = input.userId ?? null;
    const credentialId = input.credentialId ?? null;
    const now = new Date();

    let existing: Awaited<ReturnType<typeof getProviderHealth>> = null;
    try {
      existing = await getProviderHealth(userId, providerId, credentialId, input.db);
    } catch {
      existing = null;
    }

    if (input.success) {
      await recordProviderHealth(
        userId,
        {
          provider_id: providerId,
          credential_id: credentialId,
          status: 'healthy',
          consecutive_failures: 0,
          cooldown_until: null,
          half_open: false,
          last_success_at: now.toISOString(),
        },
        input.db,
      );
      return;
    }

    const { errorCode, retryable } = pickErrorFields(input.error);
    const failures = (existing?.consecutive_failures ?? 0) + 1;
    const cooldownMs = Math.max(0, (input.cooldownSeconds ?? 0) * 1000);
    const existingCooldownUntil =
      existing?.cooldown_until && Date.parse(existing.cooldown_until) > now.getTime()
        ? existing.cooldown_until
        : null;

    let status: 'healthy' | 'degraded' | 'cooldown' = 'degraded';
    let cooldownUntil: string | null = existingCooldownUntil;

    if (retryable && cooldownMs > 0) {
      status = 'cooldown';
      const proposed = new Date(now.getTime() + cooldownMs).toISOString();
      if (existingCooldownUntil && Date.parse(existingCooldownUntil) > Date.parse(proposed)) {
        cooldownUntil = existingCooldownUntil;
      } else {
        cooldownUntil = proposed;
      }
    } else if (existingCooldownUntil) {
      // Respect an active cooldown until it expires; never shorten it.
      status = 'cooldown';
      cooldownUntil = existingCooldownUntil;
    }

    await recordProviderHealth(
      userId,
      {
        provider_id: providerId,
        credential_id: credentialId,
        status,
        consecutive_failures: failures,
        cooldown_until: cooldownUntil,
        half_open: status === 'cooldown' ? Boolean(existing?.half_open) : false,
        last_error_code: errorCode,
        last_failure_at: now.toISOString(),
      },
      input.db,
    );
  } catch {
    // Best-effort health must never break generation.
  }
}

/**
 * Records a completed or failed generation attempt to usage telemetry and
 * provider health. All failures are swallowed so telemetry can never interrupt
 * an AI request.
 */
export async function recordAttemptTelemetry(input: AttemptTelemetryInput): Promise<void> {
  try {
    const errorFields = input.success
      ? { errorCode: null, httpStatus: null }
      : pickErrorFields(input.error);
    const providerId = input.providerId ?? input.selectedProviderId ?? null;
    const modelId = input.modelId ?? input.selectedModelId ?? null;

    await recordUsageEventBestEffort({
      db: input.db,
      userId: input.userId,
      task: input.task,
      capability: input.capability,
      selectedProviderId: input.selectedProviderId ?? providerId,
      selectedModelId: input.selectedModelId ?? modelId,
      attemptIndex: input.attemptIndex ?? 0,
      attemptProviderId: providerId,
      attemptModelId: modelId,
      status: input.success ? 'success' : 'error',
      errorCode: errorFields.errorCode,
      httpStatus: errorFields.httpStatus,
      usage: input.usage ?? null,
      latencyMs: input.latencyMs ?? null,
      timeToFirstTokenMs: input.timeToFirstTokenMs ?? null,
      fallbackUsed: input.fallbackUsed === true,
      consentVersion: input.consentVersion ?? null,
    });

    await recordProviderHealthBestEffort({
      db: input.db,
      userId: input.userId,
      providerId,
      credentialId: input.credentialId ?? null,
      success: input.success,
      error: input.error,
      cooldownSeconds: input.cooldownSeconds ?? null,
    });
  } catch {
    // Best-effort telemetry must never break generation.
  }
}
