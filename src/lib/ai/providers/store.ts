import {
  decryptSecretVersioned,
  encryptSecretVersioned,
  type VersionedSecretRecord,
} from '../encryption';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AiProviderMode = 'server' | 'portal_byok' | 'extension_byok' | 'local' | (string & {});
export type AiAuthType =
  | 'api_key'
  | 'oauth_pkce'
  | 'service_account'
  | 'entra_id'
  | 'aws_sigv4'
  | 'none';
export type AiCredentialStatus = 'active' | 'expired' | 'revoked' | 'invalid';
export type AiCapability = 'language' | 'vision' | 'embedding';
export type AiModelAccessibility = 'unknown' | 'verified' | 'verified_denied';
export type AiProviderHealthStatus = 'healthy' | 'degraded' | 'cooldown';

export interface AiProviderSettings {
  user_id: string;
  mode: AiProviderMode;
  default_language_provider_id: string | null;
  default_language_model_id: string | null;
  default_vision_provider_id: string | null;
  default_vision_model_id: string | null;
  embedding_profile_id: string;
  config_version: number;
  legacy_imported: boolean;
  created_at: string;
  updated_at: string;
}

export type AiProviderSettingsPatch = Partial<
  Pick<
    AiProviderSettings,
    | 'mode'
    | 'default_language_provider_id'
    | 'default_language_model_id'
    | 'default_vision_provider_id'
    | 'default_vision_model_id'
    | 'embedding_profile_id'
    | 'config_version'
    | 'legacy_imported'
  >
> & {
  defaultLanguageProviderId?: string | null;
  defaultLanguageModelId?: string | null;
  defaultVisionProviderId?: string | null;
  defaultVisionModelId?: string | null;
  embeddingProfileId?: string;
  configVersion?: number;
  legacyImported?: boolean;
};

