import { resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import { resolveDefaultServerAiConfig } from '@/lib/ai/server-ai-config';
import { getCatalogMetadata } from '@/lib/ai/providers/discovery';
import { detectProviderFromLegacy, getProvider, listProviders } from '@/lib/ai/providers/registry';
import { listProviderCredentials } from '@/lib/ai/providers/store';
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

function legacyServerProviderId(): string | null {
  try {
    const legacy = resolveDefaultServerAiConfig();
    if (!legacy || !legacy.apiKey || legacy.configurationError) return null;
    const explicit = process.env.AI_PROVIDER?.trim().toLowerCase() || null;
    const detected = detectProviderFromLegacy({
      provider: explicit,
      baseUrl: legacy.baseUrl,
      apiKey: legacy.apiKey,
    });
    return detected && getProvider(detected) ? detected : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request, context?: any) {
  try {
    const options = context && typeof context === 'object' ? context : {};
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return respond(request, Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 }));
    }

    let credentials: Awaited<ReturnType<typeof listProviderCredentials>> = [];
    try {
      credentials = await listProviderCredentials(userId, options.db);
    } catch {
      credentials = [];
    }

    const activeCredentialCounts = new Map<string, number>();
    for (const credential of credentials) {
      if (!credential || credential.status !== 'active') continue;
      activeCredentialCounts.set(
        credential.provider_id,
        (activeCredentialCounts.get(credential.provider_id) ?? 0) + 1,
      );
    }

    const legacyProvider = legacyServerProviderId();

    const providers = listProviders().map((definition) => {
      const envConfigured = definition.envVars.some((name) =>
        Boolean(process.env[name]?.trim()),
      );
      const serverEnvConfigured = envConfigured || legacyProvider === definition.id;
      const credentialCount = activeCredentialCounts.get(definition.id) ?? 0;
      const configuredVia =
        serverEnvConfigured
          ? ('server_env' as const)
          : credentialCount > 0
            ? ('credential' as const)
            : null;
      return {
        id: definition.id,
        name: definition.name,
        description: definition.description,
        apiStyle: definition.apiStyle,
        defaultBaseUrl: definition.defaultBaseUrl,
        envVars: [...definition.envVars],
        docsUrl: definition.docsUrl,
        authTypes: [...definition.authTypes],
        isLocal: definition.isLocal,
        requiresBaseUrl: definition.requiresBaseUrl,
        allowsCustomBaseUrl: definition.allowsCustomBaseUrl,
        capabilities: [...definition.capabilities],
        supportsModelDiscovery: definition.supportsModelDiscovery,
        configured: configuredVia !== null,
        configuredVia,
        credentialCount,
      };
    });

    const catalog = getCatalogMetadata();
    return respond(
      request,
      Response.json({
        ok: true,
        providers,
        catalog: {
          source: catalog.source,
          fetchedAt: catalog.fetchedAt,
        },
      }),
    );
  } catch {
    return respond(
      request,
      Response.json({ ok: false, error: 'Failed to load AI providers.' }, { status: 500 }),
    );
  }
}
