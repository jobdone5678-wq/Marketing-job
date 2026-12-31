import { getCatalogModels } from './catalog';
import { detectProviderFromLegacy, getProvider } from './registry';
import { loadCustomProviderRow } from './route-helpers';
import {
  decryptProviderCredentialSecret,
  getFallbackPolicy,
  getProviderCredential,
  getProviderSettings,
  getTaskOverrides,
  isMissingTableError,
  type AiFallbackPolicy,
  type AiProviderCredential,
  type AiProviderSettings,
} from './store';
import type {
  AuthType,
  CapabilityType,
  ModelEntry,
  ProviderApiStyle,
  ProviderDefinition,
  ProviderId,
} from './types';
import {
  getUserAiProviderConfig,
  getUserAiProviderSecret,
  type UserAiProviderConfig,
} from '../ai-provider-data';
import { decryptSecret } from '../encryption';
import { resolveDefaultServerAiConfig } from '../server-ai-config';
import { createSafeAgent, SSRFError, type DnsLookupFn, type SafeAgentResult } from '../ssrf-guard';

export type TaskType =
  | 'autofill_plan'
  | 'autofill_choose'
  | 'generate_answer'
  | 'cover_letter'
  | 'resume_extract'
  | 'ocr_extract'
  | 'relevance_rank'
  | 'embeddings';

export type ProviderSelectionSource =
  | 'task_override'
  | 'provider_settings'
  | 'legacy_config'
  | 'server_default'
  | 'fallback_chain';

export type ProviderResolutionErrorCode =
  | 'EMBEDDING_SEPARATE_PROFILE'
  | 'SSRF_BLOCKED'
  | 'LOCAL_ENDPOINT_BLOCKED'
  | 'UNKNOWN_PROVIDER'
  | 'MODEL_REQUIRED'
  | 'CAPABILITY_UNSUPPORTED'
  | 'BASE_URL_REQUIRED'
  | 'AUTH_FAILED'
  | 'AI_CONFIG_MISMATCH'
  | 'AI_NOT_CONFIGURED'
  | 'CONFIG_UNAVAILABLE'
  | 'INVALID_CONFIG'
  | 'FALLBACK_CONSENT_REQUIRED';

export class ProviderResolutionError extends Error {
  readonly code: ProviderResolutionErrorCode;
  readonly status: number;
  readonly source?: ProviderSelectionSource;

  constructor(
    message: string,
    code: ProviderResolutionErrorCode,
    status = 400,
    source?: ProviderSelectionSource,
  ) {
    super(message);
    this.name = 'ProviderResolutionError';
    this.code = code;
    this.status = status;
    this.source = source;
  }
}

export interface ResolvedProviderEndpoint {
  providerId: ProviderId;
  modelId: string;
  baseUrl: string;
  apiKey?: string;
  authType: AuthType;
  apiStyle: ProviderApiStyle;
  headers: Record<string, string>;
  organization?: string;
  project?: string;
  credentialId?: string | null;
  isLocal: boolean;
  localEndpointAllowed: boolean;
  validatedUrl?: string;
  safeAgent?: SafeAgentResult;
  agent?: unknown;
  source?: ProviderSelectionSource;
  model?: ModelEntry | null;
}

export interface ResolvedProviderSelection extends ResolvedProviderEndpoint {
  task: TaskType;
  capability: CapabilityType;
  source: ProviderSelectionSource;
  fallbackPolicy: AiFallbackPolicy | null;
  fallbackChain: ResolvedProviderEndpoint[];
  model: ModelEntry | null;
}

