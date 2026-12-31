import { z } from 'zod';
import {
  getUserAiProviderConfig,
  getUserAiProviderSecret,
  saveUserAiProviderConfig,
  saveUserAiProviderSecret,
  deleteUserAiProviderSecret,
  resolveAuthUserId,
} from './ai-provider-data';
import { encryptSecret, decryptSecret } from './encryption';
import { cors } from '@/lib/http/cors';
import { writeAuditLog } from '@/lib/audit/log';
import {
  PROVIDERS,
  getProvider,
  detectProviderFromLegacy,
  getCatalogModels,
} from './providers';
import type { AiAuthType, AiCapability } from './providers/store';
import {
  getProviderSettings,
  upsertProviderSettings,
  listProviderCredentials,
  saveProviderCredential,
  deleteProviderCredential,
  getTaskOverrides,
  saveTaskOverride,
  getFallbackPolicy,
  saveFallbackPolicy,
  isMissingTableError,
} from './providers/store';
import catalogSnapshot from './providers/catalog.generated.json';

export function maskApiKey(key: string): string {
  if (!key) return '';
  const trimmed = key.trim();
  if (trimmed.length <= 8) {
    return '••••' + trimmed.slice(-2);
  }
  if (trimmed.startsWith('sk-or-')) {
    return `sk-or-••••${trimmed.slice(-4)}`;
  }
  const prefix = trimmed.slice(0, 6);
  return `${prefix}••••${trimmed.slice(-4)}`;
}

export function getOriginFromBaseUrl(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return u.origin;
  } catch {
    return baseUrl;
  }
}

export interface SettingsRouteOptions {
  db?: unknown;
  params?: Promise<Record<string, never>>;
}

const AUTH_TYPES = [
  'api_key',
  'oauth_pkce',
  'service_account',
  'entra_id',
  'aws_sigv4',
  'none',
] as const;

const providerIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((id) => Boolean(getProvider(id)), { message: 'Unknown AI provider' });

function isVisionCapable(providerId: string, modelId?: string | null): boolean {
  const definition = getProvider(providerId);
  if (!definition) return false;
  const models = getCatalogModels(providerId);
  if (modelId) {
    const found = models.find((model) => model.modelId === modelId);
    if (found) return found.vision === true;
    if (models.length > 0 && !definition.isLocal && definition.id !== 'custom') {
      return false;
    }
  } else if (models.length > 0) {
    return models.some((model) => model.vision);
  }
  return definition.capabilities.includes('vision');
}

const modelSelectionSchema = z
  .object({
    providerId: providerIdSchema.optional(),
    provider_id: providerIdSchema.optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
    model_id: z.string().trim().min(1).max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (!(value.providerId ?? value.provider_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['providerId'],
        message: 'providerId is required',
      });
    }
    if (!(value.modelId ?? value.model_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['modelId'],
        message: 'modelId is required',
      });
    }
  })
  .transform((value) => ({
    providerId: (value.providerId ?? value.provider_id)!,
    modelId: (value.modelId ?? value.model_id)!,
  }));

const visionSelectionSchema = modelSelectionSchema.refine(
  (value) => isVisionCapable(value.providerId, value.modelId),
  { message: 'Vision override must target a vision-capable provider', path: ['providerId'] },
);

const credentialSchema = z.object({
  apiKey: z.string().max(5000).nullable().optional(),
  api_key: z.string().max(5000).nullable().optional(),
  accessToken: z.string().max(5000).nullable().optional(),
  access_token: z.string().max(5000).nullable().optional(),
  baseUrl: z.string().url().max(2000).nullable().optional(),
  base_url: z.string().url().max(2000).nullable().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  organization: z.string().max(500).nullable().optional(),
  project: z.string().max(500).nullable().optional(),
  accountId: z.string().max(500).nullable().optional(),
  account_id: z.string().max(500).nullable().optional(),
  region: z.string().max(200).nullable().optional(),
  label: z.string().trim().min(1).max(100).optional(),
  expiresAt: z.string().min(1).max(100).nullable().optional(),
  expires_at: z.string().min(1).max(100).nullable().optional(),
  authType: z.enum(AUTH_TYPES).optional(),
  auth_type: z.enum(AUTH_TYPES).optional(),
});

const taskOverrideSchema = z
  .object({
    task: z.string().trim().min(1).max(200),
    capability: z.enum(['language', 'vision', 'embedding']),
    providerId: providerIdSchema.optional(),
    provider_id: providerIdSchema.optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
    model_id: z.string().trim().min(1).max(200).optional(),
    modelOptions: z.record(z.string(), z.unknown()).optional(),
    model_options: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((value, ctx) => {
    if (!(value.providerId ?? value.provider_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['providerId'],
        message: 'providerId is required',
      });
    }
    if (!(value.modelId ?? value.model_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['modelId'],
        message: 'modelId is required',
      });
    }
  })
  .transform((value) => ({
    task: value.task,
    capability: value.capability as AiCapability,
    providerId: (value.providerId ?? value.provider_id)!,
    modelId: (value.modelId ?? value.model_id)!,
    modelOptions: value.modelOptions ?? value.model_options ?? {},
  }))
  .refine(
    (value) =>
      value.capability !== 'vision' || isVisionCapable(value.providerId, value.modelId),
    { message: 'Vision override must target a vision-capable provider', path: ['providerId'] },
  );

