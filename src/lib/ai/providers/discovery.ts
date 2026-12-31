import type { AuthType, CredentialInput, ModelCost, ModelEntry, ProviderDefinition } from './types';
import { getProvider, registryAuthHeaders } from './registry';
import { filterByCapability, getCatalogModels } from './catalog';
import {
  SafeHttpAgent,
  SafeHttpsAgent,
  SSRFError,
  createSafeAgent,
  type DnsLookupFn,
} from '../ssrf-guard';
import { createSsrfSafeFetch } from '../ssrf-fetch-adapter';
import { ProviderError, redactSensitiveText } from '../provider-client';
import catalogSnapshot from './catalog.generated.json';

export interface DiscoveryError {
  code: string;
  message: string;
  status?: number;
  blocked?: boolean;
  retryable?: boolean;
}

export interface ProviderDiscoverySuccess {
  ok: true;
  providerId: string;
  models: ModelEntry[];
  endpoint: string;
  discoveredAt: string;
  error?: undefined;
}

export interface ProviderDiscoveryFailure {
  ok: false;
  providerId: string;
  error: DiscoveryError;
  models: ModelEntry[];
  endpoint?: string;
  discoveredAt: string;
}

export type ProviderDiscoveryResult = ProviderDiscoverySuccess | ProviderDiscoveryFailure;

export type CredentialLike = Partial<CredentialInput> & {
  api_key?: string;
  access_token?: string;
  auth_type?: string;
};

export interface DiscoverProviderModelsInput {
  providerId: string;
  credential?: CredentialLike | null;
  baseUrl?: string | null;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  dnsLookup?: DnsLookupFn;
}

export type ModelAccessibilityState = 'unknown' | 'verified' | 'verified_denied';

export interface ModelAccessRecordLike {
  accessibility?: string | null;
  accessibility_source?: string | null;
  accessibilitySource?: string | null;
  verified_at?: string | null;
  verifiedAt?: string | null;
}

export type ModelEntryWithAccessibility = ModelEntry & {
  accessibility: ModelAccessibilityState;
  accessibilitySource: string | null;
  verifiedAt: string | null;
};

export interface ModelFilterOptions {
  query?: string | null;
  q?: string | null;
  freeOnly?: boolean;
  free?: boolean | string | null;
  capability?: string | null;
}

interface CatalogSnapshotMeta {
  source?: string;
  fetchedAt?: string;
}

const snapshotMeta = catalogSnapshot as unknown as CatalogSnapshotMeta;

const EMPTY_COST = (): ModelCost => ({
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
});

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeCost(raw: unknown): ModelCost {
  if (!raw || typeof raw !== 'object') return EMPTY_COST();
  const value = raw as Record<string, unknown>;
  return {
    input: parsePrice(value.input ?? value.prompt),
    output: parsePrice(value.output ?? value.completion),
    cacheRead: parsePrice(value.cacheRead ?? value.cache_read ?? value.input_cache_read),
    cacheWrite: parsePrice(value.cacheWrite ?? value.cache_write),
  };
}

function hasKnownCost(cost: ModelCost | null | undefined): boolean {
  if (!cost) return false;
  return (
    cost.input !== null ||
    cost.output !== null ||
    cost.cacheRead !== null ||
    cost.cacheWrite !== null
  );
}

function stripChatCompletions(url: string): string {
  return url.replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/i, '');
}