export interface ResolveProviderSelectionInput {
  userId: string;
  task: TaskType;
  capability?: CapabilityType;
  db?: unknown;
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  signal?: AbortSignal;
  /** Optional pre-loaded legacy config (used by the orchestrator to avoid an extra read). */
  legacyConfig?: UserAiProviderConfig | null;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const LOCAL_PORTS = new Set([11434, 1234]);
const AUTH_TYPES: ReadonlySet<string> = new Set([
  'api_key',
  'oauth_pkce',
  'service_account',
  'entra_id',
  'aws_sigv4',
  'none',
]);

interface CredentialInfo {
  apiKey?: string;
  authType?: AuthType;
  headers: Record<string, string>;
  organization?: string;
  project?: string;
  baseUrl?: string;
  credentialId?: string | null;
}

interface EndpointValidation {
  baseUrl: string;
  validatedUrl: string;
  safeAgent?: SafeAgentResult;
  agent?: unknown;
  isLocal: boolean;
  localEndpointAllowed: boolean;
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeAuthType(value: unknown): AuthType | undefined {
  const raw = asString(value);
  if (!raw) return undefined;
  return AUTH_TYPES.has(raw) ? (raw as AuthType) : undefined;
}

function normalizeHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  const source = value && typeof value === 'object' ? value : undefined;
  if (!source) return headers;
  const maybeWrapped =
    'headers' in source && (source as { headers?: unknown }).headers
      ? (source as { headers?: Record<string, unknown> }).headers
      : (source as Record<string, unknown>);
  if (!maybeWrapped || typeof maybeWrapped !== 'object') return headers;
  for (const [name, raw] of Object.entries(maybeWrapped)) {
    if (typeof raw === 'string') headers[name] = raw;
  }
  return headers;
}

function readMetadata(record: AiProviderCredential | null | undefined): {
  headers: Record<string, string>;
  organization?: string;
  project?: string;
  baseUrl?: string;
} {
  const meta =
    record?.non_secret_metadata && typeof record.non_secret_metadata === 'object'
      ? (record.non_secret_metadata as Record<string, unknown>)
      : {};
  const baseUrl =
    asString(meta.base_url) ??
    asString(meta.baseUrl) ??
    asString(meta.origin) ??
    asString(meta.endpoint);
  return {
    headers: normalizeHeaders(meta.headers),
    organization: asString(meta.organization) ?? asString(meta.org),
    project: asString(meta.project),
    baseUrl,
  };
}

function defaultAuthType(provider: ProviderDefinition, hasKey: boolean): AuthType {
  if (provider.authTypes.includes('none') && (provider.isLocal || !hasKey)) return 'none';
  const first = provider.authTypes[0];
  if (first && AUTH_TYPES.has(first)) return first;
  return hasKey ? 'api_key' : 'none';
}

function canonicalProviderId(
  rawProviderId: string | null | undefined,
  baseUrl?: string | null,
  apiKey?: string | null,
): ProviderId | undefined {
  const raw = asString(rawProviderId);
  if (raw) {
    if (getProvider(raw)) return raw;
    const mapped = detectProviderFromLegacy({ provider: raw, baseUrl: baseUrl ?? undefined, apiKey: apiKey ?? undefined });
    if (mapped && getProvider(mapped)) return mapped;
  }
  if (baseUrl) {
    const mapped = detectProviderFromLegacy({ baseUrl });
    if (mapped && getProvider(mapped)) return mapped;
  }
  if (apiKey) {
    const mapped = detectProviderFromLegacy({ apiKey });
    if (mapped && getProvider(mapped)) return mapped;
  }
  return undefined;
}

function findCatalogModel(providerId: string, modelId: string): ModelEntry | null {
  const models = getCatalogModels(providerId);
  return models.find((entry) => entry.modelId === modelId) ?? null;
}

export function assertCapabilitySupported(
  provider: ProviderDefinition,
  modelId: string,
  capability: CapabilityType,
): ModelEntry | null {
  if (!provider.capabilities.includes(capability)) {
    throw new ProviderResolutionError(
      `Provider "${provider.id}" does not support capability "${capability}".`,
      'CAPABILITY_UNSUPPORTED',
      400,
    );
  }
  if (capability === 'vision') {
    const catalogModel = findCatalogModel(provider.id, modelId);
    if (catalogModel && !catalogModel.vision) {
      throw new ProviderResolutionError(
        `Model "${modelId}" on provider "${provider.id}" does not support vision inputs.`,
        'CAPABILITY_UNSUPPORTED',
        400,
      );
    }
    return catalogModel;
  }
  return findCatalogModel(provider.id, modelId);
}

function parseBaseUrl(rawBaseUrl: string): URL | null {
  try {
    const value = rawBaseUrl.trim();
    if (!value) return null;
    return new URL(value);
  } catch {
    return null;
  }
}

async function validateEndpoint(
  provider: ProviderDefinition,
  baseUrl: string,
  options: {
    dnsLookup?: DnsLookupFn;
    source: ProviderSelectionSource;
  },
): Promise<EndpointValidation> {
  const isLocalProvider = provider.isLocal || provider.id === 'ollama' || provider.id === 'lmstudio';
  const parsed = parseBaseUrl(baseUrl);

  if (isLocalProvider) {
    if (process.env.AI_ALLOW_LOCAL_ENDPOINTS !== '1') {
      throw new ProviderResolutionError(
        `Local provider "${provider.id}" is disabled. Set AI_ALLOW_LOCAL_ENDPOINTS=1 to allow loopback endpoints.`,
        'LOCAL_ENDPOINT_BLOCKED',
        options.source === 'server_default' ? 500 : 400,
        options.source,
      );
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      throw new ProviderResolutionError(
        `Local provider "${provider.id}" requires a valid http(s) URL.`,
        'LOCAL_ENDPOINT_BLOCKED',
        400,
        options.source,
      );
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
    if (!LOCAL_HOSTS.has(hostname) || !LOCAL_PORTS.has(port)) {
      throw new ProviderResolutionError(
        `Local provider "${provider.id}" must target localhost/127.0.0.1/::1 on port 11434 or 1234.`,
        'LOCAL_ENDPOINT_BLOCKED',
        400,
        options.source,
      );
    }
    return {
      baseUrl: parsed.toString(),
      validatedUrl: parsed.toString(),
      isLocal: true,
      localEndpointAllowed: true,
    };
  }

  try {
    const safeAgent = await createSafeAgent(baseUrl, {
      allowCustom: true,
      dnsLookup: options.dnsLookup,
    });
    return {
      baseUrl: safeAgent.validatedUrl,
      validatedUrl: safeAgent.validatedUrl,
      safeAgent,
      agent: safeAgent.agent,
      isLocal: false,
      localEndpointAllowed: false,
    };
  } catch (err: any) {
    const message =
      err instanceof SSRFError || err?.name === 'SSRFError'
        ? err.message
        : err?.message || 'SSRF verification failed';
    throw new ProviderResolutionError(
      message,
      'SSRF_BLOCKED',
      options.source === 'server_default' ? 500 : 400,
      options.source,
    );
  }
}

async function safeGetSettings(userId: string, db?: unknown): Promise<AiProviderSettings | null> {
  try {
    return await getProviderSettings(userId, db);
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

async function safeGetTaskOverrides(userId: string, db?: unknown) {
  try {
    return await getTaskOverrides(userId, db);
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

async function safeGetFallbackPolicy(userId: string, db?: unknown): Promise<AiFallbackPolicy | null> {
  try {
    return await getFallbackPolicy(userId, db);
  } catch (err) {
    if (isMissingTableError(err)) return null;
    return null;
  }
}

async function getNewCredential(
  userId: string,
  providerId: string,
  db?: unknown,
): Promise<CredentialInfo | null> {
  let record: AiProviderCredential | null = null;
  try {
    record = await getProviderCredential(userId, providerId, undefined, db);
  } catch (err) {
    if (isMissingTableError(err)) return null;
    // Mock/incomplete clients may not implement .limit(); treat as absent.
    if (err instanceof TypeError) return null;
    return null;
  }
  if (!record) return null;
  if (record.status === 'revoked' || record.status === 'invalid') {
    throw new ProviderResolutionError(
      `Provider credential for "${providerId}" is not active.`,
      'AUTH_FAILED',
      401,
    );
  }

  let apiKey: string;
  try {
    apiKey = decryptProviderCredentialSecret(record, userId);
  } catch {
    throw new ProviderResolutionError(
      `Provider credential for "${providerId}" could not be decrypted.`,
      'AUTH_FAILED',
      401,
    );
  }
  if (!apiKey) {
    throw new ProviderResolutionError(
      `Provider credential for "${providerId}" is empty.`,
      'AUTH_FAILED',
      401,
    );
  }

  const metadata = readMetadata(record);
  return {
    apiKey,
    authType: normalizeAuthType(record.auth_type),
    headers: metadata.headers,
    organization: metadata.organization,
    project: metadata.project,
    baseUrl: metadata.baseUrl,
    credentialId: record.id,
  };
}

function getLegacySecretSafe(userId: string, db?: unknown) {
  return getUserAiProviderSecret(userId, db).catch(() => null);
}

function getLegacyConfigSafe(userId: string, db?: unknown) {
  return getUserAiProviderConfig(userId, db).catch((err) => {
    if (isMissingTableError(err)) return null;
    throw err;
  });
}

async function getLegacyCredentialForOrigin(
  userId: string,
  baseUrl: string | undefined,
  db?: unknown,
): Promise<CredentialInfo | null> {
  const secret = await getLegacySecretSafe(userId, db);
  if (!secret || !secret.encrypted_api_key || !secret.iv || !secret.auth_tag) return null;
  const secretOrigin = asString(secret.key_origin);
  if (!secretOrigin) return null;

  if (baseUrl) {
    const parsedBase = parseBaseUrl(baseUrl);
    const parsedSecret = parseBaseUrl(secretOrigin);
    if (!parsedBase || !parsedSecret || parsedBase.origin !== parsedSecret.origin) {
      return null;
    }
  }

  try {
    const apiKey = decryptSecret(
      {
        encrypted: secret.encrypted_api_key,
        iv: secret.iv,
        authTag: secret.auth_tag,
      },
      userId,
      secretOrigin,
    );
    if (!apiKey) return null;
    return {
      apiKey,
      headers: {},
      credentialId: null,
    };
  } catch {
    return null;
  }
}

async function resolveCandidate(input: {
  userId: string;
  db?: unknown;
  capability: CapabilityType;
  source: ProviderSelectionSource;
  rawProviderId?: string | null;
  rawModelId?: string | null;
  baseUrlHint?: string | null;
  baseUrlRequiredFallback?: string;
  dnsLookup?: DnsLookupFn;
  allowLegacySecretFallback?: boolean;
  requireNewCredential?: boolean;
  requireModel?: boolean;
  apiKeyOverride?: string | null;
  authTypeOverride?: AuthType;
  headersOverride?: Record<string, string>;
  credentialHint?: CredentialInfo | null;
}): Promise<ResolvedProviderEndpoint> {
  const providerId = canonicalProviderId(
    input.rawProviderId,
    input.baseUrlHint ?? undefined,
  );
  if (!providerId) {
    throw new ProviderResolutionError(
      `Unknown AI provider: ${input.rawProviderId ?? '(missing)'}`,
      'UNKNOWN_PROVIDER',
      400,
      input.source,
    );
  }
  const provider = getProvider(providerId);
  if (!provider) {
    throw new ProviderResolutionError(
      `Unknown AI provider: ${providerId}`,
      'UNKNOWN_PROVIDER',
      400,
      input.source,
    );
  }

  const modelId = asString(input.rawModelId);
  if (!modelId && input.requireModel !== false) {
    throw new ProviderResolutionError(
      `A model ID is required for provider "${providerId}".`,
      'MODEL_REQUIRED',
      400,
      input.source,
    );
  }
  const effectiveModelId = modelId || 'default';

  const credential =
    input.credentialHint !== undefined
      ? input.credentialHint
      : await getNewCredential(input.userId, providerId, input.db);

  const candidateBaseUrl =
    asString(input.baseUrlHint) ||
    credential?.baseUrl ||
    input.baseUrlRequiredFallback ||
    provider.defaultBaseUrl;
  if (provider.requiresBaseUrl && !candidateBaseUrl) {
    throw new ProviderResolutionError(
      `Provider "${providerId}" requires a base URL.`,
      'BASE_URL_REQUIRED',
      400,
      input.source,
    );
  }
  if (!candidateBaseUrl) {
    throw new ProviderResolutionError(
      `Provider "${providerId}" requires a base URL.`,
      'BASE_URL_REQUIRED',
      400,
      input.source,
    );
  }

  let apiKey = input.apiKeyOverride ?? credential?.apiKey;
  if (!apiKey && input.allowLegacySecretFallback) {
    const legacyCredential = await getLegacyCredentialForOrigin(input.userId, candidateBaseUrl, input.db);
    apiKey = legacyCredential?.apiKey;
  }
  if (!apiKey && provider.envVars.length > 0) {
    for (const envVar of provider.envVars) {
      const envValue = process.env[envVar]?.trim();
      if (envValue) {
        apiKey = envValue;
        break;
      }
    }
  }

  const catalogModel = assertCapabilitySupported(provider, effectiveModelId, input.capability);
  const endpoint = await validateEndpoint(provider, candidateBaseUrl, {
    dnsLookup: input.dnsLookup,
    source: input.source,
  });

  const mergedHeaders: Record<string, string> = {
    ...provider.defaultHeaders,
    ...(credential?.headers ?? {}),
    ...(input.headersOverride ?? {}),
  };

  const authType =
    input.authTypeOverride ??
    credential?.authType ??
    defaultAuthType(provider, Boolean(apiKey));

  return {
    providerId,
    modelId: effectiveModelId,
    baseUrl: endpoint.baseUrl,
    apiKey,
    authType,
    apiStyle: provider.apiStyle,
    headers: mergedHeaders,
    organization: credential?.organization,
    project: credential?.project,
    credentialId: credential?.credentialId ?? null,
    isLocal: endpoint.isLocal,
    localEndpointAllowed: endpoint.localEndpointAllowed,
    validatedUrl: endpoint.validatedUrl,
    safeAgent: endpoint.safeAgent,
    agent: endpoint.agent,
    source: input.source,
    model: catalogModel,
  };
}

async function resolveCustomBaseUrlHint(input: {
  userId: string;
  rawProviderId: string | undefined;
  db?: unknown;
  legacyConfig?: UserAiProviderConfig | null;
}): Promise<string | undefined> {
  if (input.rawProviderId !== 'custom') return undefined;
  const legacy =
    input.legacyConfig !== undefined
      ? input.legacyConfig
      : await getLegacyConfigSafe(input.userId, input.db);
  const legacyBase =
    legacy &&
    legacy.mode !== 'server' &&
    detectProviderFromLegacy({ provider: legacy.provider, baseUrl: legacy.base_url }) === 'custom'
      ? asString(legacy.base_url)
      : undefined;
  if (legacyBase) return legacyBase;
  const customRow = await loadCustomProviderRow(input.db, input.userId, 'custom');
  return asString(customRow?.base_url);
}

async function resolveFromTaskOverride(input: {
  userId: string;
  task: TaskType;
  capability: CapabilityType;
  db?: unknown;
  dnsLookup?: DnsLookupFn;
  settings: AiProviderSettings | null;
  legacyConfig?: UserAiProviderConfig | null;
}): Promise<ResolvedProviderEndpoint | null> {
  const overrides = await safeGetTaskOverrides(input.userId, input.db);
  const override = overrides.find(
    (row) => row.task === input.task && row.capability === input.capability,
  );
  if (!override) return null;
  const rawProviderId = asString(override.provider_id);
  const rawModelId = asString(override.model_id);
  if (!rawProviderId && !rawModelId) return null;

  const baseUrlHint = await resolveCustomBaseUrlHint({
    userId: input.userId,
    rawProviderId,
    db: input.db,
    legacyConfig: input.legacyConfig,
  });

  const endpoint = await resolveCandidate({
    userId: input.userId,
    db: input.db,
    capability: input.capability,
    source: 'task_override',
    rawProviderId,
    rawModelId,
    baseUrlHint,
    dnsLookup: input.dnsLookup,
    allowLegacySecretFallback: true,
  });
  if (
    input.settings?.mode === 'portal_byok' &&
    !endpoint.apiKey &&
    !endpoint.isLocal
  ) {
    throw new ProviderResolutionError(
      `Provider credential for "${endpoint.providerId}" is missing.`,
      'AUTH_FAILED',
      401,
      'task_override',
    );
  }
  return endpoint;
}

async function resolveFromSettingsDefaults(input: {
  userId: string;
  capability: CapabilityType;
  db?: unknown;
  dnsLookup?: DnsLookupFn;
  settings: AiProviderSettings | null;
  legacyConfig?: UserAiProviderConfig | null;
}): Promise<ResolvedProviderEndpoint | null> {
  const settings = input.settings;
  if (!settings) return null;
  const rawProviderId =
    input.capability === 'vision'
      ? asString(settings.default_vision_provider_id)
      : asString(settings.default_language_provider_id);
  const rawModelId =
    input.capability === 'vision'
      ? asString(settings.default_vision_model_id)
      : asString(settings.default_language_model_id);
  if (!rawProviderId && !rawModelId) return null;

  const baseUrlHint = await resolveCustomBaseUrlHint({
    userId: input.userId,
    rawProviderId,
    db: input.db,
    legacyConfig: input.legacyConfig,
  });

  const endpoint = await resolveCandidate({
    userId: input.userId,
    db: input.db,
    capability: input.capability,
    source: 'provider_settings',
    rawProviderId,
    rawModelId,
    baseUrlHint,
    dnsLookup: input.dnsLookup,
    allowLegacySecretFallback: true,
  });
  if (settings.mode === 'portal_byok' && !endpoint.apiKey && !endpoint.isLocal) {
    throw new ProviderResolutionError(
      `Provider credential for "${endpoint.providerId}" is missing.`,
      'AUTH_FAILED',
      401,
      'provider_settings',
    );
  }
  return endpoint;
}

async function resolveFromLegacyConfig(input: {
  userId: string;
  capability: CapabilityType;
  db?: unknown;
  dnsLookup?: DnsLookupFn;
  legacyConfig?: UserAiProviderConfig | null;
}): Promise<ResolvedProviderEndpoint | null> {
  const config =
    input.legacyConfig !== undefined
      ? input.legacyConfig
      : await getLegacyConfigSafe(input.userId, input.db);
  if (!config) return null;

  const mode = String(config.mode ?? 'server');
  if (mode === 'extension_byok' || mode === 'server') return null;

  const portalLike =
    mode === 'portal' ||
    mode === 'portal_byok' ||
    (config as any).routing === 'portal' ||
    (config as any).routing === 'proxy' ||
    (config as any).credential_source === 'portal';
  const localLike = mode === 'local';
  if (!portalLike && !localLike) return null;

  const configuredBaseUrl = asString(config.base_url);
  const configuredModelId = asString(config.model_id);

  // Prefer the new versioned credential store when a matching credential exists.
  const preliminaryProviderId = canonicalProviderId(
    config.provider,
    configuredBaseUrl,
  );
  let credential: CredentialInfo | null = null;
  if (preliminaryProviderId) {
    credential = await getNewCredential(input.userId, preliminaryProviderId, input.db);
  }

  let providerId: ProviderId | undefined = preliminaryProviderId;
  let apiKey = credential?.apiKey;
  let baseUrl = configuredBaseUrl || credential?.baseUrl;

  if (!credential) {
    if (localLike) {
      const preliminaryProvider = providerId ? getProvider(providerId) : undefined;
      if (!preliminaryProvider?.isLocal && !preliminaryProvider?.authTypes.includes('none')) {
        throw new ProviderResolutionError(
          'Local mode requires an allowlisted local provider endpoint.',
          'LOCAL_ENDPOINT_BLOCKED',
          400,
          'legacy_config',
        );
      }
    } else {
      const secret = await getLegacySecretSafe(input.userId, input.db);
      if (
        !secret ||
        typeof secret.encrypted_api_key !== 'string' ||
        !secret.encrypted_api_key ||
        typeof secret.iv !== 'string' ||
        !secret.iv ||
        typeof secret.auth_tag !== 'string' ||
        !secret.auth_tag
      ) {
        throw new ProviderResolutionError(
          'Custom provider authentication failed',
          'AUTH_FAILED',
          401,
          'legacy_config',
        );
      }

      const secretOrigin = asString(secret.key_origin);
      if (!secretOrigin) {
        throw new ProviderResolutionError(
          'Custom provider authentication failed',
          'AUTH_FAILED',
          401,
          'legacy_config',
        );
      }

      try {
        const destination = new URL(configuredBaseUrl || secretOrigin);
        if (destination.origin !== new URL(secretOrigin).origin) {
          throw new Error('Provider origin changed');
        }
        apiKey = decryptSecret(
          {
            encrypted: secret.encrypted_api_key,
            iv: secret.iv,
            authTag: secret.auth_tag,
          },
          input.userId,
          secretOrigin,
        );
      } catch {
        throw new ProviderResolutionError(
          'Custom provider authentication failed',
          'AUTH_FAILED',
          401,
          'legacy_config',
        );
      }
      if (!baseUrl) baseUrl = secretOrigin;
    }
  }

  providerId = canonicalProviderId(config.provider, baseUrl, apiKey);
  if (!providerId) {
    throw new ProviderResolutionError(
      `Unknown AI provider: ${config.provider ?? '(missing)'}`,
      'UNKNOWN_PROVIDER',
      400,
      'legacy_config',
    );
  }
  const provider = getProvider(providerId);
  if (!provider) {
    throw new ProviderResolutionError(
      `Unknown AI provider: ${providerId}`,
      'UNKNOWN_PROVIDER',
      400,
      'legacy_config',
    );
  }
  if (localLike && !provider.isLocal) {
    throw new ProviderResolutionError(
      'Local mode requires an allowlisted local provider endpoint.',
      'LOCAL_ENDPOINT_BLOCKED',
      400,
      'legacy_config',
    );
  }

  const endpoint = await resolveCandidate({
    userId: input.userId,
    db: input.db,
    capability: input.capability,
    source: 'legacy_config',
    rawProviderId: providerId,
    rawModelId: configuredModelId || 'default',
    baseUrlHint: baseUrl || provider.defaultBaseUrl,
    dnsLookup: input.dnsLookup,
    allowLegacySecretFallback: false,
    credentialHint: credential,
    apiKeyOverride: apiKey ?? null,
    requireModel: false,
  });
  return endpoint;
}

function serverProviderIdFromBaseUrl(baseUrl: string): ProviderId {
  const detected = detectProviderFromLegacy({ baseUrl });
  if (detected && getProvider(detected)) return detected;
  return 'custom';
}

async function resolveFromServerDefault(input: {
  userId: string;
  capability: CapabilityType;
  db?: unknown;
  dnsLookup?: DnsLookupFn;
}): Promise<ResolvedProviderEndpoint> {
  const server = resolveDefaultServerAiConfig();
  if (server.configurationError) {
    throw new ProviderResolutionError(
      server.configurationError,
      'AI_CONFIG_MISMATCH',
      503,
      'server_default',
    );
  }
  const providerId = serverProviderIdFromBaseUrl(server.baseUrl);
  const endpoint = await resolveCandidate({
    userId: input.userId,
    db: input.db,
    capability: input.capability,
    source: 'server_default',
    rawProviderId: providerId,
    rawModelId: server.model,
    baseUrlHint: server.baseUrl,
    dnsLookup: input.dnsLookup,
    allowLegacySecretFallback: false,
    apiKeyOverride: server.apiKey,
    authTypeOverride: providerId === 'custom' ? 'api_key' : undefined,
    requireModel: true,
  });
  return endpoint;
}

export function hasFallbackConsent(
  policy: AiFallbackPolicy | null | undefined,
  providerId: string | null | undefined,
): boolean {
  if (!policy || policy.enabled !== true) return false;
  if (policy.consent_version === null || policy.consent_version === undefined) return false;
  const consented = Array.isArray(policy.consented_provider_ids)
    ? policy.consented_provider_ids.map(String)
    : [];
  if (!providerId) return false;
  return consented.includes(String(providerId));
}

async function resolveFallbackChain(input: {
  userId: string;
  task: TaskType;
  capability: CapabilityType;
  db?: unknown;
  dnsLookup?: DnsLookupFn;
  policy: AiFallbackPolicy | null;
  primary: ResolvedProviderEndpoint;
}): Promise<ResolvedProviderEndpoint[]> {
  const policy = input.policy;
  if (!policy || policy.enabled !== true) return [];
  if (policy.consent_version === null || policy.consent_version === undefined) return [];
  const consentVersion = Number(policy.consent_version);
  if (!Number.isFinite(consentVersion)) return [];

  const consented = Array.isArray(policy.consented_provider_ids)
    ? policy.consented_provider_ids.map(String)
    : [];
  const rawChain = Array.isArray(policy.chain) ? policy.chain : [];
  const resolved: ResolvedProviderEndpoint[] = [];

  for (const item of rawChain) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const rawProvider = asString(entry.provider_id) ?? asString(entry.providerId) ?? asString(entry.provider);
    const rawModel = asString(entry.model_id) ?? asString(entry.modelId) ?? asString(entry.model);
    const rawBaseUrl = asString(entry.base_url) ?? asString(entry.baseUrl);
    if (!rawProvider || !rawModel) continue;

    const providerId = canonicalProviderId(rawProvider, rawBaseUrl);
    if (!providerId) continue;
    const isCrossProvider = providerId !== input.primary.providerId;
    if (isCrossProvider && !consented.includes(providerId)) continue;

    try {
      const endpoint = await resolveCandidate({
        userId: input.userId,
        db: input.db,
        capability: input.capability,
        source: 'fallback_chain',
        rawProviderId: providerId,
        rawModelId: rawModel,
        baseUrlHint: rawBaseUrl,
        dnsLookup: input.dnsLookup,
        allowLegacySecretFallback: true,
      });
      resolved.push(endpoint);
    } catch {
      // Invalid, unconsented, or SSRF-blocked fallback entries are never called.
    }
  }

  return resolved;
}

/**
 * Resolves the provider/model/credential selection for a task in explicit order:
 * task override -> user settings default -> legacy portal config -> server env default.
 * Embeddings are intentionally rejected because they keep a dedicated server profile.
 */
export async function resolveProviderSelection(
  input: ResolveProviderSelectionInput,
): Promise<ResolvedProviderSelection> {
  const capability: CapabilityType = input.capability ?? 'language';
  if (capability === 'embedding') {
    throw new ProviderResolutionError(
      'Embeddings use the dedicated server embedding profile and cannot be resolved as a chat provider selection.',
      'EMBEDDING_SEPARATE_PROFILE',
      400,
    );
  }
  if (!asString(input.userId)) {
    throw new ProviderResolutionError('userId is required to resolve an AI provider.', 'INVALID_CONFIG', 400);
  }

  const settings = await safeGetSettings(input.userId, input.db);
  const explicitServerMode =
    settings?.mode === 'server' || (!settings && input.legacyConfig?.mode === 'server');

  if (explicitServerMode) {
    const primary = await resolveFromServerDefault({
      userId: input.userId,
      capability,
      db: input.db,
      dnsLookup: input.dnsLookup,
    });
    return {
      ...primary,
      task: input.task,
      capability,
      source: 'server_default',
      fallbackPolicy: null,
      fallbackChain: [],
      model: primary.model ?? null,
    };
  }

  let primary: ResolvedProviderEndpoint | null = null;
  primary = await resolveFromTaskOverride({
    userId: input.userId,
    task: input.task,
    capability,
    db: input.db,
    dnsLookup: input.dnsLookup,
    settings,
    legacyConfig: input.legacyConfig,
  });
  if (!primary) {
    primary = await resolveFromSettingsDefaults({
      userId: input.userId,
      capability,
      db: input.db,
      dnsLookup: input.dnsLookup,
      settings,
      legacyConfig: input.legacyConfig,
    });
  }
  if (!primary) {
    primary = await resolveFromLegacyConfig({
      userId: input.userId,
      capability,
      db: input.db,
      dnsLookup: input.dnsLookup,
      legacyConfig: input.legacyConfig,
    });
  }
  if (!primary) {
    primary = await resolveFromServerDefault({
      userId: input.userId,
      capability,
      db: input.db,
      dnsLookup: input.dnsLookup,
    });
  }

  const policy = await safeGetFallbackPolicy(input.userId, input.db);
  let fallbackChain: ResolvedProviderEndpoint[] = [];
  if (policy && policy.enabled === true && policy.consent_version !== null && policy.consent_version !== undefined) {
    fallbackChain = await resolveFallbackChain({
      userId: input.userId,
      task: input.task,
      capability,
      db: input.db,
      dnsLookup: input.dnsLookup,
      policy,
      primary,
    });
  }

  return {
    ...primary,
    task: input.task,
    capability,
    source: primary.source ?? 'server_default',
    fallbackPolicy: policy,
    fallbackChain,
    model: primary.model ?? null,
  };
}

export function isLocalProviderId(providerId: string | null | undefined): boolean {
  const id = asString(providerId);
  if (!id) return false;
  const provider = getProvider(id);
  return Boolean(provider?.isLocal || id === 'ollama' || id === 'lmstudio');
}