const fallbackChainEntrySchema = z
  .object({
    providerId: providerIdSchema.optional(),
    provider_id: providerIdSchema.optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
    model_id: z.string().trim().min(1).max(200).optional(),
    capability: z.enum(['language', 'vision', 'embedding']).optional(),
    modelOptions: z.record(z.string(), z.unknown()).optional(),
    model_options: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((value, ctx) => {
    if (!(value.providerId ?? value.provider_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['providerId'],
        message: 'Fallback chain entry requires a providerId',
      });
    }
    if (!(value.modelId ?? value.model_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['modelId'],
        message: 'Fallback chain entry requires a modelId',
      });
    }
  })
  .transform((value) => ({
    providerId: (value.providerId ?? value.provider_id)!,
    modelId: (value.modelId ?? value.model_id)!,
    ...(value.capability ? { capability: value.capability } : {}),
    ...((value.modelOptions ?? value.model_options) !== undefined
      ? { modelOptions: value.modelOptions ?? value.model_options }
      : {}),
  }));

const fallbackPolicySchema = z
  .object({
    enabled: z.boolean(),
    consentVersion: z.number().int().min(0).nullable().optional(),
    consent_version: z.number().int().min(0).nullable().optional(),
    consentAt: z.string().min(1).max(100).nullable().optional(),
    consent_at: z.string().min(1).max(100).nullable().optional(),
    consentedProviderIds: z.array(providerIdSchema).optional(),
    consented_provider_ids: z.array(providerIdSchema).optional(),
    maxAttempts: z.number().int().min(1).max(4).optional(),
    max_attempts: z.number().int().min(1).max(4).optional(),
    retryOn: z.array(z.string().trim().min(1).max(100)).optional(),
    retry_on: z.array(z.string().trim().min(1).max(100)).optional(),
    cooldownSeconds: z.number().int().min(0).optional(),
    cooldown_seconds: z.number().int().min(0).optional(),
    chain: z.array(fallbackChainEntrySchema).optional(),
  })
  .transform((value) => ({
    enabled: value.enabled,
    consentVersion:
      value.consentVersion !== undefined ? value.consentVersion : value.consent_version,
    consentAt: value.consentAt !== undefined ? value.consentAt : value.consent_at,
    consentedProviderIds:
      value.consentedProviderIds !== undefined
        ? value.consentedProviderIds
        : value.consented_provider_ids,
    maxAttempts: value.maxAttempts !== undefined ? value.maxAttempts : value.max_attempts,
    retryOn: value.retryOn !== undefined ? value.retryOn : value.retry_on,
    cooldownSeconds:
      value.cooldownSeconds !== undefined ? value.cooldownSeconds : value.cooldown_seconds,
    chain: value.chain,
  }));

const updateSettingsSchema = z.object({
  mode: z.enum(['server', 'portal_byok', 'extension_byok', 'local']).optional(),
  provider: z.string().min(1).max(100).optional(),
  providerId: providerIdSchema.optional(),
  provider_id: providerIdSchema.optional(),
  baseUrl: z.string().url().max(2000).nullable().optional(),
  base_url: z.string().url().max(2000).nullable().optional(),
  modelId: z.string().min(1).max(200).nullable().optional(),
  model_id: z.string().min(1).max(200).nullable().optional(),
  routing: z.enum(['server', 'proxy', 'direct']).optional(),
  credentialSource: z.enum(['server', 'portal', 'extension', 'local']).optional(),
  credential_source: z.enum(['server', 'portal', 'extension', 'local']).optional(),
  configVersion: z.number().int().min(1).optional(),
  config_version: z.number().int().min(1).optional(),
  apiKey: z.string().max(20000).nullable().optional(),
  api_key: z.string().max(20000).nullable().optional(),
  authType: z.enum(AUTH_TYPES).optional(),
  auth_type: z.enum(AUTH_TYPES).optional(),
  credential: credentialSchema.nullable().optional(),
  defaultLanguage: modelSelectionSchema.nullable().optional(),
  default_language: modelSelectionSchema.nullable().optional(),
  defaultVision: visionSelectionSchema.nullable().optional(),
  default_vision: visionSelectionSchema.nullable().optional(),
  taskOverrides: z.array(taskOverrideSchema).optional(),
  task_overrides: z.array(taskOverrideSchema).optional(),
  fallbackPolicy: fallbackPolicySchema.optional(),
  fallback_policy: fallbackPolicySchema.optional(),
});

const corsOptions = { methods: 'GET, PUT, OPTIONS', credentials: false };

export function settingsOptions(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

function settingsUser(request: Request, options?: SettingsRouteOptions) {
  const origin = request.headers.get('origin');
  const bearerOnly =
    request.headers.has('authorization') ||
    (origin !== null && origin !== new URL(request.url).origin);
  return resolveAuthUserId(request, options?.db, { bearerOnly });
}

function settingsResponse(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

type AnyRecord = Record<string, any>;

function sanitizeError(err: unknown): string {
  const message = String((err as { message?: string } | undefined)?.message || '');
  if (!message) return '';
  return message
    .replace(/\bBearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(?:sk|vck|gsk|hub)_[A-Za-z0-9_\-]{8,}|\bsk-[A-Za-z0-9_\-]{8,}|AIzaSy[A-Za-z0-9_\-]{8,}/g,
      '[REDACTED_KEY]',
    );
}

function isEncryptionConfigError(err: unknown): boolean {
  const text = `${String((err as AnyRecord)?.message ?? err ?? '')} ${String(
    (err as AnyRecord)?.name ?? '',
  )}`;
  return (
    /AI_PROVIDER_ENCRYPTION_KEY/i.test(text) ||
    /EMAIL_TOKEN_ENCRYPTION_KEY/i.test(text) ||
    /encryption key/i.test(text) ||
    /must be a 32-byte key/i.test(text) ||
    /versioned secret encryption/i.test(text)
  );
}

async function safeRead<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    const value = await fn();
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

async function safeWrite<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    if (isEncryptionConfigError(err)) throw err;
    if (isMissingTableError(err)) return null;
    return null;
  }
}

