import { setTimeout as delayTimer } from 'node:timers/promises';
import { getRecruiterOutreachConfig, normalizeProspeoBaseUrl, type RecruiterOutreachConfig } from '../config';
import type {
  ProspeoAccountInfo,
  ProspeoEnrichPersonRequest,
  ProspeoEnrichPersonResult,
  ProspeoRateLimitSnapshot,
  ProspeoSearchPersonRequest,
  ProspeoSearchPersonResult,
} from '../types';
import {
  ProspeoAccountInformationResponseSchema,
  ProspeoEnrichPersonRequestSchema,
  ProspeoEnrichPersonResponseSchema,
  ProspeoErrorResponseSchema,
  ProspeoSearchPersonRequestSchema,
  ProspeoSearchPersonResponseSchema,
} from '../validation';

export type ProspeoErrorCode =
  | 'PROSPEO_DISABLED'
  | 'PROSPEO_NOT_CONFIGURED'
  | 'INVALID_API_KEY'
  | 'INSUFFICIENT_CREDITS'
  | 'NO_MATCH'
  | 'INVALID_DATAPOINTS'
  | 'PLAN_REQUIRED'
  | 'INVALID_FILTERS'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'UPSTREAM_ERROR';

export class ProspeoClientError extends Error {
  readonly code: ProspeoErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
  readonly providerErrorCode: string | null;

  constructor(
    message: string,
    options: {
      code: ProspeoErrorCode;
      status: number;
      retryable?: boolean;
      retryAfterSeconds?: number | null;
      providerErrorCode?: string | null;
    },
  ) {
    super(message);
    this.name = 'ProspeoClientError';
    this.code = options.code;
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.providerErrorCode = options.providerErrorCode ?? null;
  }
}

export interface ProspeoClientOptions {
  apiKey?: string | null;
  baseUrl?: string;
  enabled?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  requestsPerSecond?: number;
  requestsPerMinute?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  rateLimitCheck?: (
    bucket: string,
    max: number,
    windowMs: number,
  ) => Promise<{ allowed: boolean; resetInMs: number }>;
  logger?: (level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) => void;
}

const SENSITIVE_LOG_KEYS = new Set([
  'x-key',
  'apikey',
  'api_key',
  'authorization',
  'email',
  'mobile',
  'phone',
  'token',
]);

export function redactProspeoLogMeta(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_LOG_KEYS.has(key.toLowerCase())) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof value === 'string' && value.includes('@')) {
      sanitized[key] = '[REDACTED_EMAIL]';
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function parseOptionalIntHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseProspeoRateLimitHeaders(headers: Headers): ProspeoRateLimitSnapshot {
  return {
    dailyRemaining: parseOptionalIntHeader(headers, 'x-daily-request-left'),
    dailyLimit: parseOptionalIntHeader(headers, 'x-daily-rate-limit'),
    dailyResetSeconds: parseOptionalIntHeader(headers, 'x-daily-reset-seconds'),
    minuteRemaining: parseOptionalIntHeader(headers, 'x-minute-request-left'),
    minuteLimit: parseOptionalIntHeader(headers, 'x-minute-rate-limit'),
    minuteResetSeconds: parseOptionalIntHeader(headers, 'x-minute-reset-seconds'),
    secondLimit: parseOptionalIntHeader(headers, 'x-second-rate-limit'),
  };
}

function parseRetryAfterSeconds(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const trimmed = raw.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(1, Math.ceil((timestamp - Date.now()) / 1000));
  }
  return null;
}

async function defaultRateLimitCheck(
  bucket: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; resetInMs: number }> {
  try {
    const { checkRateLimitDistributed } = await import('@/lib/shared/rate-limit');
    const res = await checkRateLimitDistributed(bucket, { max, windowMs });
    return { allowed: res.allowed, resetInMs: res.resetInMs };
  } catch {
    return { allowed: true, resetInMs: 0 };
  }
}

export class ProspeoClient {
  private readonly config: RecruiterOutreachConfig;
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly enabled: boolean;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly requestsPerSecond: number;
  private readonly requestsPerMinute: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly rateLimitCheck: NonNullable<ProspeoClientOptions['rateLimitCheck']>;
  private readonly logger?: ProspeoClientOptions['logger'];

  private lastRequestAtMs = 0;