function joinUrl(base: string, path: string): string {
  const normalizedBase = base.replace(/\/+$/i, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

function normalizeString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function buildBaseModel(
  providerId: string,
  modelId: string,
  input: {
    name?: string;
    description?: string;
    free?: boolean;
    toolCall?: boolean;
    reasoning?: boolean;
    attachment?: boolean;
    vision?: boolean;
    structuredOutput?: boolean;
    contextLimit?: number | null;
    outputLimit?: number | null;
    inputModalities?: string[];
    cost?: ModelCost;
  } = {},
): ModelEntry {
  const entry: ModelEntry = {
    providerId,
    modelId,
    name: input.name || modelId,
    free: input.free === true,
    freeEligible: input.free === true,
    catalogAvailable: false,
    toolCall: input.toolCall === true,
    reasoning: input.reasoning === true,
    attachment: input.attachment === true,
    vision: input.vision === true,
    structuredOutput: input.structuredOutput === true,
    contextLimit: input.contextLimit ?? null,
    outputLimit: input.outputLimit ?? null,
    inputModalities: input.inputModalities ? [...input.inputModalities] : [],
    cost: input.cost ? { ...input.cost } : EMPTY_COST(),
    source: 'discovered',
  };
  if (input.description) entry.description = input.description;
  return entry;
}

function extractApiItems(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.models)) return record.models;
  if (record.data && typeof record.data === 'object') {
    const nested = record.data as Record<string, unknown>;
    if (Array.isArray(nested.models)) return nested.models;
    if (Array.isArray(nested.data)) return nested.data;
  }
  if (record.result && typeof record.result === 'object') {
    const nested = record.result as Record<string, unknown>;
    if (Array.isArray(nested.data)) return nested.data;
    if (Array.isArray(nested.models)) return nested.models;
  }
  return null;
}

function parseApiModelItem(
  providerId: string,
  item: unknown,
  local: boolean,
): ModelEntry | null {
  if (typeof item === 'string') {
    const id = item.trim();
    if (!id) return null;
    const free = local || /:free$/i.test(id);
    return buildBaseModel(providerId, id, { name: id, free });
  }
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;

  const rawId =
    normalizeString(record.id) ??
    normalizeString(record.modelId) ??
    normalizeString(record.model_id) ??
    normalizeString(record.model) ??
    normalizeString(record.name);
  if (!rawId) return null;
  const modelId = rawId;

  const rawName = normalizeString(record.name);
  const name = rawName || modelId;
  const description = normalizeString(record.description);

  let cost = EMPTY_COST();
  if (record.pricing && typeof record.pricing === 'object') {
    const pricing = record.pricing as Record<string, unknown>;
    cost = {
      input: parsePrice(pricing.prompt ?? pricing.input),
      output: parsePrice(pricing.completion ?? pricing.output),
      cacheRead: parsePrice(
        pricing.cache_read ?? pricing.cacheRead ?? pricing.input_cache_read,
      ),
      cacheWrite: parsePrice(pricing.cache_write ?? pricing.cacheWrite),
    };
  } else if (record.cost && typeof record.cost === 'object') {
    cost = normalizeCost(record.cost);
  }

  const zeroPriced =
    cost.input !== null &&
    cost.output !== null &&
    cost.input === 0 &&
    cost.output === 0;
  const free =
    local ||
    zeroPriced ||
    /:free$/i.test(modelId) ||
    record.is_free === true ||
    record.unbilled === true;

  let contextLimit: number | null = null;
  const contextCandidate = record.context_length ?? record.contextLimit;
  if (typeof contextCandidate === 'number' && Number.isFinite(contextCandidate)) {
    contextLimit = contextCandidate;
  } else if (record.top_provider && typeof record.top_provider === 'object') {
    const top = record.top_provider as Record<string, unknown>;
    if (typeof top.context_length === 'number' && Number.isFinite(top.context_length)) {
      contextLimit = top.context_length;
    }
  }

  let outputLimit: number | null = null;
  if (record.top_provider && typeof record.top_provider === 'object') {
    const top = record.top_provider as Record<string, unknown>;
    if (
      typeof top.max_completion_tokens === 'number' &&
      Number.isFinite(top.max_completion_tokens)
    ) {
      outputLimit = top.max_completion_tokens;
    }
  }

  let inputModalities: string[] = [];
  if (record.architecture && typeof record.architecture === 'object') {
    const architecture = record.architecture as Record<string, unknown>;
    inputModalities = readStringArray(
      architecture.input_modalities ?? architecture.inputModalities,
    );
  }
  if (inputModalities.length === 0) {
    inputModalities = readStringArray(record.inputModalities ?? record.input_modalities);
  }

  return buildBaseModel(providerId, modelId, {
    name,
    description,
    free,
    contextLimit,
    outputLimit,
    inputModalities,
    cost,
  });
}

