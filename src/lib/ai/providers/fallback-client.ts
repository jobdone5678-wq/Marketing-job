import {
  ProviderClient,
  ProviderError,
  signalToProviderError,
  type ChatCompletionResult,
  type ChatMessage,
  type GenerateCompletionOptions,
} from '../provider-client';
import type { AiFallbackPolicy } from './store';
import { recordAttemptTelemetry, normalizeUsageTokens } from './usage';
import { checkProviderCircuit, recordProviderCircuit } from './circuit-breaker';

export type ProviderRetryCategory =
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'server_error'
  | 'auth'
  | 'payment'
  | 'validation'
  | 'not_found'
  | 'aborted'
  | 'other';

const RETRYABLE_CATEGORIES: ReadonlySet<ProviderRetryCategory> = new Set([
  'rate_limit',
  'timeout',
  'network',
  'server_error',
]);

/**
 * Categories allowed only when explicitly opted into via fallback policy retry_on.
 * Never included in DEFAULT_RETRY_ON so unavailable models never trigger silent switching.
 */
const OPT_IN_FALLBACK_CATEGORIES: ReadonlySet<ProviderRetryCategory> = new Set([
  'not_found',
]);

const DEFAULT_RETRY_ON = ['rate_limit', 'timeout', 'network', 'server_error'];

function normalizeRetryOn(values: unknown): string[] {
  const source = Array.isArray(values) ? values : DEFAULT_RETRY_ON;
  const normalized = new Set<string>();
  for (const value of source) {
    if (typeof value !== 'string') continue;
    const snake = value
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[-\s]+/g, '_')
      .toLowerCase();
    if (!snake) continue;
    if (snake === 'model_not_found') normalized.add('not_found');
    else normalized.add(snake);
  }
  return [...normalized];
}

/**
 * Classifies a ProviderError into a retry category. Auth/payment/validation/
 * aborted categories are never retryable regardless of policy.
 * `not_found` is only eligible when explicitly opted into via policy `retry_on`.
 */
export function classifyProviderRetryCategory(error: unknown): ProviderRetryCategory {
  if (!error || typeof error !== 'object') return 'other';
  const err = error as {
    name?: unknown;
    status?: unknown;
    code?: unknown;
    statusCode?: unknown;
  };
  const isProviderError =
    error instanceof ProviderError ||
    err.name === 'ProviderError' ||
    (typeof err.status === 'number' && typeof err.statusCode === 'string');
  if (!isProviderError) return 'other';

  const status = typeof err.status === 'number' ? err.status : null;
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
  const statusCode = typeof err.statusCode === 'string' ? err.statusCode.toUpperCase() : '';

  if (status === 499 || code === 'ABORTED' || statusCode === 'ABORTED') return 'aborted';
  if (
    status === 401 ||
    status === 403 ||
    code === 'AUTH_ERROR' ||
    code === 'AUTH_FAILED' ||
    code === 'FORBIDDEN'
  ) {
    return 'auth';
  }
  if (
    status === 402 ||
    /PAYMENT|BILLING|INSUFFICIENT_QUOTA|QUOTA_EXCEEDED/.test(code)
  ) {
    return 'payment';
  }
  if (
    status === 400 ||
    status === 422 ||
    /VALIDATION|INVALID_REQUEST|BAD_REQUEST/.test(code)
  ) {
    return 'validation';
  }
  if (status === 404 || /NOT_FOUND/.test(code)) return 'not_found';
  if (
    status === 429 ||
    code === 'RATE_LIMIT' ||
    code === 'RATE_LIMITED' ||
    statusCode === 'RATE_LIMITED'
  ) {
    return 'rate_limit';
  }
  if (
    status === 504 ||
    code === 'TIMEOUT' ||
    statusCode === 'TIMEOUT' ||
    err.name === 'TimeoutError'
  ) {
    return 'timeout';
  }
  if (
    code === 'NETWORK_ERROR' ||
    code === 'FETCH_ERROR' ||
    statusCode === 'NETWORK_ERROR'
  ) {
    return 'network';
  }
  if (typeof status === 'number' && status >= 500 && status <= 599) return 'server_error';
  return 'other';
}

export function isRetryableProviderError(error: unknown, retryOn?: unknown): boolean {
  const category = classifyProviderRetryCategory(error);
  const allowed = normalizeRetryOn(
    retryOn === undefined ? DEFAULT_RETRY_ON : retryOn,
  );
  if (RETRYABLE_CATEGORIES.has(category)) {
    return allowed.includes(category);
  }
  if (OPT_IN_FALLBACK_CATEGORIES.has(category) && retryOn !== undefined) {
    return allowed.includes(category);
  }
  return false;
}

export interface FallbackChainEntry {
  providerId: string;
  modelId?: string;
  credentialId?: string | null;
  client: ProviderClient;
}