  constructor(options: ProspeoClientOptions = {}) {
    this.config = getRecruiterOutreachConfig();
    this.apiKey = options.apiKey !== undefined ? options.apiKey?.trim() || null : this.config.prospeoApiKey;
    this.baseUrl = options.baseUrl ? normalizeProspeoBaseUrl(options.baseUrl) : this.config.prospeoBaseUrl;
    this.enabled = options.enabled ?? this.config.prospeoEnabled;
    this.timeoutMs = options.timeoutMs ?? this.config.prospeoTimeoutMs;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.requestsPerSecond = Math.max(1, options.requestsPerSecond ?? this.config.requestsPerSecond);
    this.requestsPerMinute = Math.max(1, options.requestsPerMinute ?? this.config.requestsPerMinute);
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn =
      options.sleepFn ??
      (async (ms: number) => {
        await delayTimer(ms);
      });
    this.rateLimitCheck = options.rateLimitCheck ?? defaultRateLimitCheck;
    this.logger = options.logger;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isConfigured(): boolean {
    return Boolean(this.enabled && this.apiKey);
  }

  private log(level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) {
    if (!this.logger) return;
    this.logger(level, message, redactProspeoLogMeta(meta));
  }

  private assertReady(): string {
    if (!this.enabled) {
      throw new ProspeoClientError('Prospeo integration is disabled.', {
        code: 'PROSPEO_DISABLED',
        status: 503,
      });
    }
    if (!this.apiKey) {
      throw new ProspeoClientError('Prospeo API key is not configured on the server.', {
        code: 'PROSPEO_NOT_CONFIGURED',
        status: 503,
      });
    }
    return this.apiKey;
  }

  private async enforceRateLimits(endpointKey: string): Promise<void> {
    const minIntervalMs = Math.ceil(1000 / this.requestsPerSecond);
    const elapsed = Date.now() - this.lastRequestAtMs;
    if (this.lastRequestAtMs > 0 && elapsed < minIntervalMs) {
      await this.sleepFn(minIntervalMs - elapsed);
    }

    const perSec = await this.rateLimitCheck(
      `prospeo:sec:${endpointKey}`,
      this.requestsPerSecond,
      1_000,
    );
    if (!perSec.allowed) {
      throw new ProspeoClientError('Prospeo per-second rate limit reached.', {
        code: 'RATE_LIMITED',
        status: 429,
        retryable: true,
        retryAfterSeconds: Math.max(1, Math.ceil(perSec.resetInMs / 1000)),
      });
    }

    const perMin = await this.rateLimitCheck(
      `prospeo:min:${endpointKey}`,
      this.requestsPerMinute,
      60_000,
    );
    if (!perMin.allowed) {
      throw new ProspeoClientError('Prospeo per-minute rate limit reached.', {
        code: 'RATE_LIMITED',
        status: 429,
        retryable: true,
        retryAfterSeconds: Math.max(1, Math.ceil(perMin.resetInMs / 1000)),
      });
    }

    this.lastRequestAtMs = Date.now();
  }

  private mapErrorResponse(
    status: number,
    payload: unknown,
    headers: Headers,
  ): ProspeoClientError {
    const parsedErr = ProspeoErrorResponseSchema.safeParse(payload);
    const providerCode = parsedErr.success ? parsedErr.data.error_code ?? null : null;
    const providerMsg = parsedErr.success ? parsedErr.data.message ?? null : null;
    const filterErr =
      parsedErr.success && parsedErr.data.filter_error !== undefined
        ? typeof parsedErr.data.filter_error === 'string'
          ? parsedErr.data.filter_error
          : JSON.stringify(parsedErr.data.filter_error)
        : null;
    const retryAfterSeconds = parseRetryAfterSeconds(headers);

    if (providerCode === 'INVALID_API_KEY' || status === 401) {
      return new ProspeoClientError('Prospeo API authentication failed.', {
        code: 'INVALID_API_KEY',
        status: 401,
        providerErrorCode: providerCode,
      });
    }
    if (providerCode === 'INSUFFICIENT_CREDITS' || status === 402 || status === 403) {
      return new ProspeoClientError('Prospeo account has insufficient credits or permission.', {
        code: 'INSUFFICIENT_CREDITS',
        status: 403,
        providerErrorCode: providerCode,
      });
    }
    if (providerCode === 'NO_MATCH') {
      return new ProspeoClientError('Prospeo did not find a matching verified contact.', {
        code: 'NO_MATCH',
        status: 404,
        providerErrorCode: providerCode,
      });
    }
    if (providerCode === 'PLAN_REQUIRED') {
      const detail = filterErr || providerMsg || 'A filter requires a higher Prospeo plan.';
      return new ProspeoClientError(`Prospeo plan restriction: ${detail}`, {
        code: 'PLAN_REQUIRED',
        status: 400,
        providerErrorCode: providerCode,
      });
    }
    if (providerCode === 'INVALID_FILTERS') {
      const detail = filterErr || providerMsg || 'Invalid Prospeo search filters.';
      return new ProspeoClientError(`Prospeo filter error: ${detail}`, {
        code: 'INVALID_FILTERS',
        status: 400,
        providerErrorCode: providerCode,
      });
    }
    if (providerCode === 'INVALID_DATAPOINTS') {
      return new ProspeoClientError('Prospeo rejected the lookup parameters.', {
        code: 'INVALID_DATAPOINTS',
        status: 400,
        providerErrorCode: providerCode,
      });
    }
    if (status === 429 || providerCode === 'RATE_LIMITED') {
      const minuteReset = parseOptionalIntHeader(headers, 'x-minute-reset-seconds');
      return new ProspeoClientError('Prospeo rate limit exceeded.', {
        code: 'RATE_LIMITED',
        status: 429,
        retryable: true,
        retryAfterSeconds: retryAfterSeconds ?? minuteReset ?? 5,
        providerErrorCode: providerCode,
      });
    }

    const detailSuffix = [providerCode, providerMsg, filterErr].filter(Boolean).join(' — ');
    const retryable = status >= 500 || status === 408;
    return new ProspeoClientError(
      detailSuffix
        ? `Prospeo request failed with HTTP ${status}: ${detailSuffix}`
        : `Prospeo request failed with HTTP ${status}.`,
      {
        code: 'UPSTREAM_ERROR',
        status: status >= 500 ? 502 : status,
        retryable,
        retryAfterSeconds,
        providerErrorCode: providerCode,
      },
    );
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<{ payload: T; headers: Headers }> {
    const apiKey = this.assertReady();
    const endpointKey = path.replace(/[^a-z0-9_-]/gi, '');
    const url = `${this.baseUrl}${path}`;

    let lastError: ProspeoClientError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new ProspeoClientError('Prospeo request aborted.', {
          code: 'TIMEOUT',
          status: 499,
        });
      }

      try {
        await this.enforceRateLimits(endpointKey);

        const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
        const combinedSignal = signal
          ? AbortSignal.any([signal, timeoutSignal])
          : timeoutSignal;

        const response = await this.fetchFn(url, {
          method,
          headers: {
            'X-KEY': apiKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: combinedSignal,
          cache: 'no-store',
        });

        let parsedBody: unknown = null;
        try {
          parsedBody = await response.json();
        } catch {
          parsedBody = null;
        }

        const isErrorPayload =
          parsedBody &&
          typeof parsedBody === 'object' &&
          (parsedBody as Record<string, unknown>).error === true;

        if (!response.ok || isErrorPayload) {
          const err = this.mapErrorResponse(
            response.ok ? 400 : response.status,
            parsedBody,
            response.headers,
          );
          lastError = err;
          if (err.retryable && attempt < this.maxRetries) {
            const backoffMs = err.retryAfterSeconds
              ? Math.min(err.retryAfterSeconds * 1000, 15_000)
              : Math.min(this.retryBaseDelayMs * 2 ** attempt, 10_000);
            this.log('warn', 'Prospeo transient error, retrying', {
              path,
              attempt: attempt + 1,
              status: err.status,
              code: err.code,
              backoffMs,
            });
            await this.sleepFn(backoffMs);
            continue;
          }
          throw err;
        }

        return { payload: parsedBody as T, headers: response.headers };
      } catch (err) {
        if (err instanceof ProspeoClientError) {
          if (err.retryable && attempt < this.maxRetries && err.code === 'RATE_LIMITED') {
            const backoffMs = err.retryAfterSeconds
              ? Math.min(err.retryAfterSeconds * 1000, 15_000)
              : Math.min(this.retryBaseDelayMs * 2 ** attempt, 10_000);
            await this.sleepFn(backoffMs);
            lastError = err;
            continue;
          }
          throw err;
        }

        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        const normalized = new ProspeoClientError(
          isTimeout ? 'Prospeo API request timed out.' : 'Network error calling Prospeo API.',
          {
            code: isTimeout ? 'TIMEOUT' : 'UPSTREAM_ERROR',
            status: isTimeout ? 504 : 502,
            retryable: true,
          },
        );
        lastError = normalized;
        if (attempt < this.maxRetries) {
          const backoffMs = Math.min(this.retryBaseDelayMs * 2 ** attempt, 10_000);
          await this.sleepFn(backoffMs);
          continue;
        }
        throw normalized;
      }
    }

    throw (
      lastError ??
      new ProspeoClientError('Prospeo request failed after retries.', {
        code: 'UPSTREAM_ERROR',
        status: 502,
      })
    );
  }

  /**
   * Free endpoint (0 credits): retrieves current plan, remaining/used credits, and renewal schedule.
   */
  async getAccountInformation(signal?: AbortSignal): Promise<ProspeoAccountInfo> {
    const { payload } = await this.requestJson<unknown>('GET', '/account-information', undefined, signal);
    const parsed = ProspeoAccountInformationResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ProspeoClientError('Invalid account information payload from Prospeo.', {
        code: 'INVALID_RESPONSE',
        status: 502,
      });
    }

    const r = parsed.data.response;
    this.log('info', 'Prospeo account information fetched', {
      plan: r.current_plan,
      remainingCredits: r.remaining_credits,
      usedCredits: r.used_credits,
    });

    return {
      currentPlan: r.current_plan,
      currentTeamMembers: r.current_team_members,
      remainingCredits: r.remaining_credits,
      usedCredits: r.used_credits,
      nextQuotaRenewalDays: r.next_quota_renewal_days ?? null,
      nextQuotaRenewalDate: r.next_quota_renewal_date ?? null,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Search Prospeo person index (page 1 default, 25 results max per page).
   * Returns profiles with person_id; does not reveal emails directly.
   */
  async searchPerson(
    rawRequest: ProspeoSearchPersonRequest,
    signal?: AbortSignal,
  ): Promise<ProspeoSearchPersonResult> {
    const validatedReq = ProspeoSearchPersonRequestSchema.parse(rawRequest);
    const { payload, headers } = await this.requestJson<unknown>(
      'POST',
      '/search-person',
      validatedReq,
      signal,
    );
    const parsed = ProspeoSearchPersonResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ProspeoClientError('Invalid search-person payload from Prospeo.', {
        code: 'INVALID_RESPONSE',
        status: 502,
      });
    }

    const pagination = parsed.data.pagination;
    return {
      free: Boolean(parsed.data.free),
      results: parsed.data.results.map((item) => ({
        person: item.person,
        company: item.company ?? null,
      })),
      pagination: {
        currentPage: pagination?.current_page ?? validatedReq.page,
        perPage: pagination?.per_page ?? 25,
        totalPage: pagination?.total_page ?? 0,
        totalCount: pagination?.total_count ?? parsed.data.results.length,
      },
      rateLimits: parseProspeoRateLimitHeaders(headers),
    };
  }

  /**
   * Enrich a specific person profile to reveal verified work email.
   * Mobile enrichment is forced off unless explicitly configured.
   */
  async enrichPerson(
    rawRequest: ProspeoEnrichPersonRequest,
    signal?: AbortSignal,
  ): Promise<ProspeoEnrichPersonResult> {
    const validatedReq = ProspeoEnrichPersonRequestSchema.parse({
      only_verified_email: rawRequest.only_verified_email ?? this.config.onlyVerifiedEmail,
      enrich_mobile: this.config.enrichMobile ? Boolean(rawRequest.enrich_mobile) : false,
      only_verified_mobile: false,
      data: rawRequest.data,
    });

    const { payload, headers } = await this.requestJson<unknown>(
      'POST',
      '/enrich-person',
      validatedReq,
      signal,
    );
    const parsed = ProspeoEnrichPersonResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ProspeoClientError('Invalid enrich-person payload from Prospeo.', {
        code: 'INVALID_RESPONSE',
        status: 502,
      });
    }

    return {
      freeEnrichment: Boolean(parsed.data.free_enrichment),
      person: parsed.data.person ?? null,
      company: parsed.data.company ?? null,
      rateLimits: parseProspeoRateLimitHeaders(headers),
    };
  }
}