function normalizeStoredEntry(providerId: string, raw: unknown): ModelEntry | null {
  if (typeof raw === 'string') {
    const id = raw.trim();
    if (!id) return null;
    return buildBaseModel(providerId, id, { name: id, free: /:free$/i.test(id) });
  }
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const modelId =
    normalizeString(record.modelId) ??
    normalizeString(record.model_id) ??
    normalizeString(record.id) ??
    normalizeString(record.name);
  if (!modelId) return null;

  const name = normalizeString(record.name) ?? modelId;
  const description = normalizeString(record.description);
  const free =
    record.free === true ||
    record.freeEligible === true ||
    /:free$/i.test(modelId);
  const cost = normalizeCost(record.cost);

  return buildBaseModel(providerId, modelId, {
    name,
    description,
    free,
    toolCall: record.toolCall === true || record.tool_call === true,
    reasoning: record.reasoning === true,
    attachment: record.attachment === true,
    vision: record.vision === true,
    structuredOutput:
      record.structuredOutput === true || record.structured_output === true,
    contextLimit: toFiniteNumber(record.contextLimit ?? record.context_limit),
    outputLimit: toFiniteNumber(record.outputLimit ?? record.output_limit),
    inputModalities: readStringArray(record.inputModalities ?? record.input_modalities),
    cost,
  });
}

function mergeEntriesWithCatalog(providerId: string, entries: ModelEntry[]): ModelEntry[] {
  if (entries.length === 0) return [];
  const catalog = getCatalogModels(providerId);
  const catalogById = new Map(catalog.map((model) => [model.modelId, model]));
  return entries.map((entry) => {
    const catalogEntry = catalogById.get(entry.modelId);
    if (!catalogEntry) {
      return { ...entry, providerId, source: 'discovered' };
    }
    const cost =
      hasKnownCost(catalogEntry.cost) || !hasKnownCost(entry.cost)
        ? { ...catalogEntry.cost }
        : { ...entry.cost };
    const name =
      entry.name && entry.name !== entry.modelId
        ? entry.name
        : catalogEntry.name || entry.name;
    const merged: ModelEntry = {
      ...entry,
      providerId,
      modelId: entry.modelId,
      name,
      free: entry.free || catalogEntry.free,
      freeEligible: entry.freeEligible || catalogEntry.freeEligible,
      catalogAvailable: true,
      toolCall: catalogEntry.toolCall,
      reasoning: catalogEntry.reasoning,
      attachment: catalogEntry.attachment,
      vision: catalogEntry.vision,
      structuredOutput: catalogEntry.structuredOutput,
      contextLimit: catalogEntry.contextLimit ?? entry.contextLimit,
      outputLimit: catalogEntry.outputLimit ?? entry.outputLimit,
      inputModalities:
        catalogEntry.inputModalities.length > 0
          ? [...catalogEntry.inputModalities]
          : [...entry.inputModalities],
      cost,
      source: 'discovered',
    };
    const description = entry.description || catalogEntry.description;
    if (description) merged.description = description;
    else delete merged.description;
    return merged;
  });
}

/**
 * Merges bundled catalog flags/capabilities into discovered or stored model entries.
 * Discovered entries always keep source "discovered".
 */
export function mergeDiscoveredModels(providerId: string, discovered: unknown[]): ModelEntry[] {
  if (!Array.isArray(discovered)) return [];
  const entries: ModelEntry[] = [];
  const seen = new Set<string>();
  for (const raw of discovered) {
    const entry = normalizeStoredEntry(providerId, raw);
    if (!entry || seen.has(entry.modelId)) continue;
    seen.add(entry.modelId);
    entries.push(entry);
  }
  return mergeEntriesWithCatalog(providerId, entries);
}

/** Deduplicates model lists while preserving order. Later lists win for duplicate IDs. */
export function mergeModelLists(...lists: ModelEntry[][]): ModelEntry[] {
  const byId = new Map<string, ModelEntry>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const model of list) {
      if (!model?.modelId) continue;
      byId.set(model.modelId, model);
    }
  }
  return [...byId.values()];
}

export function isFreeModelEntry(model: ModelEntry): boolean {
  return (
    model.freeEligible === true ||
    model.free === true ||
    (model.cost.input === 0 && model.cost.output === 0)
  );
}

