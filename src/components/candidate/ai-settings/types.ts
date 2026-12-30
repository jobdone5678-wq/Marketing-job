export interface ProviderInfo {
  id: string;
  name: string;
  description?: string;
  defaultBaseUrl: string;
  requiresBaseUrl: boolean;
  allowsCustomBaseUrl: boolean;
  isLocal: boolean;
  authTypes: string[];
  capabilities: string[];
  envVars: string[];
  configured: boolean;
  configuredVia: string | null;
  credentialCount: number;
  free: boolean;
  supportsModelDiscovery: boolean;
}

export interface ModelInfo {
  providerId: string;
  modelId: string;
  name: string;
  description?: string;
  free: boolean;
  freeEligible: boolean;
  toolCall: boolean;
  reasoning: boolean;
  attachment: boolean;
  vision: boolean;
  contextLimit: number | null;
  outputLimit: number | null;
  cost: { input: number | null; output: number | null };
  accessibility: 'unknown' | 'verified' | 'verified_denied';
  verifiedAt: string | null;
  source?: string;
}

export interface SavedCredential {
  id: string;
  providerId: string;
  authType: string;
  label: string;
  maskedHint: string;
  status: string;
  metadata: Record<string, unknown> | null;
}

export interface ModelRef {
  providerId: string;
  modelId: string;
}

export interface TaskOverrideRow {
  task: string;
  capability: string;
  providerId: string;
  modelId: string;
}

export interface FallbackChainRow {
  providerId: string;
  modelId: string;
}

export interface TestResult {
  ok: boolean;
  message?: string;
  error?: string;
  latencyMs?: number;
  capabilities?: unknown;
}

export interface ServerManagedInfo {
  configured: boolean;
  providers: string[];
}

export interface CatalogMeta {
  source: string | null;
  fetchedAt: string | null;
}

export interface TaskOption {
  task: string;
  label: string;
  capability: string;
}

function defaultTaskCapability(task: string): string {
  return task === 'ocr_extract' ? 'vision' : 'language';
}

export const CAPABILITY_CHIPS: Array<{ key: string; label: string }> = [
  { key: 'vision', label: 'vision' },
  { key: 'tools', label: 'tools' },
  { key: 'reasoning', label: 'reasoning' },
  { key: 'attachment', label: 'attachment' },
];

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

export function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function normalizeMode(value: unknown): 'server' | 'portal_byok' | 'extension_byok' | 'local' {
  return value === 'portal_byok' || value === 'extension_byok' || value === 'local'
    ? value
    : 'server';
}

export function normalizeProviderList(payload: unknown): ProviderInfo[] {
  const record = asRecord(payload);
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(record.providers)
      ? record.providers
      : Array.isArray(record.items)
        ? record.items
        : [];

  const normalized: ProviderInfo[] = [];
  for (const item of rawList) {
    const itemRecord = asRecord(item);
    const merged = { ...asRecord(itemRecord.definition), ...itemRecord };
    const id = firstNonEmptyString(
      merged.id,
      merged.providerId,
      merged.provider_id,
      asRecord(merged.definition).id
    );
    if (!id) continue;

    const credentialCount = Math.max(
      0,
      asFiniteNumber(merged.credentialCount) ?? asFiniteNumber(merged.credential_count) ?? 0
    );
    const configuredVia =
      firstNonEmptyString(merged.configuredVia, merged.configured_via) || null;
    const freeModels =
      asFiniteNumber(merged.freeModels) ?? asFiniteNumber(merged.free_models) ?? 0;
    const isLocal = merged.isLocal === true || merged.is_local === true;

    normalized.push({
      id,
      name: firstNonEmptyString(merged.name, id),
      description: firstNonEmptyString(merged.description) || undefined,
      defaultBaseUrl: firstNonEmptyString(
        merged.defaultBaseUrl,
        merged.default_base_url,
        merged.baseUrl,
        merged.base_url
      ),
      requiresBaseUrl:
        merged.requiresBaseUrl === true || merged.requires_base_url === true,
      allowsCustomBaseUrl:
        merged.allowsCustomBaseUrl !== false && merged.allows_custom_base_url !== false,
      isLocal,
      authTypes: asStringArray(merged.authTypes ?? merged.auth_types),
      capabilities: asStringArray(merged.capabilities),
      envVars: asStringArray(merged.envVars ?? merged.env_vars),
      configured:
        merged.configured === true ||
        credentialCount > 0 ||
        (merged.configuredVia !== undefined && merged.configuredVia !== null) ||
        (merged.configured_via !== undefined && merged.configured_via !== null),
      configuredVia,
      credentialCount,
      free:
        merged.free === true ||
        merged.isFree === true ||
        merged.hasFreeModels === true ||
        freeModels > 0 ||
        isLocal,
      supportsModelDiscovery: merged.supportsModelDiscovery !== false,
    });
  }
  return normalized;
}

