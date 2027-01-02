import { getUserAiProviderConfig, resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import { checkRateLimit } from '@/lib/shared/rate-limit';
import { getCatalogModels } from '@/lib/ai/providers/catalog';
import {
  discoverProviderModels,
  filterModelEntries,
  mergeModelAccessibility,
  mergeModelLists,
} from '@/lib/ai/providers/discovery';
import { getProvider } from '@/lib/ai/providers/registry';
import {
  loadCustomProviderRow,
  parseRecordMetadata,
  parseStoredModels,
  resolveRouteDbClient,
  resolveRouteId,
} from '@/lib/ai/providers/route-helpers';
import {
  decryptProviderCredentialSecret,
  getModelAccessMap,
  getProviderCredential,
  recordModelAccess,
} from '@/lib/ai/providers/store';
import type { AiProviderCredential } from '@/lib/ai/providers/store';
import type { ModelEntry } from '@/lib/ai/providers/types';
import { cors } from '@/lib/http/cors';

export const runtime = 'nodejs';

const corsOptions = { methods: 'POST, OPTIONS', credentials: false };

function respond(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

async function updateCustomProviderDiscovery(
  db: any,
  userId: string,
  providerId: string,
  models: unknown[],
  discoveredAt: string,
  error: string | null,
): Promise<void> {
  if (!db) return;
  const now = new Date().toISOString();
  try {
    if (typeof db.query === 'function') {
      await db.query(
        `UPDATE public.ai_custom_providers
         SET discovered_models = $3, last_discovered_at = $4, last_discovery_error = $5, updated_at = $6
         WHERE user_id = $1 AND provider_id = $2`,
        [userId, providerId, JSON.stringify(models), discoveredAt, error, now],
      );
      return;
    }
    if (typeof db.from === 'function') {
      await db
        .from('ai_custom_providers')
        .update({
          discovered_models: models,
          last_discovered_at: discoveredAt,
          last_discovery_error: error,
          updated_at: now,
        })
        .eq('user_id', userId)
        .eq('provider_id', providerId);
    }
  } catch {
    // Best-effort persistence for custom provider discovery metadata.
  }
}

function readHeaders(metadata: Record<string, unknown>): Record<string, string> | undefined {
  if (!metadata.headers || typeof metadata.headers !== 'object') return undefined;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(metadata.headers as Record<string, unknown>)) {
    if (typeof value === 'string') headers[name] = value;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

async function recordVerifiedModels(
  userId: string,
  providerId: string,
  models: ModelEntry[],
  credentialId: string | null,
  verifiedAt: string,
  db?: unknown,
) {
  const chunkSize = 25;
  for (let index = 0; index < models.length; index += chunkSize) {
    const chunk = models.slice(index, index + chunkSize);
    await Promise.all(
      chunk.map((model) =>
        recordModelAccess(
          userId,
          {
            providerId,
            modelId: model.modelId,
            credentialId,
            accessibility: 'verified',
            accessibilitySource: 'model_discovery',
            verifiedAt,
            lastErrorCode: null,
          },
          db,
        ).catch(() => null),
      ),
    );
  }
}

export async function POST(request: Request, context?: any) {
  try {
    const options = context && typeof context === 'object' ? context : {};
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return respond(request, Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 }));
    }

    const providerId = await resolveRouteId(options);
    const definition = providerId ? getProvider(providerId) : undefined;
    if (!definition) {
      return respond(
        request,
        Response.json({ ok: false, error: 'Unknown AI provider.' }, { status: 404 }),
      );
    }

    const limit = checkRateLimit(`ai-provider-refresh:${userId}:${providerId}`, {
      windowMs: 60_000,
      max: 20,
    });
    if (!limit.allowed) {
      return respond(
        request,
        Response.json(
          { ok: false, error: 'Too many model refresh requests. Retry shortly.' },
          { status: 429 },
        ),
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const requestedModelId =
      typeof body?.modelId === 'string'
        ? body.modelId.trim()
        : typeof body?.model_id === 'string'
          ? body.model_id.trim()
          : '';
    const bodyBaseUrl =
      typeof body?.baseUrl === 'string'
        ? body.baseUrl.trim()
        : typeof body?.base_url === 'string'
          ? body.base_url.trim()
          : '';
    const rawBodyApiKey =
      typeof body?.apiKey === 'string'
        ? body.apiKey.trim()
        : typeof body?.api_key === 'string'
          ? body.api_key.trim()
          : '';
    const bodyApiKey =
      rawBodyApiKey && !rawBodyApiKey.includes('••••') ? rawBodyApiKey : '';
    if (bodyBaseUrl && !definition.allowsCustomBaseUrl) {
      return respond(
        request,
        Response.json(
          { ok: false, error: 'This provider does not allow custom base URLs.' },
          { status: 400 },
        ),
      );
    }

    const db = await resolveRouteDbClient(options.db);
    const customRow = db ? await loadCustomProviderRow(db, userId, providerId) : null;
    const savedConfig = await getUserAiProviderConfig(userId, options.db).catch(() => null);

    let credentialRecord: AiProviderCredential | null = null;
    try {
      credentialRecord = await getProviderCredential(userId, providerId, options.db);
    } catch {
      credentialRecord = null;
    }

    const metadata = parseRecordMetadata(credentialRecord);
    let credentialInput: any = undefined;
    let apiKey: string | undefined;
    let accessToken: string | undefined;
    let authType: string | undefined;

    if (bodyApiKey) {
      apiKey = bodyApiKey;
      accessToken = bodyApiKey;
      authType = 'api_key';
    } else if (credentialRecord) {
      try {
        const secret = decryptProviderCredentialSecret(credentialRecord, userId);
        apiKey = secret;
        accessToken = secret;
        authType = credentialRecord.auth_type;
      } catch {
        return respond(
          request,
          Response.json(
            {
              ok: false,
              error: 'Failed to decrypt stored provider credential.',
              code: 'CREDENTIAL_DECRYPT_FAILED',
            },
            { status: 401 },
          ),
        );
      }
    } else {
      const envName = definition.envVars.find((name) => Boolean(process.env[name]?.trim()));
      if (envName) {
        const envKey = process.env[envName]!.trim();
        apiKey = envKey;
        accessToken = envKey;
        authType = 'api_key';
      } else if (definition.authTypes.includes('none')) {
        authType = 'none';
      }
    }

    const resolvedAuthType =
      authType ?? (apiKey || accessToken ? 'api_key' : undefined);
    if (resolvedAuthType) {
      credentialInput = {
        authType: resolvedAuthType,
        ...(apiKey ? { apiKey } : {}),
        ...(accessToken ? { accessToken } : {}),
        ...(readHeaders(metadata) ? { headers: readHeaders(metadata) } : {}),
        ...(typeof metadata.organization === 'string'
          ? { organization: metadata.organization }
          : {}),
        ...(typeof metadata.project === 'string' ? { project: metadata.project } : {}),
      };
    }

    const metadataBaseUrl =
      typeof metadata.baseUrl === 'string'
        ? metadata.baseUrl.trim()
        : typeof metadata.base_url === 'string'
          ? metadata.base_url.trim()
          : '';
    const savedConfigBaseUrl =
      savedConfig &&
      (savedConfig.provider === providerId || (providerId === 'custom' && savedConfig.mode !== 'server')) &&
      typeof savedConfig.base_url === 'string' &&
      savedConfig.base_url.trim()
        ? savedConfig.base_url.trim()
        : '';
    const baseUrl =
      bodyBaseUrl ||
      (typeof customRow?.base_url === 'string' && customRow.base_url.trim()
        ? customRow.base_url.trim()
        : '') ||
      metadataBaseUrl ||
      savedConfigBaseUrl ||
      definition.defaultBaseUrl.trim();

    if (definition.requiresBaseUrl && !baseUrl) {
      return respond(
        request,
        Response.json(
          {
            ok: false,
            error: 'A base URL is required for this provider.',
            code: 'BASE_URL_REQUIRED',
          },
          { status: 400 },
        ),
      );
    }

    const result = await discoverProviderModels({
      providerId,
      credential: credentialInput,
      baseUrl,
      fetchFn: options.fetchFn,
      dnsLookup: options.dnsLookup,
      timeoutMs: 10000,
    });

    const now = new Date().toISOString();
    if (!result.ok) {
      if (customRow) {
        await updateCustomProviderDiscovery(
          db,
          userId,
          providerId,
          parseStoredModels(customRow.discovered_models),
          result.discoveredAt,
          result.error.message,
        );
      }
      const invalidRequest =
        result.error.blocked ||
        result.error.code === 'BASE_URL_REQUIRED' ||
        result.error.code === 'INVALID_URL' ||
        result.error.code === 'UNKNOWN_PROVIDER' ||
        result.error.code === 'LOCAL_ENDPOINTS_DISABLED' ||
        result.error.code === 'LOCAL_ENDPOINT_NOT_ALLOWED';
      const status = invalidRequest
        ? 400
        : result.error.code === 'TIMEOUT'
          ? 504
          : result.error.status === 401 || result.error.status === 403
            ? 401
            : 502;
      return respond(
        request,
        Response.json(
          { ok: false, error: result.error.message, code: result.error.code },
          { status },
        ),
      );
    }

    const discoveredModels = result.models;
    const isUnsavedPreview = Boolean(bodyApiKey) && !credentialRecord;
    const credentialId = bodyApiKey ? null : credentialRecord?.id ?? null;
    if (!isUnsavedPreview) {
      await recordVerifiedModels(
        userId,
        providerId,
        discoveredModels,
        credentialId,
        now,
        options.db,
      );
      if (
        requestedModelId &&
        !discoveredModels.some((model) => model.modelId === requestedModelId)
      ) {
        await recordModelAccess(
          userId,
          {
            providerId,
            modelId: requestedModelId,
            credentialId,
            accessibility: 'verified_denied',
            accessibilitySource: 'model_discovery',
            verifiedAt: now,
            lastErrorCode: 'MODEL_NOT_LISTED',
          },
          options.db,
        ).catch(() => null);
      }

      if (customRow) {
        await updateCustomProviderDiscovery(
          db,
          userId,
          providerId,
          discoveredModels,
          now,
          null,
        );
      }
    }

    const combined = mergeModelLists(getCatalogModels(providerId), discoveredModels);
    const accessMap = await getModelAccessMap(userId, providerId, options.db).catch(
      () => new Map(),
    );
    const withAccessibility = mergeModelAccessibility(combined, accessMap);
    const url = new URL(request.url);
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
        discovered: true,
        lastDiscoveredAt: now,
        lastDiscoveryError: null,
      }),
    );
  } catch {
    return respond(
      request,
      Response.json({ ok: false, error: 'Failed to refresh provider models.' }, { status: 500 }),
    );
  }
}
