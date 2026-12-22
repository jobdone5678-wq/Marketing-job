import { resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import { getCatalogModels } from '@/lib/ai/providers/catalog';
import {
  discoverProviderModels,
  filterModelEntries,
  mergeDiscoveredModels,
  mergeModelAccessibility,
  mergeModelLists,
} from '@/lib/ai/providers/discovery';
import { getProvider } from '@/lib/ai/providers/registry';
import {
  decryptProviderCredentialSecret,
  getModelAccessMap,
  getProviderCredential,
} from '@/lib/ai/providers/store';
import type { AiProviderCredential } from '@/lib/ai/providers/store';
import type { ModelEntry } from '@/lib/ai/providers/types';
import { cors } from '@/lib/http/cors';

export const runtime = 'nodejs';

const corsOptions = { methods: 'GET, OPTIONS', credentials: false };

function respond(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

type RouteContext = {
  params?: Promise<{ id?: string }> | { id?: string };
  db?: unknown;
  fetchFn?: typeof fetch;
  dnsLookup?: any;
};

async function resolveId(context: RouteContext | undefined): Promise<string> {
  const raw = context?.params;
  const params = raw && typeof (raw as Promise<unknown>).then === 'function'
    ? await (raw as Promise<{ id?: string }>)
    : (raw as { id?: string } | undefined);
  return typeof params?.id === 'string' ? params.id.trim() : '';
}

async function resolveDbClient(db?: unknown): Promise<any | null> {
  if (db) return db;
  try {
    const mod = await import('@/lib/db/admin');
    return mod.database();
  } catch {
    return null;
  }
}

function parseRecordMetadata(record: AiProviderCredential | null): Record<string, unknown> {
  if (!record) return {};
  const raw = record.non_secret_metadata as unknown;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

function parseStoredModels(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function loadCustomProviderRow(
  db: any,
  userId: string,
  providerId: string,
): Promise<Record<string, any> | null> {
  if (!db) return null;
  try {
    if (typeof db.query === 'function') {
      const result = await db.query(
        `SELECT * FROM public.ai_custom_providers WHERE user_id = $1 AND provider_id = $2 LIMIT 1`,
        [userId, providerId],
      );
      return result?.rows?.[0] ?? null;
    }
    if (typeof db.from === 'function') {
      const { data, error } = await db
        .from('ai_custom_providers')
        .select('*')
        .eq('user_id', userId)
        .eq('provider_id', providerId)
        .maybeSingle();
      if (error || !data) return null;
      return data as Record<string, any>;
    }
  } catch {
    return null;
  }
  return null;
}

function credentialInputFromRecord(record: AiProviderCredential, userId: string) {
  const secret = decryptProviderCredentialSecret(record, userId);
  const metadata = parseRecordMetadata(record);
  const headers: Record<string, string> = {};
  if (metadata.headers && typeof metadata.headers === 'object') {
    for (const [name, value] of Object.entries(metadata.headers as Record<string, unknown>)) {
      if (typeof value === 'string') headers[name] = value;
    }
  }
  return {
    credential: {
      authType: record.auth_type,
      apiKey: secret,
      accessToken: secret,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(typeof metadata.organization === 'string'
        ? { organization: metadata.organization }
        : {}),
      ...(typeof metadata.project === 'string' ? { project: metadata.project } : {}),
    },
    metadata,
  };
}

export async function GET(request: Request, context?: any) {
  try {
    const options = context && typeof context === 'object' ? context : {};
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return respond(request, Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 }));
    }

    const providerId = await resolveId(options);
    const definition = providerId ? getProvider(providerId) : undefined;
    if (!definition) {
      return respond(
        request,
        Response.json({ ok: false, error: 'Unknown AI provider.' }, { status: 404 }),
      );
    }

    const url = new URL(request.url);
    const refreshParam = url.searchParams.get('refresh');
    const shouldRefresh = refreshParam === '1' || refreshParam === 'true';

    const db = await resolveDbClient(options.db);
    const customRow = db
      ? await loadCustomProviderRow(db, userId, providerId)
      : null;

    const catalogModels = getCatalogModels(providerId);
    let discoveredModels: ModelEntry[] = mergeDiscoveredModels(
      providerId,
      parseStoredModels(customRow?.discovered_models),
    );
    let discovered = discoveredModels.length > 0;
    const lastDiscoveredRaw = customRow?.last_discovered_at ?? null;
    let lastDiscoveredAt =
      typeof lastDiscoveredRaw === 'string'
        ? lastDiscoveredRaw
        : lastDiscoveredRaw instanceof Date
          ? lastDiscoveredRaw.toISOString()
          : null;
    let lastDiscoveryError =
      typeof customRow?.last_discovery_error === 'string'
        ? customRow.last_discovery_error
        : null;

    if (shouldRefresh) {
      let credentialRecord: AiProviderCredential | null = null;
      try {
        credentialRecord = await getProviderCredential(userId, providerId, options.db);
      } catch {
        credentialRecord = null;
      }

      let baseUrl =
        typeof customRow?.base_url === 'string' && customRow.base_url.trim()
          ? customRow.base_url.trim()
          : undefined;

      let credentialForDiscovery: any = undefined;
      let decryptFailed = false;
      if (credentialRecord) {
        try {
          const parsed = credentialInputFromRecord(credentialRecord, userId);
          credentialForDiscovery = parsed.credential;
          const metadata = parsed.metadata;
          const metadataBaseUrl =
            typeof metadata.baseUrl === 'string'
              ? metadata.baseUrl
              : typeof metadata.base_url === 'string'
                ? metadata.base_url
                : '';
          if (!baseUrl && metadataBaseUrl.trim()) baseUrl = metadataBaseUrl.trim();
        } catch {
          decryptFailed = true;
          lastDiscoveryError = 'Failed to decrypt stored provider credential.';
        }
      }

      const hasStoredContext = Boolean(credentialRecord || baseUrl);
      if (hasStoredContext && !decryptFailed) {
        const result = await discoverProviderModels({
          providerId,
          credential: credentialForDiscovery,
          baseUrl: baseUrl ?? definition.defaultBaseUrl,
          fetchFn: options.fetchFn,
          dnsLookup: options.dnsLookup,
          timeoutMs: 8000,
        });
        if (result.ok) {
          discoveredModels = result.models;
          discovered = true;
          lastDiscoveredAt = result.discoveredAt;
          lastDiscoveryError = null;
        } else {
          lastDiscoveryError = result.error.message;
          discovered = discoveredModels.length > 0;
        }
      }
    }

    const combined = mergeModelLists(catalogModels, discoveredModels);
    const accessMap = await getModelAccessMap(userId, providerId, options.db).catch(
      () => new Map(),
    );
    const withAccessibility = mergeModelAccessibility(combined, accessMap);
    const filtered = filterModelEntries(withAccessibility, {
      q: url.searchParams.get('q'),
      free: url.searchParams.get('free'),
      capability: url.searchParams.get('capability'),
    });

    return respond(
      request,
      Response.json({
        ok: true,
        providerId,
        models: filtered,
        discovered,
        lastDiscoveredAt,
        lastDiscoveryError,
      }),
    );
  } catch {
    return respond(
      request,
      Response.json({ ok: false, error: 'Failed to load provider models.' }, { status: 500 }),
    );
  }
}