export function normalizeModels(payload: unknown, providerId: string): ModelInfo[] {
  const record = asRecord(payload);
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(record.models)
      ? record.models
      : Array.isArray(record.items)
        ? record.items
        : [];

  const normalized: ModelInfo[] = [];
  for (const item of rawList) {
    const r = asRecord(item);
    const modelId = firstNonEmptyString(r.modelId, r.model_id, r.id);
    if (!modelId) continue;
    const costRecord = asRecord(r.cost);
    const accessRecord = asRecord(r.access ?? r.modelAccess ?? r.model_access);
    const accessRaw = firstNonEmptyString(
      r.accessibility,
      r.accessibilityStatus,
      accessRecord.accessibility,
      accessRecord.status
    );
    const accessibility: ModelInfo['accessibility'] =
      accessRaw === 'verified'
        ? 'verified'
        : accessRaw === 'verified_denied' || accessRaw === 'denied'
          ? 'verified_denied'
          : 'unknown';

    const free = r.free === true || r.freeEligible === true || r.free_eligible === true;
    normalized.push({
      providerId: firstNonEmptyString(r.providerId, r.provider_id, providerId),
      modelId,
      name: firstNonEmptyString(r.name, modelId),
      description: firstNonEmptyString(r.description) || undefined,
      free,
      freeEligible: r.freeEligible === true || r.free_eligible === true || free,
      toolCall: r.toolCall === true || r.tool_call === true,
      reasoning: r.reasoning === true,
      attachment: r.attachment === true,
      vision: r.vision === true,
      contextLimit:
        asFiniteNumber(r.contextLimit) ??
        asFiniteNumber(r.context_limit) ??
        asFiniteNumber(r.context),
      outputLimit: asFiniteNumber(r.outputLimit) ?? asFiniteNumber(r.output_limit),
      cost: {
        input: asFiniteNumber(costRecord.input),
        output: asFiniteNumber(costRecord.output),
      },
      accessibility,
      verifiedAt:
        firstNonEmptyString(
          r.verifiedAt,
          r.verified_at,
          r.accessibilityVerifiedAt,
          r.accessibility_verified_at,
          accessRecord.verifiedAt,
          accessRecord.verified_at
        ) || null,
      source: firstNonEmptyString(r.source) || undefined,
    });
  }
  return normalized;
}

export function normalizeModelRef(value: unknown): ModelRef | null {
  if (typeof value === 'string' && value.trim()) {
    return { providerId: '', modelId: value.trim() };
  }
  const r = asRecord(value);
  const providerId = firstNonEmptyString(r.providerId, r.provider_id);
  const modelId = firstNonEmptyString(r.modelId, r.model_id);
  if (!providerId && !modelId) return null;
  return { providerId, modelId };
}

export function normalizeChain(value: unknown): FallbackChainRow[] {
  if (!Array.isArray(value)) return [];
  const rows: FallbackChainRow[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      rows.push({ providerId: item.trim(), modelId: '' });
      continue;
    }
    const r = asRecord(item);
    const providerId = firstNonEmptyString(r.providerId, r.provider_id);
    const modelId = firstNonEmptyString(r.modelId, r.model_id);
    if (providerId) rows.push({ providerId, modelId });
  }
  return rows;
}

export function normalizeTaskOverrides(value: unknown): TaskOverrideRow[] {
  if (!Array.isArray(value)) return [];
  const rows: TaskOverrideRow[] = [];
  for (const item of value) {
    const r = asRecord(item);
    const task = firstNonEmptyString(r.task);
    if (!task) continue;
    rows.push({
      task,
      capability: firstNonEmptyString(r.capability) || defaultTaskCapability(task),
      providerId: firstNonEmptyString(r.providerId, r.provider_id),
      modelId: firstNonEmptyString(r.modelId, r.model_id),
    });
  }
  return rows;
}

export function parseHeadersJson(
  raw: string
): { ok: true; value: Record<string, string> | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Custom headers must be a JSON object.' };
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key.trim()) continue;
      if (typeof value === 'string') {
        headers[key] = value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        headers[key] = String(value);
      } else {
        return { ok: false, error: `Header "${key}" must be a string value.` };
      }
    }
    return { ok: true, value: Object.keys(headers).length ? headers : undefined };
  } catch {
    return { ok: false, error: 'Custom headers must be valid JSON.' };
  }
}

export function authTypeLabel(type: string): string {
  switch (type) {
    case 'api_key':
      return 'API key';
    case 'oauth_pkce':
      return 'OAuth';
    case 'service_account':
      return 'Service account';
    case 'entra_id':
      return 'Microsoft Entra ID';
    case 'aws_sigv4':
      return 'AWS SigV4';
    case 'none':
      return 'No authentication';
    default:
      return type;
  }
}

export function modelHasCapability(model: ModelInfo, capability: string): boolean {
  switch (capability) {
    case 'vision':
      return model.vision;
    case 'tools':
      return model.toolCall;
    case 'reasoning':
      return model.reasoning;
    case 'attachment':
      return model.attachment;
    default:
      return true;
  }
}

export function formatContext(limit: number): string {
  if (limit >= 1_000_000) return `${(limit / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ctx`;
  if (limit >= 1_000) return `${Math.round(limit / 1_000)}k ctx`;
  return `${limit} ctx`;
}

export function formatCost(value: number): string {
  if (value === 0) return '0';
  if (value < 0.01) return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return value.toFixed(2).replace(/\.00$/, '');
}

export function formatVerifiedAt(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function hasProviderEnvConfigured(provider: ProviderInfo): boolean {
  return Boolean(provider.configuredVia && /env/i.test(provider.configuredVia));
}

export function providerMatches(value: string | null | undefined, id: string): boolean {
  if (!value) return false;
  if (value === id) return true;
  if (id === 'lmstudio' && value === 'lm_studio') return true;
  if (id === 'lm_studio' && value === 'lmstudio') return true;
  return false;
}