async function resolveDbClient(db?: unknown): Promise<any> {
  if (db) return db;
  const mod = await import('../db/admin');
  return mod.database();
}

async function deleteAllTaskOverrides(userId: string, db?: unknown): Promise<void> {
  try {
    const client = await resolveDbClient(db);
    if (typeof client.query === 'function') {
      await client.query(`DELETE FROM public.ai_task_overrides WHERE user_id = $1`, [userId]);
      return;
    }
    if (typeof client.from === 'function') {
      await client.from('ai_task_overrides').delete().eq('user_id', userId);
    }
  } catch {
    // Registry tables are additive; legacy settings still save when absent.
  }
}

async function deleteProviderCredentials(
  userId: string,
  providerId: string,
  db?: unknown,
  existingCredentials?: AnyRecord[],
): Promise<void> {
  const credentials =
    existingCredentials ??
    (await safeRead(() => listProviderCredentials(userId, db), [] as AnyRecord[]));
  for (const credential of credentials) {
    if (!credential || credential.provider_id !== providerId) continue;
    if (!credential.id) continue;
    try {
      await deleteProviderCredential(userId, String(credential.id), db);
    } catch {
      // Missing table or mock db; ignore.
    }
  }
}

function normalizeJsonObject(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((entry) => entry.trim().replace(/^"|"$/g, ''));
  }
  return [];
}

function normalizeChain(chain: unknown): AnyRecord[] {
  if (!Array.isArray(chain)) return [];
  return chain.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry as AnyRecord;
    const source = entry as AnyRecord;
    const normalized: AnyRecord = { ...source };
    const providerId = source.providerId ?? source.provider_id;
    const modelId = source.modelId ?? source.model_id;
    if (providerId !== undefined) {
      delete normalized.provider_id;
      normalized.providerId = providerId;
    }
    if (modelId !== undefined) {
      delete normalized.model_id;
      normalized.modelId = modelId;
    }
    if (source.model_options !== undefined && source.modelOptions === undefined) {
      normalized.modelOptions = source.model_options;
      delete normalized.model_options;
    }
    return normalized;
  });
}

function summarizeCredentials(credentials: AnyRecord[]) {
  return credentials.map((credential) => ({
    id: credential.id,
    providerId: credential.provider_id,
    authType: credential.auth_type,
    label: credential.label,
    maskedHint: credential.masked_hint ?? null,
    status: credential.status,
    metadata: normalizeJsonObject(credential.non_secret_metadata),
  }));
}

function summarizeTaskOverrides(rows: AnyRecord[]) {
  return rows.map((row) => ({
    task: row.task,
    capability: row.capability,
    providerId: row.provider_id ?? null,
    modelId: row.model_id ?? null,
    modelOptions: normalizeJsonObject(row.model_options),
  }));
}

function summarizeFallbackPolicy(policy: AnyRecord | null) {
  if (!policy) return null;
  return {
    enabled: Boolean(policy.enabled),
    consentVersion: policy.consent_version ?? null,
    consentAt: policy.consent_at ?? null,
    consentedProviderIds: toStringArray(policy.consented_provider_ids),
    maxAttempts: policy.max_attempts,
    retryOn: toStringArray(policy.retry_on),
    cooldownSeconds: policy.cooldown_seconds,
    chain: normalizeChain(policy.chain),
  };
}

function computeServerManaged() {
  const providers = PROVIDERS.filter((provider) =>
    provider.envVars.some((envVar) => Boolean(process.env[envVar]?.trim())),
  ).map((provider) => provider.id);
  return { configured: providers.length > 0, providers };
}

function computeCatalogInfo() {
  const snapshot = catalogSnapshot as unknown as { fetchedAt?: string };
  return {
    source: 'models.dev',
    fetchedAt: typeof snapshot.fetchedAt === 'string' ? snapshot.fetchedAt : null,
  };
}