export interface AiProviderCredential {
  id: string;
  user_id: string;
  provider_id: string;
  auth_type: AiAuthType;
  label: string;
  non_secret_metadata: Record<string, unknown>;
  encrypted_payload: string;
  iv: string;
  auth_tag: string;
  key_origin: string;
  encryption_version: number;
  masked_hint: string | null;
  status: AiCredentialStatus;
  expires_at: string | null;
  last_refresh_at: string | null;
  last_refresh_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaveProviderCredentialInput {
  id?: string;
  provider_id?: string;
  providerId?: string;
  auth_type?: AiAuthType;
  authType?: AiAuthType;
  label?: string;
  non_secret_metadata?: Record<string, unknown>;
  nonSecretMetadata?: Record<string, unknown>;
  /** Plaintext secret to encrypt as encryption_version 2. Never logged or stored. */
  secret?: string;
  plaintext?: string;
  /** Optional pre-encrypted envelope (encryption_version defaults to 2). */
  encrypted_payload?: string;
  encryptedPayload?: string;
  encrypted?: string;
  iv?: string;
  auth_tag?: string;
  authTag?: string;
  key_origin?: string;
  keyOrigin?: string;
  encryption_version?: number;
  encryptionVersion?: number;
  masked_hint?: string | null;
  maskedHint?: string | null;
  status?: AiCredentialStatus;
  expires_at?: string | null;
  expiresAt?: string | null;
  last_refresh_at?: string | null;
  lastRefreshAt?: string | null;
  last_refresh_error?: string | null;
  lastRefreshError?: string | null;
}

export type CredentialAadContext =
  | string
  | {
      origin?: string;
      key_origin?: string;
      provider_id?: string;
      providerId?: string;
      auth_type?: string;
      authType?: string;
    };

export interface AiTaskOverride {
  user_id: string;
  task: string;
  capability: AiCapability;
  provider_id: string | null;
  model_id: string | null;
  model_options: Record<string, unknown>;
  updated_at: string;
}

export interface SaveTaskOverrideInput {
  task: string;
  capability: AiCapability;
  provider_id?: string | null;
  providerId?: string | null;
  model_id?: string | null;
  modelId?: string | null;
  model_options?: Record<string, unknown>;
  modelOptions?: Record<string, unknown>;
}

export interface AiFallbackPolicy {
  user_id: string;
  enabled: boolean;
  consent_version: number | null;
  consent_at: string | null;
  consented_provider_ids: string[];
  max_attempts: number;
  retry_on: string[];
  cooldown_seconds: number;
  chain: unknown[];
  updated_at: string;
}

export interface AiFallbackPolicyPatch {
  enabled?: boolean;
  consent_version?: number | null;
  consentVersion?: number | null;
  consent_at?: string | null;
  consentAt?: string | null;
  consented_provider_ids?: string[];
  consentedProviderIds?: string[];
  max_attempts?: number;
  maxAttempts?: number;
  retry_on?: string[];
  retryOn?: string[];
  cooldown_seconds?: number;
  cooldownSeconds?: number;
  chain?: unknown[];
}

export interface AiCustomProvider {
  id: string;
  user_id: string;
  label: string;
  provider_id: string;
  api_style: string;
  base_url: string;
  default_headers: Record<string, unknown>;
  discovered_models: unknown[];
  last_discovered_at: string | null;
  last_discovery_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiModelAccess {
  user_id: string;
  provider_id: string;
  model_id: string;
  credential_id: string | null;
  accessibility: AiModelAccessibility;
  accessibility_source: string | null;
  verified_at: string | null;
  last_error_code: string | null;
  updated_at: string;
}

export interface RecordModelAccessInput {
  provider_id?: string;
  providerId?: string;
  model_id?: string;
  modelId?: string;
  credential_id?: string | null;
  credentialId?: string | null;
  accessibility?: AiModelAccessibility;
  accessibility_source?: string | null;
  accessibilitySource?: string | null;
  verified_at?: string | null;
  verifiedAt?: string | null;
  last_error_code?: string | null;
  lastErrorCode?: string | null;
}

export interface AiRequestEvent {
  id: string;
  user_id: string;
  task: string | null;
  capability: string | null;
  selected_provider_id: string | null;
  selected_model_id: string | null;
  attempt_index: number;
  attempt_provider_id: string | null;
  attempt_model_id: string | null;
  status: string | null;
  error_code: string | null;
  http_status: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  estimated_cost_usd: number | string | null;
  price_snapshot: Record<string, unknown> | null;
  latency_ms: number | null;
  time_to_first_token_ms: number | null;
  fallback_used: boolean;
  consent_version: number | null;
  reservation_id: string | null;
  created_at: string;
}

export interface RecordAiRequestEventInput extends Partial<Omit<AiRequestEvent, 'id' | 'user_id'>> {
  id?: string;
  selectedProviderId?: string | null;
  selectedModelId?: string | null;
  attemptIndex?: number;
  attemptProviderId?: string | null;
  attemptModelId?: string | null;
  errorCode?: string | null;
  httpStatus?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  estimatedCostUsd?: number | string | null;
  priceSnapshot?: Record<string, unknown> | null;
  latencyMs?: number | null;
  timeToFirstTokenMs?: number | null;
  fallbackUsed?: boolean;
  consentVersion?: number | null;
  reservationId?: string | null;
  createdAt?: string;
}

export interface AiProviderHealth {
  id: string;
  user_id: string | null;
  provider_id: string;
  credential_id: string | null;
  status: AiProviderHealthStatus;
  consecutive_failures: number;
  cooldown_until: string | null;
  half_open: boolean;
  last_error_code: string | null;
  last_failure_at: string | null;
  last_success_at: string | null;
  updated_at: string;
}

export interface RecordProviderHealthInput {
  provider_id?: string;
  providerId?: string;
  credential_id?: string | null;
  credentialId?: string | null;
  status?: AiProviderHealthStatus;
  consecutive_failures?: number;
  consecutiveFailures?: number;
  cooldown_until?: string | null;
  cooldownUntil?: string | null;
  half_open?: boolean;
  halfOpen?: boolean;
  last_error_code?: string | null;
  lastErrorCode?: string | null;
  last_failure_at?: string | null;
  lastFailureAt?: string | null;
  last_success_at?: string | null;
  lastSuccessAt?: string | null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

type AnyRecord = Record<string, any>;

const JSON_COLUMNS = new Set([
  'non_secret_metadata',
  'model_options',
  'chain',
  'default_headers',
  'discovered_models',
  'price_snapshot',
]);

const TEXT_ARRAY_COLUMNS = new Set(['consented_provider_ids', 'retry_on']);

function hasQuery(client: unknown): boolean {
  return Boolean(client && typeof (client as { query?: unknown }).query === 'function');
}

function ensureRestClient(client: unknown): asserts client is { from: (table: string) => any } {
  if (!client || typeof (client as { from?: unknown }).from !== 'function') {
    throw new Error('A database client with .query() or .from() is required.');
  }
}

async function resolveDb(db?: unknown): Promise<any> {
  if (db) return db;
  const mod = await import('../../db/admin');
  return mod.database();
}

export function isMissingTableError(error: unknown): boolean {
  if (!error) return false;
  const err = error as { code?: string; message?: string };
  const code = String(err.code ?? '');
  if (code === '42P01' || code === 'PGRST205') return true;
  const message = String(err.message ?? error);
  if (/permission denied/i.test(message)) return false;
  return (
    /relation\s+"?[\w.]+"?\s+does not exist/i.test(message) ||
    /could not find the table/i.test(message) ||
    /schema cache/i.test(message) ||
    /no such table/i.test(message)
  );
}

function isMissingOrNoRowError(error: unknown): boolean {
  if (isMissingTableError(error)) return true;
  const code = String((error as { code?: string } | undefined)?.code ?? '');
  return code === 'PGRST116';
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function toPgTextArrayLiteral(values: unknown[]): string {
  const escaped = values.map((value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  });
  return `{${escaped.join(',')}}`;
}

function toSqlValue(column: string, value: any): any {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (JSON_COLUMNS.has(column)) {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (TEXT_ARRAY_COLUMNS.has(column)) {
    return Array.isArray(value) ? toPgTextArrayLiteral(value) : value;
  }
  return value;
}

async function rawSelectRows(client: any, sql: string, params: unknown[]): Promise<any[]> {
  try {
    const res = await client.query(sql, params);
    if (res?.error) {
      if (isMissingTableError(res.error)) return [];
      throw res.error;
    }
    return res?.rows ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

async function rawSelectOne(client: any, sql: string, params: unknown[]): Promise<any | null> {
  const rows = await rawSelectRows(client, sql, params);
  return rows[0] ?? null;
}

async function rawWriteOne(client: any, sql: string, params: unknown[]): Promise<any | null> {
  try {
    const res = await client.query(sql, params);
    if (res?.error) {
      if (isMissingTableError(res.error)) return null;
      throw res.error;
    }
    return res?.rows?.[0] ?? null;
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

async function rawInsertOne(client: any, table: string, row: AnyRecord): Promise<any | null> {
  const entries = Object.entries(row).filter(([, value]) => value !== undefined);
  const columns = entries.map(([column]) => column);
  const placeholders = entries.map((_, index) => `$${index + 1}`);
  const values = entries.map(([column, value]) => toSqlValue(column, value));
  const sql = `INSERT INTO public.${table} (${columns.map(quoteIdent).join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
  return rawWriteOne(client, sql, values);
}

async function rawUpsertOne(
  client: any,
  table: string,
  row: AnyRecord,
  conflictColumns: string[],
  updateColumns: string[],
): Promise<any | null> {
  const entries = Object.entries(row).filter(([, value]) => value !== undefined);
  const columns = entries.map(([column]) => column);
  const values = entries.map(([column, value]) => toSqlValue(column, value));
  const placeholders = entries.map((_, index) => `$${index + 1}`);
  const updates = updateColumns.filter((column) => columns.includes(column));
  let sql = `INSERT INTO public.${table} (${columns.map(quoteIdent).join(', ')}) VALUES (${placeholders.join(', ')}) ON CONFLICT (${conflictColumns.map(quoteIdent).join(', ')})`;
  if (updates.length > 0) {
    sql += ` DO UPDATE SET ${updates
      .map((column) => `${quoteIdent(column)} = EXCLUDED.${quoteIdent(column)}`)
      .join(', ')}`;
  } else {
    sql += ' DO NOTHING';
  }
  sql += ' RETURNING *';
  return rawWriteOne(client, sql, values);
}

async function restUpsertOne(
  client: any,
  table: string,
  row: AnyRecord,
  onConflict?: string,
): Promise<any | null> {
  const cleaned = Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
  const query = client.from(table);
  const upserted = onConflict
    ? query.upsert(cleaned, { onConflict })
    : query.upsert(cleaned);
  const { data, error } = await upserted.select('*').single();
  if (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
  return data ?? null;
}

async function restInsertOne(client: any, table: string, row: AnyRecord): Promise<any | null> {
  const cleaned = Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
  const { data, error } = await client.from(table).insert(cleaned).select('*').single();
  if (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
  return data ?? null;
}

function readValue(input: AnyRecord | null | undefined, snake: string, camel?: string): any {
  if (!input || typeof input !== 'object') return undefined;
  if (input[snake] !== undefined) return input[snake];
  if (camel && input[camel] !== undefined) return input[camel];
  return undefined;
}

function pickFields(
  input: AnyRecord | null | undefined,
  specs: ReadonlyArray<readonly [string, string?]>,
): AnyRecord {
  const out: AnyRecord = {};
  for (const [snake, camel] of specs) {
    const value = readValue(input, snake, camel);
    if (value !== undefined) out[snake] = value;
  }
  return out;
}

export function maskSecretHint(secret: string): string {
  if (typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  if (trimmed.length <= 12) return `••••${trimmed.slice(-4)}`;
  if (trimmed.startsWith('sk-or-')) return `sk-or-••••${trimmed.slice(-4)}`;
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}

function resolveCredentialOrigin(
  aadContext: CredentialAadContext | undefined,
  input: SaveProviderCredentialInput,
  providerId: string,
  authType: string,
): string {
  if (typeof aadContext === 'string' && aadContext.trim()) {
    return aadContext.trim();
  }
  if (aadContext && typeof aadContext === 'object') {
    const contextProvider = aadContext.providerId ?? aadContext.provider_id;
    if (contextProvider && contextProvider !== providerId) {
      throw new Error('aadContext providerId does not match credential provider_id');
    }
    const contextAuth = aadContext.authType ?? aadContext.auth_type;
    if (contextAuth && contextAuth !== authType) {
      throw new Error('aadContext authType does not match credential auth_type');
    }
    const origin = aadContext.origin ?? aadContext.key_origin;
    if (typeof origin === 'string' && origin.trim()) return origin.trim();
  }
  const inputOrigin = readValue(input as AnyRecord, 'key_origin', 'keyOrigin');
  if (typeof inputOrigin === 'string' && inputOrigin.trim()) return inputOrigin.trim();
  return providerId;
}

// ---------------------------------------------------------------------------
// Provider settings
// ---------------------------------------------------------------------------

const SETTINGS_FIELD_SPECS = [
  ['mode'],
  ['default_language_provider_id', 'defaultLanguageProviderId'],
  ['default_language_model_id', 'defaultLanguageModelId'],
  ['default_vision_provider_id', 'defaultVisionProviderId'],
  ['default_vision_model_id', 'defaultVisionModelId'],
  ['embedding_profile_id', 'embeddingProfileId'],
  ['config_version', 'configVersion'],
  ['legacy_imported', 'legacyImported'],
] as const;

export async function getProviderSettings(
  userId: string,
  db?: unknown,
): Promise<AiProviderSettings | null> {
  const client = await resolveDb(db);
  if (hasQuery(client)) {
    return rawSelectOne(
      client,
      `SELECT * FROM public.ai_provider_settings WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
  }
  ensureRestClient(client);
  const { data, error } = await client
    .from('ai_provider_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    if (isMissingOrNoRowError(error)) return null;
    throw error;
  }
  return data ?? null;
}

export async function upsertProviderSettings(
  userId: string,
  patch: AiProviderSettingsPatch,
  db?: unknown,
): Promise<AiProviderSettings | null> {
  const client = await resolveDb(db);
  const now = new Date().toISOString();
  const fields = pickFields(patch as AnyRecord, SETTINGS_FIELD_SPECS);
  const row: AnyRecord = { user_id: userId, ...fields, updated_at: now };

  if (hasQuery(client)) {
    return rawUpsertOne(
      client,
      'ai_provider_settings',
      row,
      ['user_id'],
      [...Object.keys(fields), 'updated_at'],
    );
  }
  ensureRestClient(client);
  return restUpsertOne(client, 'ai_provider_settings', row, 'user_id');
}

// ---------------------------------------------------------------------------
// Provider credentials
// ---------------------------------------------------------------------------

const CREDENTIAL_UPDATE_COLUMNS = [
  'non_secret_metadata',
  'encrypted_payload',
  'iv',
  'auth_tag',
  'key_origin',
  'encryption_version',
  'masked_hint',
  'status',
  'expires_at',
  'last_refresh_at',
  'last_refresh_error',
  'updated_at',
];

export async function listProviderCredentials(
  userId: string,
  db?: unknown,
): Promise<AiProviderCredential[]> {
  const client = await resolveDb(db);
  if (hasQuery(client)) {
    const rows = await rawSelectRows(
      client,
      `SELECT * FROM public.ai_provider_credentials WHERE user_id = $1 ORDER BY created_at ASC`,
      [userId],
    );
    return rows as AiProviderCredential[];
  }
  ensureRestClient(client);
  const { data, error } = await client
    .from('ai_provider_credentials')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data ?? []) as AiProviderCredential[];
}

export async function getProviderCredential(
  userId: string,
  providerId: string,
  authType?: string | null | unknown,
  db?: unknown,
): Promise<AiProviderCredential | null> {
  let effectiveAuthType = authType as string | null | undefined;
  let effectiveDb = db;
  if (authType && typeof authType === 'object') {
    effectiveDb = authType;
    effectiveAuthType = undefined;
  }
  const client = await resolveDb(effectiveDb);

  if (hasQuery(client)) {
    const params: unknown[] = [userId, providerId];
    let sql = `SELECT * FROM public.ai_provider_credentials WHERE user_id = $1 AND provider_id = $2`;
    if (effectiveAuthType) {
      params.push(effectiveAuthType);
      sql += ` AND auth_type = $${params.length}`;
    }
    sql += ` ORDER BY (label = 'default') DESC, updated_at DESC LIMIT 1`;
    return rawSelectOne(client, sql, params);
  }

  ensureRestClient(client);
  let query = client
    .from('ai_provider_credentials')
    .select('*')
    .eq('user_id', userId)
    .eq('provider_id', providerId);
  if (effectiveAuthType) query = query.eq('auth_type', effectiveAuthType);
  const { data, error } = await query
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (isMissingOrNoRowError(error)) return null;
    throw error;
  }
  return data ?? null;
}

export async function saveProviderCredential(
  userId: string,
  input: SaveProviderCredentialInput,
  aadContext?: CredentialAadContext,
  db?: unknown,
): Promise<AiProviderCredential | null> {
  const client = await resolveDb(db);
  const rawInput = (input ?? {}) as AnyRecord;
  const providerId = String(readValue(rawInput, 'provider_id', 'providerId') ?? '').trim();
  const authType = String(readValue(rawInput, 'auth_type', 'authType') ?? '').trim();
  if (!providerId) throw new Error('provider_id is required to save a provider credential');
  if (!authType) throw new Error('auth_type is required to save a provider credential');

  const labelRaw = readValue(rawInput, 'label');
  const label = String(labelRaw ?? 'default').trim() || 'default';
  const nonSecretMetadata = readValue(rawInput, 'non_secret_metadata', 'nonSecretMetadata') ?? {};
  const plaintext = readValue(rawInput, 'secret') ?? readValue(rawInput, 'plaintext');
  const preEncrypted =
    readValue(rawInput, 'encrypted_payload', 'encryptedPayload') ??
    readValue(rawInput, 'encrypted');
  const preIv = readValue(rawInput, 'iv');
  const preTag = readValue(rawInput, 'auth_tag', 'authTag');
  const inputHint = readValue(rawInput, 'masked_hint', 'maskedHint');
  const otherAadContext =
    aadContext && typeof aadContext === 'object' ? aadContext : undefined;
  if (otherAadContext) {
    const ctxProvider = otherAadContext.providerId ?? otherAadContext.provider_id;
    if (ctxProvider && ctxProvider !== providerId) {
      throw new Error('aadContext providerId does not match credential provider_id');
    }
    const ctxAuth = otherAadContext.authType ?? otherAadContext.auth_type;
    if (ctxAuth && ctxAuth !== authType) {
      throw new Error('aadContext authType does not match credential auth_type');
    }
  }

  let encryptedPayload: string;
  let iv: string;
  let authTag: string;
  let keyOrigin: string;
  let encryptionVersion: number;
  let maskedHint: string | null;

  if (typeof plaintext === 'string') {
    keyOrigin = resolveCredentialOrigin(aadContext, input, providerId, authType);
    const encrypted = encryptSecretVersioned(
      plaintext,
      userId,
      providerId,
      authType,
      keyOrigin,
    );
    encryptedPayload = encrypted.encrypted;
    iv = encrypted.iv;
    authTag = encrypted.authTag;
    encryptionVersion = encrypted.encryptionVersion;
    maskedHint = inputHint !== undefined ? (inputHint as string | null) : maskSecretHint(plaintext);
  } else if (typeof preEncrypted === 'string' && preEncrypted.length > 0) {
    if (typeof preIv !== 'string' || !preIv) {
      throw new Error('iv is required with a pre-encrypted credential payload');
    }
    if (typeof preTag !== 'string' || !preTag) {
      throw new Error('auth_tag is required with a pre-encrypted credential payload');
    }
    keyOrigin = resolveCredentialOrigin(aadContext, input, providerId, authType);
    encryptedPayload = preEncrypted;
    iv = preIv;
    authTag = preTag;
    encryptionVersion = Number(readValue(rawInput, 'encryption_version', 'encryptionVersion') ?? 2);
    maskedHint = inputHint !== undefined ? (inputHint as string | null) : null;
  } else {
    throw new Error(
      'saveProviderCredential requires a plaintext secret or a pre-encrypted payload',
    );
  }

  const now = new Date().toISOString();
  const row: AnyRecord = {
    user_id: userId,
    provider_id: providerId,
    auth_type: authType,
    label,
    non_secret_metadata: nonSecretMetadata,
    encrypted_payload: encryptedPayload,
    iv,
    auth_tag: authTag,
    key_origin: keyOrigin,
    encryption_version: encryptionVersion,
    masked_hint: maskedHint,
    status: readValue(rawInput, 'status') ?? 'active',
    expires_at: readValue(rawInput, 'expires_at', 'expiresAt') ?? null,
    last_refresh_at: readValue(rawInput, 'last_refresh_at', 'lastRefreshAt') ?? null,
    last_refresh_error: readValue(rawInput, 'last_refresh_error', 'lastRefreshError') ?? null,
    updated_at: now,
  };
  const id = readValue(rawInput, 'id');
  if (id) row.id = id;

  if (hasQuery(client)) {
    return rawUpsertOne(
      client,
      'ai_provider_credentials',
      row,
      ['user_id', 'provider_id', 'auth_type', 'label'],
      CREDENTIAL_UPDATE_COLUMNS,
    );
  }
  ensureRestClient(client);
  return restUpsertOne(
    client,
    'ai_provider_credentials',
    row,
    'user_id,provider_id,auth_type,label',
  );
}

export function decryptProviderCredentialSecret(
  record: VersionedSecretRecord | AiProviderCredential,
  userId: string,
  providerId?: string | null,
  authType?: string | null,
  origin?: string | null,
  keyOverride?: string | Buffer,
): string {
  const normalized = record as VersionedSecretRecord & Partial<AiProviderCredential>;
  const resolvedProviderId = providerId ?? normalized.provider_id ?? null;
  const resolvedAuthType = authType ?? normalized.auth_type ?? null;
  const resolvedOrigin = origin ?? normalized.key_origin ?? null;
  return decryptSecretVersioned(
    normalized,
    userId,
    resolvedProviderId,
    resolvedAuthType,
    resolvedOrigin,
    keyOverride,
  );
}

export async function deleteProviderCredential(
  userId: string,
  id: string,
  db?: unknown,
): Promise<boolean> {
  const client = await resolveDb(db);
  if (hasQuery(client)) {
    try {
      const res = await client.query(
        `DELETE FROM public.ai_provider_credentials WHERE user_id = $1 AND id = $2 RETURNING id`,
        [userId, id],
      );
      if (res?.error) {
        if (isMissingTableError(res.error)) return false;
        throw res.error;
      }
      return (res?.rows ?? []).length > 0;
    } catch (err) {
      if (isMissingTableError(err)) return false;
      throw err;
    }
  }
  ensureRestClient(client);
  const { data, error } = await client
    .from('ai_provider_credentials')
    .delete()
    .eq('user_id', userId)
    .eq('id', id)
    .select('id');
  if (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
  return Array.isArray(data) && data.length > 0;
}

// ---------------------------------------------------------------------------
// Task overrides
// ---------------------------------------------------------------------------

export async function getTaskOverrides(
  userId: string,
  db?: unknown,
): Promise<AiTaskOverride[]> {
  const client = await resolveDb(db);
  if (hasQuery(client)) {
    const rows = await rawSelectRows(
      client,
      `SELECT * FROM public.ai_task_overrides WHERE user_id = $1 ORDER BY task ASC, capability ASC`,
      [userId],
    );
    return rows as AiTaskOverride[];
  }
  ensureRestClient(client);
  const { data, error } = await client
    .from('ai_task_overrides')
    .select('*')
    .eq('user_id', userId)
    .order('task', { ascending: true })
    .order('capability', { ascending: true });
  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return (data ?? []) as AiTaskOverride[];
}

export async function saveTaskOverride(
  userId: string,
  input: SaveTaskOverrideInput,
  db?: unknown,
): Promise<AiTaskOverride | null> {
  const client = await resolveDb(db);
  const rawInput = (input ?? {}) as AnyRecord;
  const task = String(readValue(rawInput, 'task') ?? '').trim();
  const capability = String(readValue(rawInput, 'capability') ?? '').trim();
  if (!task) throw new Error('task is required to save a task override');
  if (!capability) throw new Error('capability is required to save a task override');

  const now = new Date().toISOString();
  const row: AnyRecord = {
    user_id: userId,
    task,
    capability,
    provider_id: readValue(rawInput, 'provider_id', 'providerId') ?? null,
    model_id: readValue(rawInput, 'model_id', 'modelId') ?? null,
    model_options: readValue(rawInput, 'model_options', 'modelOptions') ?? {},
    updated_at: now,
  };

  if (hasQuery(client)) {
    return rawUpsertOne(
      client,
      'ai_task_overrides',
      row,
      ['user_id', 'task', 'capability'],
      ['provider_id', 'model_id', 'model_options', 'updated_at'],
    );
  }
  ensureRestClient(client);
  return restUpsertOne(client, 'ai_task_overrides', row, 'user_id,task,capability');
}

// ---------------------------------------------------------------------------
// Fallback policy
// ---------------------------------------------------------------------------

const FALLBACK_FIELD_SPECS = [
  ['enabled'],
  ['consent_version', 'consentVersion'],
  ['consent_at', 'consentAt'],
  ['consented_provider_ids', 'consentedProviderIds'],
  ['max_attempts', 'maxAttempts'],
  ['retry_on', 'retryOn'],
  ['cooldown_seconds', 'cooldownSeconds'],
  ['chain'],
] as const;

export async function getFallbackPolicy(
  userId: string,
  db?: unknown,
): Promise<AiFallbackPolicy | null> {
  const client = await resolveDb(db);
  if (hasQuery(client)) {
    return rawSelectOne(
      client,
      `SELECT * FROM public.ai_fallback_policies WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
  }
  ensureRestClient(client);
  const { data, error } = await client
    .from('ai_fallback_policies')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    if (isMissingOrNoRowError(error)) return null;
    throw error;
  }
  return data ?? null;
}

export async function saveFallbackPolicy(
  userId: string,
  patch: AiFallbackPolicyPatch,
  db?: unknown,
): Promise<AiFallbackPolicy | null> {
  const client = await resolveDb(db);
  const now = new Date().toISOString();
  const fields = pickFields(patch as AnyRecord, FALLBACK_FIELD_SPECS);
  const row: AnyRecord = { user_id: userId, ...fields, updated_at: now };

  if (hasQuery(client)) {
    return rawUpsertOne(
      client,
      'ai_fallback_policies',
      row,
      ['user_id'],
      [...Object.keys(fields), 'updated_at'],
    );
  }
  ensureRestClient(client);
  return restUpsertOne(client, 'ai_fallback_policies', row, 'user_id');
}

// ---------------------------------------------------------------------------
// Model access cache
// ---------------------------------------------------------------------------

const MODEL_ACCESS_FIELD_SPECS = [
  ['credential_id', 'credentialId'],
  ['accessibility'],
  ['accessibility_source', 'accessibilitySource'],
  ['verified_at', 'verifiedAt'],
  ['last_error_code', 'lastErrorCode'],
] as const;

export async function recordModelAccess(
  userId: string,
  input: RecordModelAccessInput,
  db?: unknown,
): Promise<AiModelAccess | null> {
  const client = await resolveDb(db);
  const rawInput = (input ?? {}) as AnyRecord;
  const providerId = String(readValue(rawInput, 'provider_id', 'providerId') ?? '').trim();
  const modelId = String(readValue(rawInput, 'model_id', 'modelId') ?? '').trim();
  if (!providerId) throw new Error('provider_id is required to record model access');
  if (!modelId) throw new Error('model_id is required to record model access');

  const now = new Date().toISOString();
  const fields = pickFields(rawInput, MODEL_ACCESS_FIELD_SPECS);
  const row: AnyRecord = {
    user_id: userId,
    provider_id: providerId,
    model_id: modelId,
    ...fields,
    updated_at: now,
  };

  if (hasQuery(client)) {
    return rawUpsertOne(
      client,
      'ai_model_access',
      row,
      ['user_id', 'provider_id', 'model_id'],
      [...Object.keys(fields), 'updated_at'],
    );
  }
  ensureRestClient(client);
  return restUpsertOne(client, 'ai_model_access', row, 'user_id,provider_id,model_id');
}

export async function getModelAccessMap(
  userId: string,
  providerId: string,
  db?: unknown,
): Promise<Map<string, AiModelAccess>> {
  const client = await resolveDb(db);
  let rows: AiModelAccess[];
  if (hasQuery(client)) {
    rows = (await rawSelectRows(
      client,
      `SELECT * FROM public.ai_model_access WHERE user_id = $1 AND provider_id = $2 ORDER BY model_id ASC`,
      [userId, providerId],
    )) as AiModelAccess[];
  } else {
    ensureRestClient(client);
    const { data, error } = await client
      .from('ai_model_access')
      .select('*')
      .eq('user_id', userId)
      .eq('provider_id', providerId)
      .order('model_id', { ascending: true });
    if (error) {
      if (isMissingTableError(error)) return new Map();
      throw error;
    }
    rows = (data ?? []) as AiModelAccess[];
  }
  const map = new Map<string, AiModelAccess>();
  for (const row of rows) {
    map.set(row.model_id, row);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Request telemetry
// ---------------------------------------------------------------------------

const REQUEST_EVENT_FIELD_SPECS = [
  ['task'],
  ['capability'],
  ['selected_provider_id', 'selectedProviderId'],
  ['selected_model_id', 'selectedModelId'],
  ['attempt_index', 'attemptIndex'],
  ['attempt_provider_id', 'attemptProviderId'],
  ['attempt_model_id', 'attemptModelId'],
  ['status'],
  ['error_code', 'errorCode'],
  ['http_status', 'httpStatus'],
  ['input_tokens', 'inputTokens'],
  ['output_tokens', 'outputTokens'],
  ['cache_read_tokens', 'cacheReadTokens'],
  ['cache_write_tokens', 'cacheWriteTokens'],
  ['estimated_cost_usd', 'estimatedCostUsd'],
  ['price_snapshot', 'priceSnapshot'],
  ['latency_ms', 'latencyMs'],
  ['time_to_first_token_ms', 'timeToFirstTokenMs'],
  ['fallback_used', 'fallbackUsed'],
  ['consent_version', 'consentVersion'],
  ['reservation_id', 'reservationId'],
  ['created_at', 'createdAt'],
] as const;

export async function recordAiRequestEvent(
  userId: string,
  input: RecordAiRequestEventInput,
  db?: unknown,
): Promise<AiRequestEvent | null> {
  const client = await resolveDb(db);
  const rawInput = (input ?? {}) as AnyRecord;
  const fields = pickFields(rawInput, REQUEST_EVENT_FIELD_SPECS);
  const row: AnyRecord = { user_id: userId, ...fields };
  const id = readValue(rawInput, 'id');
  if (id) row.id = id;

  if (hasQuery(client)) {
    return rawInsertOne(client, 'ai_request_events', row);
  }
  ensureRestClient(client);
  return restInsertOne(client, 'ai_request_events', row);
}

// ---------------------------------------------------------------------------
// Provider health
// ---------------------------------------------------------------------------

const HEALTH_FIELD_SPECS = [
  ['credential_id', 'credentialId'],
  ['status'],
  ['consecutive_failures', 'consecutiveFailures'],
  ['cooldown_until', 'cooldownUntil'],
  ['half_open', 'halfOpen'],
  ['last_error_code', 'lastErrorCode'],
  ['last_failure_at', 'lastFailureAt'],
  ['last_success_at', 'lastSuccessAt'],
] as const;

export async function recordProviderHealth(
  userId: string | null,
  input: RecordProviderHealthInput,
  db?: unknown,
): Promise<AiProviderHealth | null> {
  const client = await resolveDb(db);
  const rawInput = (input ?? {}) as AnyRecord;
  const providerId = String(readValue(rawInput, 'provider_id', 'providerId') ?? '').trim();
  if (!providerId) throw new Error('provider_id is required to record provider health');

  const now = new Date().toISOString();
  const fields = pickFields(rawInput, HEALTH_FIELD_SPECS);
  const row: AnyRecord = {
    user_id: userId,
    provider_id: providerId,
    ...fields,
    updated_at: now,
  };
  const updateColumns = [...Object.keys(fields), 'updated_at'];

  if (hasQuery(client)) {
    return rawUpsertOne(client, 'ai_provider_health', row, ['scope_key'], updateColumns);
  }
  ensureRestClient(client);
  return restUpsertOne(client, 'ai_provider_health', row, 'scope_key');
}

export async function getProviderHealth(
  userId: string | null,
  providerId: string,
  credentialIdOrDb?: string | null | unknown,
  maybeDb?: unknown,
): Promise<AiProviderHealth | null> {
  let credentialId: string | null = null;
  let db = maybeDb;
  const candidate = credentialIdOrDb;
  if (
    candidate &&
    typeof candidate === 'object' &&
    (hasQuery(candidate) || typeof (candidate as { from?: unknown }).from === 'function')
  ) {
    db = candidate;
  } else if (candidate !== undefined) {
    credentialId = (candidate as string | null) ?? null;
  }
  const client = await resolveDb(db);

  if (hasQuery(client)) {
    return rawSelectOne(
      client,
      `SELECT * FROM public.ai_provider_health
       WHERE user_id IS NOT DISTINCT FROM $1
         AND provider_id = $2
         AND credential_id IS NOT DISTINCT FROM $3
       LIMIT 1`,
      [userId, providerId, credentialId],
    );
  }

  ensureRestClient(client);
  let query = client.from('ai_provider_health').select('*').eq('provider_id', providerId);
  query = userId === null ? query.is('user_id', null) : query.eq('user_id', userId);
  query =
    credentialId === null
      ? query.is('credential_id', null)
      : query.eq('credential_id', credentialId);
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) {
    if (isMissingOrNoRowError(error)) return null;
    throw error;
  }
  return data ?? null;
}

export type { AiProviderCredential as ProviderCredential };