/** Filters model entries by query, free-only, and capability. */
export function filterModelEntries<T extends ModelEntry>(
  models: T[],
  options: ModelFilterOptions = {},
): T[] {
  let results = models.slice();
  const freeOnly =
    options.freeOnly === true ||
    options.free === true ||
    options.free === '1' ||
    options.free === 'true';
  if (freeOnly) {
    results = results.filter((model): model is T => isFreeModelEntry(model));
  }
  if (typeof options.capability === 'string' && options.capability.trim()) {
    results = filterByCapability(results, options.capability.trim()) as T[];
  }
  const query = (options.query ?? options.q ?? '').trim().toLowerCase();
  if (query) {
    results = results.filter(
      (model) =>
        model.modelId.toLowerCase().includes(query) || model.name.toLowerCase().includes(query),
    );
  }
  return results;
}

/** Adds per-user accessibility state to model entries. */
export function mergeModelAccessibility(
  models: ModelEntry[],
  accessMap: Map<string, ModelAccessRecordLike> | null | undefined,
): ModelEntryWithAccessibility[] {
  return models.map((model) => {
    const record = accessMap?.get?.(model.modelId) ?? null;
    const rawAccessibility = record?.accessibility;
    const accessibility: ModelAccessibilityState =
      rawAccessibility === 'verified' || rawAccessibility === 'verified_denied'
        ? rawAccessibility
        : 'unknown';
    const accessibilitySource =
      typeof record?.accessibility_source === 'string'
        ? record.accessibility_source
        : typeof record?.accessibilitySource === 'string'
          ? record.accessibilitySource
          : null;
    const verifiedRaw: unknown = record?.verified_at ?? record?.verifiedAt ?? null;
    const verifiedAt =
      typeof verifiedRaw === 'string'
        ? verifiedRaw
        : verifiedRaw instanceof Date
          ? verifiedRaw.toISOString()
          : null;
    return {
      ...model,
      accessibility,
      accessibilitySource,
      verifiedAt,
    };
  });
}

export function getCatalogMetadata(): { source: 'models.dev'; fetchedAt: string } {
  return {
    source: 'models.dev',
    fetchedAt:
      typeof snapshotMeta.fetchedAt === 'string' && snapshotMeta.fetchedAt
        ? snapshotMeta.fetchedAt
        : new Date(0).toISOString(),
  };
}

function normalizeCredential(
  definition: ProviderDefinition,
  credential: CredentialLike | null | undefined,
): CredentialInput {
  const record = (credential ?? {}) as CredentialLike & Record<string, unknown>;
  const apiKey = normalizeString(record.apiKey) ?? normalizeString(record.api_key);
  const accessToken =
    normalizeString(record.accessToken) ?? normalizeString(record.access_token);
  const rawAuthType = normalizeString(record.authType) ?? normalizeString(record.auth_type);
  const authType: AuthType =
    rawAuthType && ['api_key', 'oauth_pkce', 'service_account', 'entra_id', 'aws_sigv4', 'none'].includes(rawAuthType)
      ? (rawAuthType as AuthType)
      : apiKey || accessToken
        ? 'api_key'
        : definition.authTypes.includes('none')
          ? 'none'
          : 'api_key';
  const headers: Record<string, string> = {};
  if (record.headers && typeof record.headers === 'object') {
    for (const [name, value] of Object.entries(record.headers)) {
      if (typeof value === 'string') headers[name] = value;
    }
  }
  return {
    authType,
    ...(apiKey ? { apiKey } : {}),
    ...(accessToken ? { accessToken } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(normalizeString(record.organization)
      ? { organization: normalizeString(record.organization) }
      : {}),
    ...(normalizeString(record.project) ? { project: normalizeString(record.project) } : {}),
  };
}

function buildDiscoveryHeaders(
  definition: ProviderDefinition,
  credential: CredentialLike | null | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(definition.defaultHeaders ?? {})) {
    if (typeof value === 'string') headers[name] = value;
  }
  const normalized = normalizeCredential(definition, credential);
  Object.assign(headers, registryAuthHeaders(definition, normalized));
  headers.Accept = 'application/json';
  if (definition.id === 'anthropic' && !headers['anthropic-version']) {
    headers['anthropic-version'] = '2023-06-01';
  }
  return headers;
}

function createTimeoutSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeout]);
  }
  return signal;
}

function failureResult(
  providerId: string,
  discoveredAt: string,
  code: string,
  message: string,
  extra: Omit<DiscoveryError, 'code' | 'message'> = {},
  endpoint?: string,
): ProviderDiscoveryFailure {
  return {
    ok: false,
    providerId,
    error: {
      code,
      message: redactSensitiveText(message),
      ...extra,
    },
    models: [],
    ...(endpoint ? { endpoint } : {}),
    discoveredAt,
  };
}

/**
 * Discovers live models from a provider's models endpoint using SSRF-safe fetch.
 * Local providers are refused unless AI_ALLOW_LOCAL_ENDPOINTS=1 and the target is
 * a loopback host on Ollama/LM Studio ports (11434 or 1234).
 */
export async function discoverProviderModels(
  input: DiscoverProviderModelsInput,
): Promise<ProviderDiscoveryResult> {
  const providerId = normalizeString(input?.providerId) ?? '';
  const discoveredAt = new Date().toISOString();

  const definition = providerId ? getProvider(providerId) : undefined;
  if (!definition) {
    return failureResult(
      providerId,
      discoveredAt,
      'UNKNOWN_PROVIDER',
      `Unknown AI provider: ${providerId || '(missing)'}`,
    );
  }

  const rawBase = normalizeString(input.baseUrl) || definition.defaultBaseUrl.trim();
  if (!rawBase) {
    return failureResult(
      providerId,
      discoveredAt,
      'BASE_URL_REQUIRED',
      `${definition.name} requires a base URL for model discovery.`,
    );
  }

  const isLocalProvider =
    definition.isLocal || providerId === 'ollama' || providerId === 'lmstudio';
  let endpoint = '';
  let safeFetch: typeof fetch;

  if (isLocalProvider) {
    if (process.env.AI_ALLOW_LOCAL_ENDPOINTS !== '1') {
      return failureResult(
        providerId,
        discoveredAt,
        'LOCAL_ENDPOINTS_DISABLED',
        'Local provider endpoints are disabled. Set AI_ALLOW_LOCAL_ENDPOINTS=1 to enable loopback model discovery.',
        { blocked: true },
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      return failureResult(
        providerId,
        discoveredAt,
        'INVALID_URL',
        `Invalid base URL for ${definition.name}.`,
      );
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === 'https:'
        ? 443
        : 80;
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !isLoopback ||
      (port !== 11434 && port !== 1234)
    ) {
      return failureResult(
        providerId,
        discoveredAt,
        'LOCAL_ENDPOINT_NOT_ALLOWED',
        'Local provider URLs must use a loopback host on an allowed Ollama or LM Studio port.',
        { blocked: true },
      );
    }

    endpoint =
      providerId === 'ollama'
        ? new URL('/api/tags', parsed.origin).toString()
        : joinUrl(stripChatCompletions(parsed.toString()), '/models');

    const targetIp = host === '::1' ? '::1' : '127.0.0.1';
    const agent =
      parsed.protocol === 'https:'
        ? new SafeHttpsAgent(targetIp, host, port)
        : new SafeHttpAgent(targetIp, port);
    safeFetch = createSsrfSafeFetch(
      {
        agent,
        validatedUrl: endpoint,
        targetIp,
        hostname: host,
        port,
        protocol: parsed.protocol as 'http:' | 'https:',
        redirect: 'error',
      },
      input.fetchFn,
    );
  } else {
    const cleanBase = stripChatCompletions(rawBase);
    endpoint = joinUrl(cleanBase, '/models');
    try {
      const safeAgent = await createSafeAgent(endpoint, {
        allowCustom: true,
        dnsLookup: input.dnsLookup,
      });
      safeFetch = createSsrfSafeFetch(safeAgent, input.fetchFn);
    } catch (error) {
      if (error instanceof SSRFError) {
        return failureResult(
          providerId,
          discoveredAt,
          error.code || 'SSRF_BLOCKED',
          error.message,
          { blocked: true },
          endpoint,
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      return failureResult(
        providerId,
        discoveredAt,
        'NETWORK_ERROR',
        `Provider model discovery failed: ${message}`,
        { retryable: true },
        endpoint,
      );
    }
  }

  const headers = buildDiscoveryHeaders(definition, input.credential);
  const timeoutMs =
    typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : 8000;
  const signal = createTimeoutSignal(timeoutMs, input.signal);

  let response: Response;
  try {
    response = await safeFetch(endpoint, {
      method: 'GET',
      headers,
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.code === 'TIMEOUT') {
        return failureResult(
          providerId,
          discoveredAt,
          'TIMEOUT',
          'Provider model discovery timed out.',
          { retryable: true },
          endpoint,
        );
      }
      if (error.code === 'REDIRECT_BLOCKED') {
        return failureResult(
          providerId,
          discoveredAt,
          'SSRF_BLOCKED',
          'Provider model discovery attempted a redirect.',
          { blocked: true },
          endpoint,
        );
      }
      return failureResult(
        providerId,
        discoveredAt,
        error.code === 'HTML_RESPONSE' ? 'INVALID_RESPONSE' : 'NETWORK_ERROR',
        error.message,
        { retryable: true },
        endpoint,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    const isTimeout = /abort|timeout/i.test(message);
    return failureResult(
      providerId,
      discoveredAt,
      isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      isTimeout ? 'Provider model discovery timed out.' : `Provider model discovery failed: ${message}`,
      { retryable: true },
      endpoint,
    );
  }

  if (!response.ok) {
    return failureResult(
      providerId,
      discoveredAt,
      'HTTP_ERROR',
      `Provider model discovery failed (HTTP ${response.status}).`,
      {
        status: response.status,
        retryable: response.status === 429 || response.status >= 500,
      },
      endpoint,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return failureResult(
      providerId,
      discoveredAt,
      'INVALID_RESPONSE',
      'Provider returned an invalid model list response.',
      {},
      endpoint,
    );
  }

  const items = extractApiItems(body);
  if (!items) {
    return failureResult(
      providerId,
      discoveredAt,
      'INVALID_RESPONSE',
      'Provider returned an unexpected model list response.',
      {},
      endpoint,
    );
  }

  const entries: ModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const entry = parseApiModelItem(providerId, item, isLocalProvider);
    if (!entry || seen.has(entry.modelId)) continue;
    seen.add(entry.modelId);
    entries.push(entry);
  }

  if (items.length > 0 && entries.length === 0) {
    return failureResult(
      providerId,
      discoveredAt,
      'INVALID_RESPONSE',
      'Provider returned no usable model entries.',
      {},
      endpoint,
    );
  }

  const models = mergeEntriesWithCatalog(providerId, entries);
  return {
    ok: true,
    providerId,
    models,
    endpoint,
    discoveredAt,
  };
}

export interface VerifyModelAvailabilityResult {
  ok: boolean;
  available: boolean;
  providerId: string;
  modelId: string;
  endpoint?: string;
  checkedAt: string;
  error?: DiscoveryError;
}

/**
 * Verifies whether a specific model ID is currently exposed by the configured
 * provider's models endpoint. Never switches providers or exposes credentials.
 */
export async function verifyProviderModelAvailability(
  input: DiscoverProviderModelsInput & { modelId: string },
): Promise<VerifyModelAvailabilityResult> {
  const modelId = normalizeString(input?.modelId) ?? '';
  const providerId = normalizeString(input?.providerId) ?? '';
  const checkedAt = new Date().toISOString();

  if (!modelId) {
    return {
      ok: false,
      available: false,
      providerId,
      modelId: '',
      checkedAt,
      error: {
        code: 'MODEL_REQUIRED',
        message: 'A model ID is required to verify availability.',
      },
    };
  }

  const discovery = await discoverProviderModels(input);
  if (!discovery.ok) {
    return {
      ok: false,
      available: false,
      providerId: discovery.providerId,
      modelId,
      endpoint: discovery.endpoint,
      checkedAt: discovery.discoveredAt,
      error: discovery.error,
    };
  }

  const available = discovery.models.some((entry) => entry.modelId === modelId);
  return {
    ok: true,
    available,
    providerId: discovery.providerId,
    modelId,
    endpoint: discovery.endpoint,
    checkedAt: discovery.discoveredAt,
  };
}