export interface FallbackProviderClientOptions {
  /** Ordered chain; the first entry is always the primary client. */
  chain?: Array<FallbackChainEntry | ProviderClient>;
  primary?: ProviderClient;
  fallbacks?: Array<FallbackChainEntry | ProviderClient>;
  policy?: AiFallbackPolicy | null;
  consentVersion?: number | null;
  retryOn?: string[];
  maxAttempts?: number;
  timeoutMs?: number;
  userId?: string | null;
  task?: string | null;
  capability?: string | null;
  db?: unknown;
  selectedProviderId?: string | null;
  selectedModelId?: string | null;
  cooldownSeconds?: number | null;
}

interface NormalizedEntry {
  providerId: string;
  modelId: string;
  client: ProviderClient;
  credentialId?: string | null;
}

function normalizeChainEntry(
  item: FallbackChainEntry | ProviderClient | null | undefined,
  index: number,
): NormalizedEntry | null {
  if (!item || typeof item !== 'object') return null;
  const maybeEntry = item as Partial<FallbackChainEntry>;
  const client =
    maybeEntry.client && typeof maybeEntry.client === 'object'
      ? maybeEntry.client
      : (item as ProviderClient);
  if (!client || typeof (client as ProviderClient).generateChatCompletion !== 'function') {
    return null;
  }
  const providerId =
    (typeof maybeEntry.providerId === 'string' && maybeEntry.providerId.trim()) ||
    (typeof (client as any).providerId === 'string' && (client as any).providerId.trim()) ||
    `provider_${index}`;
  const modelId =
    (typeof maybeEntry.modelId === 'string' && maybeEntry.modelId.trim()) ||
    (typeof (client as ProviderClient).model === 'string' && (client as ProviderClient).model) ||
    '';
  const credentialId =
    typeof maybeEntry.credentialId === 'string'
      ? maybeEntry.credentialId
      : typeof (client as any).credentialId === 'string'
        ? (client as any).credentialId
        : null;
  return { providerId, modelId, client, credentialId };
}

export class FallbackProviderClient extends ProviderClient {
  public readonly providerId: string;
  private readonly entries: NormalizedEntry[];
  private readonly policy: AiFallbackPolicy | null;
  private readonly consentVersion: number | null;
  private readonly retryOn: string[];
  private readonly maxAttempts: number;
  private readonly userId: string | null;
  private readonly task: string | null;
  private readonly capability: string | null;
  private readonly db?: unknown;
  private readonly selectedProviderId: string;
  private readonly selectedModelId: string;
  private readonly cooldownSeconds: number | null;

  constructor(options: FallbackProviderClientOptions) {
    const rawChain: Array<FallbackChainEntry | ProviderClient> = Array.isArray(options.chain)
      ? options.chain
      : [
          ...(options.primary ? [options.primary] : []),
          ...(Array.isArray(options.fallbacks) ? options.fallbacks : []),
        ];
    const entries = rawChain
      .map((item, index) => normalizeChainEntry(item, index))
      .filter((entry): entry is NormalizedEntry => Boolean(entry));
    if (entries.length === 0) {
      throw new Error('FallbackProviderClient requires at least one provider client.');
    }

    const primary = entries[0];
    super({
      baseUrl: primary.client.baseUrl,
      apiKey: primary.client.apiKey,
      model: primary.client.model,
      agent: primary.client.agent,
      timeoutMs: options.timeoutMs ?? primary.client.defaultTimeoutMs,
      fetchFn: primary.client.customFetch,
      headers: primary.client.customHeaders,
    });

    this.entries = entries;
    this.policy = options.policy ?? null;
    const policyConsent =
      this.policy && this.policy.consent_version !== null && this.policy.consent_version !== undefined
        ? Number(this.policy.consent_version)
        : null;
    const optionConsent =
      options.consentVersion !== null && options.consentVersion !== undefined
        ? Number(options.consentVersion)
        : null;
    const resolvedConsent = policyConsent ?? optionConsent;
    this.consentVersion =
      resolvedConsent !== null && Number.isFinite(resolvedConsent) ? resolvedConsent : null;
    this.retryOn = normalizeRetryOn(this.policy?.retry_on ?? options.retryOn);
    const rawMaxAttempts =
      this.policy?.max_attempts ?? options.maxAttempts ?? entries.length;
    const clamped = Number.isFinite(Number(rawMaxAttempts))
      ? Math.floor(Number(rawMaxAttempts))
      : entries.length;
    this.maxAttempts = Math.max(1, Math.min(4, clamped));
    this.providerId = primary.providerId;
    this.userId = options.userId ?? null;
    this.task = options.task ?? null;
    this.capability = options.capability ?? null;
    this.db = options.db;
    this.selectedProviderId = options.selectedProviderId ?? primary.providerId;
    this.selectedModelId = options.selectedModelId ?? primary.modelId;
    this.cooldownSeconds =
      this.policy?.cooldown_seconds ?? options.cooldownSeconds ?? null;
  }