async function buildSettingsPayload(userId: string, db?: unknown) {
  const [config, secret, settings, credentials, taskOverrides, fallbackPolicy] = await Promise.all([
    safeRead(() => getUserAiProviderConfig(userId, db), null),
    safeRead(() => getUserAiProviderSecret(userId, db), null),
    safeRead(() => getProviderSettings(userId, db), null),
    safeRead(() => listProviderCredentials(userId, db), [] as AnyRecord[]),
    safeRead(() => getTaskOverrides(userId, db), [] as AnyRecord[]),
    safeRead(() => getFallbackPolicy(userId, db), null),
  ]);

  let maskedApiKey: string | null = null;
  let hasApiKey = false;
  if (secret && secret.encrypted_api_key) {
    hasApiKey = true;
    try {
      const plain = decryptSecret(
        {
          encrypted: secret.encrypted_api_key,
          iv: secret.iv,
          authTag: secret.auth_tag,
        },
        userId,
        secret.key_origin,
      );
      maskedApiKey = maskApiKey(plain);
    } catch {
      maskedApiKey = '••••••••';
    }
  }

  const credentialSummaries = summarizeCredentials(credentials);
  const legacyDetected = detectProviderFromLegacy({
    provider: config?.provider,
    baseUrl: config?.base_url,
  });
  const providerId = legacyDetected || settings?.default_language_provider_id || null;

  if (!hasApiKey) {
    const activeCredential =
      credentialSummaries.find(
        (credential) => credential.providerId === providerId && credential.status === 'active',
      ) ||
      credentialSummaries.find((credential) => credential.status === 'active') ||
      credentialSummaries.find((credential) => credential.providerId === providerId);
    if (activeCredential) {
      hasApiKey = true;
      maskedApiKey = activeCredential.maskedHint ?? null;
    }
  }

  let authType: string | null = null;
  if (providerId) {
    const matchingCredential =
      credentialSummaries.find(
        (credential) => credential.providerId === providerId && credential.status === 'active',
      ) || credentialSummaries.find((credential) => credential.providerId === providerId);
    if (matchingCredential?.authType) {
      authType = matchingCredential.authType;
    } else {
      const definition = getProvider(providerId);
      authType = definition?.isLocal ? 'none' : definition?.authTypes[0] ?? 'api_key';
    }
  } else if (config?.mode === 'local') {
    authType = 'none';
  } else if (config && config.mode !== 'server') {
    authType = 'api_key';
  }

  const defaultLanguage =
    settings && (settings.default_language_provider_id || settings.default_language_model_id)
      ? {
          providerId: settings.default_language_provider_id ?? null,
          modelId: settings.default_language_model_id ?? null,
        }
      : null;
  const defaultVision =
    settings && (settings.default_vision_provider_id || settings.default_vision_model_id)
      ? {
          providerId: settings.default_vision_provider_id ?? null,
          modelId: settings.default_vision_model_id ?? null,
        }
      : null;

  return {
    mode: config?.mode || 'server',
    provider: config?.provider || 'server',
    baseUrl: config?.base_url || null,
    modelId: config?.model_id || null,
    routing: config?.routing || 'server',
    credentialSource: config?.credential_source || 'server',
    configVersion: config?.config_version || 1,
    hasApiKey,
    maskedApiKey,
    providerId,
    authType,
    credentials: credentialSummaries,
    defaultLanguage,
    defaultVision,
    taskOverrides: summarizeTaskOverrides(taskOverrides),
    fallbackPolicy: summarizeFallbackPolicy(fallbackPolicy),
    serverManaged: computeServerManaged(),
    catalog: computeCatalogInfo(),
  };
}

async function readSettings(request: Request, options?: SettingsRouteOptions) {
  try {
    const userId = await settingsUser(request, options);
    if (!userId) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const payload = await buildSettingsPayload(userId, options?.db);
    return Response.json(payload);
  } catch (err: any) {
    console.error('GET /api/extension/ai/settings error:', sanitizeError(err));
    return Response.json(
      { ok: false, error: sanitizeError(err) || 'Failed to fetch AI settings' },
      { status: 500 },
    );
  }
}

function isRealSecret(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('••••');
}

async function upsertCustomProviderRow(
  userId: string,
  providerId: string,
  baseUrl: string,
  headers: Record<string, string> | undefined,
  label: string | undefined,
  db?: unknown,
): Promise<void> {
  const client = await resolveDbClient(db);
  const now = new Date().toISOString();
  const safeHeaders = headers ?? {};
  const rowLabel = label?.trim() || 'Custom OpenAI-Compatible';
  if (typeof client.query === 'function') {
    await client.query(
      `INSERT INTO public.ai_custom_providers (user_id, label, provider_id, api_style, base_url, default_headers, updated_at)
       VALUES ($1, $2, $3, 'openai-compatible', $4, $5, $6)
       ON CONFLICT (user_id, provider_id) DO UPDATE SET
         label = EXCLUDED.label,
         base_url = EXCLUDED.base_url,
         default_headers = EXCLUDED.default_headers,
         updated_at = EXCLUDED.updated_at`,
      [userId, rowLabel, providerId, baseUrl, JSON.stringify(safeHeaders), now],
    );
    return;
  }
  if (typeof client.from === 'function') {
    await client.from('ai_custom_providers').upsert(
      {
        user_id: userId,
        label: rowLabel,
        provider_id: providerId,
        api_style: 'openai-compatible',
        base_url: baseUrl,
        default_headers: safeHeaders,
        updated_at: now,
      },
      { onConflict: 'user_id,provider_id' },
    );
  }
}

function normalizeCredentialInput(credential: AnyRecord | null | undefined) {
  if (!credential) return null;
  const apiKeyRaw = credential.apiKey !== undefined ? credential.apiKey : credential.api_key;
  const accessTokenRaw =
    credential.accessToken !== undefined ? credential.accessToken : credential.access_token;
  const baseUrlRaw = credential.baseUrl !== undefined ? credential.baseUrl : credential.base_url;
  const apiKey = isRealSecret(apiKeyRaw) ? apiKeyRaw.trim() : undefined;
  const accessToken = isRealSecret(accessTokenRaw) ? accessTokenRaw.trim() : undefined;
  const baseUrl = typeof baseUrlRaw === 'string' && baseUrlRaw.trim() ? baseUrlRaw.trim() : undefined;
  const headers =
    credential.headers && typeof credential.headers === 'object'
      ? (credential.headers as Record<string, string>)
      : undefined;
  const accountId =
    credential.accountId !== undefined ? credential.accountId : credential.account_id;
  const expiresAt =
    credential.expiresAt !== undefined ? credential.expiresAt : credential.expires_at;
  const authType =
    credential.authType !== undefined ? credential.authType : credential.auth_type;
  return {
    apiKey,
    accessToken,
    baseUrl,
    headers,
    organization: credential.organization,
    project: credential.project,
    accountId,
    region: credential.region,
    label: credential.label,
    expiresAt,
    authType,
  };
}