  private isEntryAllowed(index: number, entry: NormalizedEntry): boolean {
    if (index === 0) return true;
    if (!this.policy || this.policy.enabled !== true) return false;
    const primaryProviderId = this.entries[0].providerId;
    if (entry.providerId === primaryProviderId) return true;
    if (this.consentVersion === null) return false;
    const consented = Array.isArray(this.policy.consented_provider_ids)
      ? this.policy.consented_provider_ids.map(String)
      : [];
    return consented.includes(entry.providerId);
  }

  override async generateChatCompletion(
    messages: ChatMessage[],
    options?: GenerateCompletionOptions,
  ): Promise<ChatCompletionResult> {
    const startTime = Date.now();
    const totalTimeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const deadline = startTime + totalTimeoutMs;

    let attemptsMade = 0;
    let originalError: unknown = null;
    let lastError: unknown = null;

    for (let index = 0; index < this.entries.length; index += 1) {
      if (attemptsMade >= this.maxAttempts) break;
      const entry = this.entries[index];
      if (!this.isEntryAllowed(index, entry)) continue;

      if (options?.signal?.aborted) {
        throw signalToProviderError(options.signal);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const timeoutErr = new ProviderError(
          'Request timed out',
          504,
          'TIMEOUT',
          undefined,
          'TIMEOUT',
        );
        if (attemptsMade === 0) throw timeoutErr;
        throw lastError ?? timeoutErr;
      }

      // Circuit breaker: check before each attempt; skip entry if blocked
      // without incrementing attemptsMade so the loop continues to the next entry.
      if (this.userId && this.db) {
        const cb = await checkProviderCircuit(this.db, {
          userId: this.userId,
          providerId: entry.providerId,
          credentialId: entry.credentialId,
          probeSeconds: 10,
        });
        if (!cb.allowed) {
          continue;
        }
      }

      const attemptNumber = attemptsMade;
      attemptsMade += 1;
      const attemptStart = Date.now();
      const fallbackUsed = attemptNumber > 0;

      try {
        const result = await entry.client.generateChatCompletion(messages, {
          ...options,
          timeoutMs: remaining,
          maxRetries: 0,
        });
        const latencyMs = Date.now() - attemptStart;
        const tokens = normalizeUsageTokens(result.usage as any);
        if (this.userId && this.db) {
          await recordProviderCircuit(this.db, {
            userId: this.userId,
            providerId: entry.providerId,
            credentialId: entry.credentialId,
            ok: true,
            errorCode: null,
            cooldownSeconds: this.cooldownSeconds ?? 60,
          });
        }
        await recordAttemptTelemetry({
          db: this.db,
          userId: this.userId,
          task: this.task,
          capability: this.capability,
          selectedProviderId: this.selectedProviderId,
          selectedModelId: this.selectedModelId,
          attemptIndex: attemptNumber,
          providerId: entry.providerId,
          modelId: entry.modelId || entry.client.model,
          success: true,
          usage: tokens,
          latencyMs,
          fallbackUsed,
          consentVersion: this.consentVersion,
          cooldownSeconds: this.cooldownSeconds,
        });
        return result;
      } catch (error) {
        const latencyMs = Date.now() - attemptStart;
        if (attemptNumber === 0) originalError = error;
        lastError = error;
        const errorCategory = classifyProviderRetryCategory(error);
        if (this.userId && this.db && RETRYABLE_CATEGORIES.has(errorCategory)) {
          await recordProviderCircuit(this.db, {
            userId: this.userId,
            providerId: entry.providerId,
            credentialId: entry.credentialId,
            ok: false,
            errorCode: errorCategory,
            cooldownSeconds: this.cooldownSeconds ?? 60,
          });
        }

        await recordAttemptTelemetry({
          db: this.db,
          userId: this.userId,
          task: this.task,
          capability: this.capability,
          selectedProviderId: this.selectedProviderId,
          selectedModelId: this.selectedModelId,
          attemptIndex: attemptNumber,
          providerId: entry.providerId,
          modelId: entry.modelId || entry.client.model,
          success: false,
          error,
          latencyMs,
          fallbackUsed,
          consentVersion: this.consentVersion,
          cooldownSeconds: this.cooldownSeconds,
        });

        if (!isRetryableProviderError(error, this.retryOn)) {
          throw error;
        }
        if (attemptsMade >= this.maxAttempts) {
          throw error;
        }
        // Continue to the next entry; ineligible entries are skipped without calls.
      }
    }

    if (lastError && lastError !== originalError) throw lastError;
    if (originalError) throw originalError;
    if (lastError) throw lastError;
    throw new ProviderError(
      'No fallback provider was available for this request.',
      503,
      'NO_PROVIDER_AVAILABLE',
      undefined,
      'NETWORK_ERROR',
    );
  }
}