function buildCredentialMetadata(
  normalizedCredential: ReturnType<typeof normalizeCredentialInput>,
  existingCredential?: AnyRecord | null,
  effectiveBaseUrl?: string | null,
) {
  const metadata = normalizeJsonObject(existingCredential?.non_secret_metadata);
  if (normalizedCredential) {
    if (normalizedCredential.headers !== undefined) metadata.headers = normalizedCredential.headers;
    if (normalizedCredential.organization !== undefined && normalizedCredential.organization !== null) {
      metadata.organization = normalizedCredential.organization;
    }
    if (normalizedCredential.project !== undefined && normalizedCredential.project !== null) {
      metadata.project = normalizedCredential.project;
    }
    if (normalizedCredential.accountId !== undefined && normalizedCredential.accountId !== null) {
      metadata.accountId = normalizedCredential.accountId;
    }
    if (normalizedCredential.region !== undefined && normalizedCredential.region !== null) {
      metadata.region = normalizedCredential.region;
    }
  }
  const baseCandidate = normalizedCredential?.baseUrl || (effectiveBaseUrl?.trim() || undefined);
  if (baseCandidate) {
    metadata.baseUrl = baseCandidate;
  }
  return metadata;
}

async function updateSettings(request: Request, options?: SettingsRouteOptions) {
  try {
    const userId = await settingsUser(request, options);
    if (!userId) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const parseResult = updateSettingsSchema.safeParse(body);
    if (!parseResult.success) {
      return Response.json(
        { error: 'Invalid settings payload', issues: parseResult.error.issues },
        { status: 400 },
      );
    }

    const input = parseResult.data;
    const baseUrl = input.baseUrl !== undefined ? input.baseUrl : input.base_url;
    const modelId = input.modelId !== undefined ? input.modelId : input.model_id;
    const clientVersion = input.configVersion ?? input.config_version;
    const incomingApiKey =
      input.apiKey !== undefined ? input.apiKey : input.api_key;
    const inputProviderId = input.providerId ?? input.provider_id ?? null;
    const inputAuthType = input.authType ?? input.auth_type ?? null;
    const credentialInput = input.credential;
    const normalizedCredential = normalizeCredentialInput(credentialInput);
    const requestedDefaultLanguage =
      input.defaultLanguage !== undefined ? input.defaultLanguage : input.default_language;
    const requestedDefaultVision =
      input.defaultVision !== undefined ? input.defaultVision : input.default_vision;
    const requestedTaskOverrides =
      input.taskOverrides !== undefined ? input.taskOverrides : input.task_overrides;
    const requestedFallbackPolicy =
      input.fallbackPolicy !== undefined ? input.fallbackPolicy : input.fallback_policy;

    const existing = await getUserAiProviderConfig(userId, options?.db);
    const currentVersion = existing ? existing.config_version : 1;

    const [existingSecret, existingSettings, existingCredentials, existingFallbackPolicy] =
      await Promise.all([
        safeRead(() => getUserAiProviderSecret(userId, options?.db), null),
        safeRead(() => getProviderSettings(userId, options?.db), null),
        safeRead(() => listProviderCredentials(userId, options?.db), [] as AnyRecord[]),
        safeRead(() => getFallbackPolicy(userId, options?.db), null),
      ]);

    const trimmedApiKey =
      typeof incomingApiKey === 'string' ? incomingApiKey.trim() : incomingApiKey;
    const isNewLegacyKey = isRealSecret(trimmedApiKey);

    const credentialApiKey = normalizedCredential?.apiKey;
    const credentialAccessToken = normalizedCredential?.accessToken;
    const effectiveAuthTypeForMirror =
      inputAuthType || normalizedCredential?.authType || null;
    const mirrorSecret =
      credentialApiKey ||
      (effectiveAuthTypeForMirror === 'api_key' ? credentialAccessToken : undefined);
    const keyForLegacyTable = isNewLegacyKey
      ? trimmedApiKey
      : mirrorSecret;

    const targetMode = input.mode || existing?.mode || 'server';
    const targetLegacyBaseUrl =
      baseUrl ||
      existing?.base_url ||
      (inputProviderId ? getProvider(inputProviderId)?.defaultBaseUrl : '') ||
      'https://api.openai.com';

    const legacyCandidateProviderId = detectProviderFromLegacy({
      provider: input.provider,
      baseUrl: baseUrl !== undefined ? baseUrl : existing?.base_url,
      apiKey: isNewLegacyKey ? trimmedApiKey : undefined,
    });
    const existingLegacyProviderId = detectProviderFromLegacy({
      provider: existing?.provider,
      baseUrl: existing?.base_url,
    });
    const resolvedProviderId =
      inputProviderId ||
      legacyCandidateProviderId ||
      existingSettings?.default_language_provider_id ||
      existingLegacyProviderId ||
      null;

    const existingProviderCredentials = resolvedProviderId
      ? existingCredentials.filter(
          (credential) => credential?.provider_id === resolvedProviderId,
        )
      : [];
    const hasExistingV2Credential = existingProviderCredentials.some(
      (credential) => credential?.status !== 'revoked',
    );

    const resolvedAuthTypeCandidate =
      inputAuthType ||
      normalizedCredential?.authType ||
      existingProviderCredentials.find((credential) => credential?.label === 'default')
        ?.auth_type ||
      existingProviderCredentials[0]?.auth_type ||
      (resolvedProviderId ? getProvider(resolvedProviderId)?.authTypes[0] : null) ||
      null;
    if (resolvedProviderId && resolvedAuthTypeCandidate) {
      const definition = getProvider(resolvedProviderId);
      if (definition && !definition.authTypes.includes(resolvedAuthTypeCandidate as AiAuthType)) {
        return Response.json(
          {
            error: 'Invalid settings payload',
            issues: [
              {
                path: ['authType'],
                message: `Authentication type "${resolvedAuthTypeCandidate}" is not supported by ${definition.name}`,
              },
            ],
          },
          { status: 400 },
        );
      }
    }

    if (clientVersion !== undefined && clientVersion !== currentVersion) {
      return Response.json(
        {
          ok: false,
          error: 'Optimistic locking failure: config_version mismatch',
          currentVersion,
        },
        { status: 409 },
      );
    }

    const nextVersion = existing || clientVersion !== undefined ? currentVersion + 1 : 1;

    const hasNewKey = Boolean(keyForLegacyTable);
    if (
      targetMode === 'portal_byok' &&
      !hasNewKey &&
      (incomingApiKey === null ||
        trimmedApiKey === '' ||
        (!existingSecret?.encrypted_api_key && !hasExistingV2Credential))
    ) {
      return Response.json(
        { ok: false, error: 'An API key is required for Portal Encrypted BYOK mode.' },
        { status: 400 },
      );
    }

    const normalizedTaskOverrides = (requestedTaskOverrides ?? []).map((override) => ({
      task: override.task,
      capability: override.capability,
      providerId: override.providerId,
      modelId: override.modelId,
      modelOptions: override.modelOptions ?? {},
    }));

    let normalizedFallbackPolicy: AnyRecord | undefined;
    if (requestedFallbackPolicy) {
      const effectiveChain =
        requestedFallbackPolicy.chain !== undefined
          ? requestedFallbackPolicy.chain
          : normalizeChain(existingFallbackPolicy?.chain);
      const effectiveConsentVersion =
        requestedFallbackPolicy.consentVersion !== undefined
          ? requestedFallbackPolicy.consentVersion
          : existingFallbackPolicy?.consent_version ?? null;
      const effectiveConsentedProviderIds =
        requestedFallbackPolicy.consentedProviderIds !== undefined
          ? requestedFallbackPolicy.consentedProviderIds
          : toStringArray(existingFallbackPolicy?.consented_provider_ids);
      const primaryProviderId =
        resolvedProviderId ||
        existingSettings?.default_language_provider_id ||
        existingLegacyProviderId ||
        null;

      if (requestedFallbackPolicy.enabled) {
        if (!(typeof effectiveConsentVersion === 'number' && effectiveConsentVersion > 0)) {
          return Response.json(
            {
              error: 'Invalid settings payload',
              issues: [
                {
                  path: ['fallbackPolicy', 'consentVersion'],
                  message: 'Enabled fallback requires explicit consentVersion > 0',
                },
              ],
            },
            { status: 400 },
          );
        }
        for (const entry of effectiveChain as AnyRecord[]) {
          const entryProviderId = entry?.providerId ?? entry?.provider_id;
          if (
            entryProviderId &&
            entryProviderId !== primaryProviderId &&
            !effectiveConsentedProviderIds.includes(entryProviderId)
          ) {
            return Response.json(
              {
                error: 'Invalid settings payload',
                issues: [
                  {
                    path: ['fallbackPolicy', 'consentedProviderIds'],
                    message: `Explicit consent is required for fallback provider "${entryProviderId}"`,
                  },
                ],
              },
              { status: 400 },
            );
          }
        }
      }

      normalizedFallbackPolicy = {
        enabled: requestedFallbackPolicy.enabled,
        ...(requestedFallbackPolicy.consentVersion !== undefined
          ? { consentVersion: requestedFallbackPolicy.consentVersion }
          : {}),
        ...(requestedFallbackPolicy.consentAt !== undefined
          ? { consentAt: requestedFallbackPolicy.consentAt }
          : {}),
        ...(requestedFallbackPolicy.consentedProviderIds !== undefined
          ? { consentedProviderIds: requestedFallbackPolicy.consentedProviderIds }
          : {}),
        ...(requestedFallbackPolicy.maxAttempts !== undefined
          ? { maxAttempts: requestedFallbackPolicy.maxAttempts }
          : {}),
        ...(requestedFallbackPolicy.retryOn !== undefined
          ? { retryOn: requestedFallbackPolicy.retryOn }
          : {}),
        ...(requestedFallbackPolicy.cooldownSeconds !== undefined
          ? { cooldownSeconds: requestedFallbackPolicy.cooldownSeconds }
          : {}),
        ...(requestedFallbackPolicy.chain !== undefined
          ? { chain: requestedFallbackPolicy.chain }
          : {}),
      };
    }

    if (keyForLegacyTable) {
      const origin = getOriginFromBaseUrl(targetLegacyBaseUrl);
      const payload = encryptSecret(keyForLegacyTable, userId, origin);
      await saveUserAiProviderSecret(
        {
          user_id: userId,
          encrypted_api_key: payload.encrypted,
          iv: payload.iv,
          auth_tag: payload.authTag,
          key_origin: origin,
          encryption_version: 1,
        },
        options?.db,
      );
    } else if (
      incomingApiKey === null ||
      trimmedApiKey === '' ||
      input.credential === null
    ) {
      await deleteUserAiProviderSecret(userId, options?.db);
    }

    const targetRouting =
      input.routing ||
      (targetMode === 'portal_byok'
        ? 'proxy'
        : targetMode === 'extension_byok' || targetMode === 'local'
        ? 'direct'
        : input.mode === 'server' ? 'server' : existing?.routing || 'server');

    const targetCredSource =
      input.credentialSource ||
      input.credential_source ||
      (targetMode === 'portal_byok'
        ? 'portal'
        : targetMode === 'extension_byok'
        ? 'extension'
        : targetMode === 'local'
        ? 'local'
        : input.mode === 'server' ? 'server' : existing?.credential_source || 'server');

    const updatedConfig = await saveUserAiProviderConfig(
      {
        user_id: userId,
        mode: targetMode,
        provider: input.provider || inputProviderId || existing?.provider || 'server',
        base_url: baseUrl !== undefined ? baseUrl : (existing?.base_url ?? null),
        model_id: modelId !== undefined ? modelId : (existing?.model_id ?? null),
        routing: targetRouting,
        credential_source: targetCredSource,
        config_version: nextVersion,
      },
      options?.db,
    );

    const existingLang =
      existingSettings &&
      (existingSettings.default_language_provider_id ||
        existingSettings.default_language_model_id)
        ? {
            providerId: existingSettings.default_language_provider_id ?? null,
            modelId: existingSettings.default_language_model_id ?? null,
          }
        : null;
    const providerOrModelTouched =
      inputProviderId !== null ||
      input.provider !== undefined ||
      modelId !== undefined ||
      requestedDefaultLanguage !== undefined;

    let nextDefaultLanguage:
      | { providerId: string | null; modelId: string | null }
      | null
      | undefined;
    if (requestedDefaultLanguage !== undefined) {
      nextDefaultLanguage = requestedDefaultLanguage
        ? {
            providerId: requestedDefaultLanguage.providerId,
            modelId: requestedDefaultLanguage.modelId,
          }
        : null;
    } else if (existingLang && !providerOrModelTouched) {
      nextDefaultLanguage = existingLang;
    } else {
      const languageProviderId = resolvedProviderId;
      const languageModelId =
        modelId !== undefined
          ? modelId
          : existingSettings?.default_language_model_id ?? existing?.model_id ?? null;
      if (languageProviderId && languageModelId) {
        nextDefaultLanguage = {
          providerId: languageProviderId,
          modelId: languageModelId,
        };
      } else if (existingLang) {
        nextDefaultLanguage = existingLang;
      }
    }

    const existingVision =
      existingSettings &&
      (existingSettings.default_vision_provider_id ||
        existingSettings.default_vision_model_id)
        ? {
            providerId: existingSettings.default_vision_provider_id ?? null,
            modelId: existingSettings.default_vision_model_id ?? null,
          }
        : null;
    const nextDefaultVision =
      requestedDefaultVision !== undefined
        ? requestedDefaultVision
          ? {
              providerId: requestedDefaultVision.providerId,
              modelId: requestedDefaultVision.modelId,
            }
          : null
        : existingVision;

    await safeWrite(() =>
      upsertProviderSettings(
        userId,
        {
          mode: targetMode,
          config_version: nextVersion,
          ...(nextDefaultLanguage !== undefined
            ? {
                default_language_provider_id: nextDefaultLanguage?.providerId ?? null,
                default_language_model_id: nextDefaultLanguage?.modelId ?? null,
              }
            : {}),
          ...(nextDefaultVision !== undefined
            ? {
                default_vision_provider_id: nextDefaultVision?.providerId ?? null,
                default_vision_model_id: nextDefaultVision?.modelId ?? null,
              }
            : {}),
        },
        options?.db,
      ),
    );

    const providerDefinition = resolvedProviderId ? getProvider(resolvedProviderId) : undefined;
    const effectiveAuthType =
      resolvedAuthTypeCandidate ||
      (providerDefinition?.isLocal ? 'none' : providerDefinition?.authTypes[0] ?? 'api_key');
    const existingDefaultCredential =
      existingProviderCredentials.find(
        (credential) => credential?.label === (normalizedCredential?.label || 'default'),
      ) ||
      existingProviderCredentials.find((credential) => credential?.label === 'default') ||
      existingProviderCredentials[0] ||
      null;

    if (input.credential === null) {
      if (resolvedProviderId) {
        await deleteProviderCredentials(
          userId,
          resolvedProviderId,
          options?.db,
          existingCredentials,
        );
      }
    } else {
      let newV2Secret: string | undefined;
      let v2Metadata: Record<string, unknown> = {};
      let v2ExpiresAt: string | null | undefined = undefined;
      const v2Label = normalizedCredential?.label || 'default';

      const effectiveCustomBaseUrl =
        (typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined) ||
        normalizedCredential?.baseUrl ||
        (typeof existing?.base_url === 'string' && existing.base_url.trim()
          ? existing.base_url.trim()
          : undefined);

      if (normalizedCredential) {
        newV2Secret = isRealSecret(credentialApiKey)
          ? credentialApiKey
          : isRealSecret(credentialAccessToken)
          ? credentialAccessToken
          : undefined;
        v2Metadata = buildCredentialMetadata(
          normalizedCredential,
          existingDefaultCredential,
          resolvedProviderId === 'custom' || (baseUrl && baseUrl.trim())
            ? effectiveCustomBaseUrl
            : undefined,
        );
        v2ExpiresAt =
          normalizedCredential.expiresAt !== undefined
            ? normalizedCredential.expiresAt
            : existingDefaultCredential?.expires_at ?? null;
      } else if (isNewLegacyKey && isRealSecret(trimmedApiKey)) {
        newV2Secret = trimmedApiKey;
        v2Metadata = buildCredentialMetadata(
          null,
          existingDefaultCredential,
          resolvedProviderId === 'custom' || (baseUrl && baseUrl.trim())
            ? effectiveCustomBaseUrl
            : undefined,
        );
        v2ExpiresAt = existingDefaultCredential?.expires_at ?? null;
      }

      if (resolvedProviderId === 'custom' && effectiveCustomBaseUrl && targetMode !== 'server') {
        await safeWrite(() =>
          upsertCustomProviderRow(
            userId,
            resolvedProviderId,
            effectiveCustomBaseUrl,
            (v2Metadata.headers as Record<string, string> | undefined) ??
              normalizedCredential?.headers,
            normalizedCredential?.label,
            options?.db,
          ),
        );
      }

      if (newV2Secret && resolvedProviderId) {
        const originBase =
          baseUrl ||
          existing?.base_url ||
          providerDefinition?.defaultBaseUrl ||
          targetLegacyBaseUrl;
        const origin = getOriginFromBaseUrl(originBase);
        const aadContext = {
          userId,
          providerId: resolvedProviderId,
          authType: effectiveAuthType,
          origin,
        };
        await safeWrite(() =>
          saveProviderCredential(
            userId,
            {
              provider_id: resolvedProviderId,
              auth_type: effectiveAuthType as AiAuthType,
              label: v2Label,
              secret: newV2Secret,
              non_secret_metadata: v2Metadata,
              ...(v2ExpiresAt !== undefined ? { expires_at: v2ExpiresAt } : {}),
            },
            aadContext as any,
            options?.db,
          ),
        );
        // Audit log: credential saved
        await writeAuditLog(options?.db, {
          actor: userId,
          action: 'credential.saved',
          entity: 'ai_provider_credentials',
          entityId: resolvedProviderId,
          metadata: { authType: effectiveAuthType, label: v2Label },
        });
      }
    }

    if (requestedTaskOverrides !== undefined) {
      await deleteAllTaskOverrides(userId, options?.db);
      for (const override of normalizedTaskOverrides) {
        await safeWrite(() =>
          saveTaskOverride(
            userId,
            {
              task: override.task,
              capability: override.capability,
              provider_id: override.providerId,
              model_id: override.modelId,
              model_options: override.modelOptions,
            },
            options?.db,
          ),
        );
      }
    }

    if (requestedFallbackPolicy !== undefined && normalizedFallbackPolicy) {
      const fallbackPatch: AnyRecord = { ...normalizedFallbackPolicy };
      if (
        fallbackPatch.enabled &&
        fallbackPatch.consentVersion !== undefined &&
        fallbackPatch.consentAt === undefined
      ) {
        fallbackPatch.consentAt = existingFallbackPolicy?.consent_at ?? new Date().toISOString();
      }
      await safeWrite(() => saveFallbackPolicy(userId, fallbackPatch, options?.db));
      // Audit log: fallback policy saved
      await writeAuditLog(options?.db, {
        actor: userId,
        action: 'fallback_policy.saved',
        entity: 'ai_fallback_policies',
        entityId: resolvedProviderId ?? 'unknown',
        metadata: { enabled: fallbackPatch.enabled, consentVersion: fallbackPatch.consentVersion },
      });
    }

    const payload = await buildSettingsPayload(userId, options?.db);
    return Response.json({
      ok: true,
      ...payload,
      configVersion: updatedConfig?.config_version ?? payload.configVersion,
      mode: updatedConfig?.mode ?? payload.mode,
      provider: updatedConfig?.provider ?? payload.provider,
      baseUrl: updatedConfig?.base_url ?? payload.baseUrl,
      modelId: updatedConfig?.model_id ?? payload.modelId,
      routing: updatedConfig?.routing ?? payload.routing,
      credentialSource: updatedConfig?.credential_source ?? payload.credentialSource,
    });
  } catch (err: any) {
    console.error('PUT /api/extension/ai/settings error:', sanitizeError(err));
    return Response.json(
      { ok: false, error: sanitizeError(err) || 'Failed to save AI settings' },
      { status: 500 },
    );
  }
}

export async function getExtensionAiSettings(request: Request, options?: SettingsRouteOptions) {
  return settingsResponse(request, await readSettings(request, options));
}

export async function putExtensionAiSettings(request: Request, options?: SettingsRouteOptions) {
  return settingsResponse(request, await updateSettings(request, options));
}
