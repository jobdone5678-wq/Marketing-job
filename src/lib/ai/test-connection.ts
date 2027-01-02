import { z } from 'zod';
import {
  getUserAiProviderConfig,
  getUserAiProviderSecret,
  resolveAuthUserId,
  type UserAiProviderConfig,
} from './ai-provider-data';
import { decryptSecret } from './encryption';
import { ProviderClient, ProviderError, stripMarkdownFences } from './provider-client';
import {
  isVercelAiSdkEnabled,
  resolveDefaultServerAiConfig,
  VERCEL_AI_GATEWAY_URL,
} from './server-ai-config';
import { ServerVercelProviderClient } from './server-provider-client';
import {
  createSafeAgent,
  SafeHttpAgent,
  SafeHttpsAgent,
  SSRFError,
  type DnsLookupFn,
  type SafeAgentResult,
} from './ssrf-guard';
import { createSsrfSafeFetch } from './ssrf-fetch-adapter';
import { checkRateLimit } from '../shared/rate-limit';
import { cors } from '@/lib/http/cors';
import { detectProviderFromLegacy, getProvider } from './providers/registry';
import { createLanguageModel } from './providers/adapters';
import {
  decryptProviderCredentialSecret,
  getProviderCredential,
  type AiProviderCredential,
} from './providers/store';
import type { AuthType, ProviderDefinition } from './providers/types';

const corsOptions = { methods: 'POST, OPTIONS', credentials: false };

export function testConnectionOptions(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

function respond(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export interface TestConnectionRouteOptions {
  db?: unknown;
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
}

const AUTH_TYPES = [
  'api_key',
  'oauth_pkce',
  'service_account',
  'entra_id',
  'aws_sigv4',
  'none',
] as const;

const optionalUrlSchema = z
  .union([z.string().url().max(2000), z.literal('')])
  .nullable()
  .optional();

const credentialSchema = z.object({
  apiKey: z.string().max(2000).nullable().optional(),
  api_key: z.string().max(2000).nullable().optional(),
  accessToken: z.string().max(2000).nullable().optional(),
  access_token: z.string().max(2000).nullable().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  organization: z.string().max(500).nullable().optional(),
  project: z.string().max(500).nullable().optional(),
  authType: z.enum(AUTH_TYPES).optional(),
  auth_type: z.enum(AUTH_TYPES).optional(),
});

const testConnectionSchema = z.object({
  baseUrl: optionalUrlSchema,
  base_url: optionalUrlSchema,
  apiKey: z.string().max(2000).nullable().optional(),
  api_key: z.string().max(2000).nullable().optional(),
  modelId: z.string().max(200).nullable().optional(),
  model_id: z.string().max(200).nullable().optional(),
  provider: z.string().max(100).optional(),
  providerId: z.string().max(100).optional(),
  provider_id: z.string().max(100).optional(),
  authType: z.enum(AUTH_TYPES).optional(),
  auth_type: z.enum(AUTH_TYPES).optional(),
  credential: credentialSchema.nullable().optional(),
  mode: z.enum(['server', 'portal_byok', 'extension_byok', 'local']).optional(),
});

function failure(error: string, status: number, details = {}) {
  return Response.json({ ok: false, error, status, ...details }, { status });
}

function normalizeAuthType(value: unknown): AuthType | null {
  return typeof value === 'string' && (AUTH_TYPES as readonly string[]).includes(value)
    ? (value as AuthType)
    : null;
}

function originIfHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readHeaderMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function readEnvFallback(definition: ProviderDefinition): string | undefined {
  for (const envVar of definition.envVars) {
    const value = process.env[envVar]?.trim();
    if (value) return value;
  }
  return undefined;
}

async function readLegacyConfigSafe(
  userId: string,
  db?: unknown,
): Promise<UserAiProviderConfig | null> {
  try {
    return await getUserAiProviderConfig(userId, db);
  } catch {
    return null;
  }
}

function parseStructuredProbeResult(completion: { rawJson?: unknown; text?: string }): boolean {
  let value: unknown = completion.rawJson;
  if (value === undefined) {
    const text = typeof completion.text === 'string' ? completion.text.trim() : '';
    if (!text) return false;
    try {
      value = JSON.parse(stripMarkdownFences(text));
    } catch {
      return false;
    }
  }
  if (typeof value === 'string') {
    try {
      value = JSON.parse(stripMarkdownFences(value));
    } catch {
      return false;
    }
  }
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>).ok === true);
}

function extractSafeUpstreamError(responseBody?: string): string | null {
  if (!responseBody || typeof responseBody !== 'string') return null;
  let message = '';
  try {
    const parsed = JSON.parse(responseBody) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed?.error === 'string') message = parsed.error;
    else if (parsed?.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      message = parsed.error.message;
    } else if (typeof parsed?.message === 'string') {
      message = parsed.message;
    }
  } catch {
    return null;
  }
  const cleaned = message
    .replace(/\s+/g, ' ')
    .replace(/\bBearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(?:sk|vck|gsk|hub)_[A-Za-z0-9_\-]{8,}|\bsk-[A-Za-z0-9_\-]{8,}|AIzaSy[A-Za-z0-9_\-]{8,}/g,
      '[REDACTED_KEY]',
    )
    .trim();
  if (!cleaned) return null;
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

export async function testAiConnection(request: Request, options?: TestConnectionRouteOptions) {
  const json = await runTestAiConnection(request, options);
  return respond(request, json);
}

async function runTestAiConnection(request: Request, options?: TestConnectionRouteOptions) {
  try {
    const userId = await resolveAuthUserId(request, options?.db);
    if (!userId) return failure('Unauthorized', 401);

    const limit = checkRateLimit(`ai-test-connection:${userId}`, { windowMs: 60_000, max: 20 });
    if (!limit.allowed) return failure('Too many connection tests. Retry shortly.', 429);

    const result = testConnectionSchema.safeParse(await request.json().catch(() => null));
    if (!result.success) {
      return failure('Invalid test connection payload', 400, { issues: result.error.issues });
    }

    const input = result.data;
    const credentialInput = input.credential ?? null;
    const explicitProviderId = (input.providerId ?? input.provider_id ?? '').trim();

    let baseUrl = (input.baseUrl || input.base_url || '').trim();
    let apiKey = (input.apiKey || input.api_key || '').trim();
    if (!apiKey) {
      apiKey = (credentialInput?.apiKey ?? credentialInput?.api_key ?? '').trim();
    }
    let accessToken = (credentialInput?.accessToken ?? credentialInput?.access_token ?? '').trim();
    let model = (input.modelId || input.model_id || '').trim();
    let headers = readHeaderMap(credentialInput?.headers);
    let organization = credentialInput?.organization?.trim() || undefined;
    let project = credentialInput?.project?.trim() || undefined;
    let authType: AuthType | null =
      normalizeAuthType(input.authType ?? input.auth_type ?? credentialInput?.authType ?? credentialInput?.auth_type);

    const serverModeRequested =
      input.mode === 'server' || (!input.mode && input.provider === 'server' && !apiKey);
    let serverMode = false;
    let useV2 = false;
    let providerId: string | null = null;
    let definition: ProviderDefinition | undefined;
    let storedCredential: AiProviderCredential | null = null;
    let savedConfig: UserAiProviderConfig | null = null;

    if (serverModeRequested && !explicitProviderId) {
      serverMode = true;
      const config = resolveDefaultServerAiConfig();
      if (config.configurationError) {
        return failure(config.configurationError, 503, { code: 'AI_CONFIG_MISMATCH' });
      }
      baseUrl = config.baseUrl;
      apiKey = config.apiKey;
      model = config.model;
      if (!apiKey) {
        const message = baseUrl === VERCEL_AI_GATEWAY_URL
          ? 'Server AI is configured for Vercel AI Gateway. Set AI_GATEWAY_API_KEY on the deployment.'
          : 'Server AI is not configured.';
        return failure(message, 503, { code: 'AI_NOT_CONFIGURED' });
      }
    } else {
      savedConfig = await readLegacyConfigSafe(userId, options?.db);

      // Provider-aware v2 path is used when a providerId is explicit or when the
      // resolved provider already has a stored registry credential.
      if (explicitProviderId) {
        useV2 = true;
        providerId = explicitProviderId;
        definition = getProvider(explicitProviderId);
        if (!definition) {
          return failure(`Unknown AI provider: ${explicitProviderId}`, 400, {
            code: 'UNKNOWN_PROVIDER',
          });
        }
      } else {
        let candidateProviderId = detectProviderFromLegacy({
          provider: input.provider,
          baseUrl: baseUrl || undefined,
          apiKey: apiKey || undefined,
        });
        if (!candidateProviderId && savedConfig) {
          candidateProviderId = detectProviderFromLegacy({
            provider: savedConfig.provider,
            baseUrl: savedConfig.base_url ?? undefined,
          });
        }
        const candidateDefinition = candidateProviderId
          ? getProvider(candidateProviderId)
          : undefined;
        const autoDetectedLocal = Boolean(
          candidateDefinition?.isLocal &&
            (candidateProviderId === 'ollama' || candidateProviderId === 'lmstudio'),
        );
        if (candidateProviderId && candidateDefinition && !autoDetectedLocal) {
          const candidateCredential = await getProviderCredential(
            userId,
            candidateProviderId,
            options?.db,
          );
          if (candidateCredential) {
            useV2 = true;
            providerId = candidateProviderId;
            definition = candidateDefinition;
            storedCredential = candidateCredential;
          }
        }
      }

      if (!useV2) {
        // Legacy portal-byok flow (preserved for existing clients and tests).
        const portalConfig = savedConfig?.mode === 'portal_byok' ? savedConfig : null;
        baseUrl ||= portalConfig?.base_url || '';
        model ||= portalConfig?.model_id || '';
        if (!apiKey || apiKey.includes('••••')) {
          const secret =
            portalConfig && (await getUserAiProviderSecret(userId, options?.db));
          if (
            !secret ||
            !baseUrl ||
            new URL(baseUrl).origin !== new URL(secret.key_origin).origin
          ) {
            return failure('Provide an API key for this provider.', 401);
          }
          try {
            apiKey = decryptSecret(
              {
                encrypted: secret.encrypted_api_key,
                iv: secret.iv,
                authTag: secret.auth_tag,
              },
              userId,
              secret.key_origin,
            );
          } catch {
            return failure('Failed to decrypt stored provider credentials', 401);
          }
        }
      } else {
        if (serverModeRequested) serverMode = true;
        const resolvedProviderId = providerId as string;
        const resolvedDefinition = definition as ProviderDefinition;

        if (authType && !resolvedDefinition.authTypes.includes(authType)) {
          return failure(
            `Authentication type "${authType}" is not supported by ${resolvedDefinition.name}.`,
            400,
            { code: 'INVALID_AUTH_TYPE' },
          );
        }

        const maskedKey = apiKey.includes('••••');
        const maskedToken = accessToken.includes('••••');
        if (maskedKey) apiKey = '';
        if (maskedToken) accessToken = '';
        const secretProvided = Boolean(apiKey || accessToken);

        if (secretProvided) {
          storedCredential = null;
        } else {
          const credential =
            storedCredential ??
            (await getProviderCredential(userId, resolvedProviderId, options?.db));
          storedCredential = credential;

          if (credential) {
            const credentialAuthType = normalizeAuthType(credential.auth_type);
            const effectiveAuthType =
              authType ?? credentialAuthType ?? resolvedDefinition.authTypes[0] ?? 'api_key';
            if (!resolvedDefinition.authTypes.includes(effectiveAuthType)) {
              return failure(
                `Authentication type "${effectiveAuthType}" is not supported by ${resolvedDefinition.name}.`,
                400,
                { code: 'INVALID_AUTH_TYPE' },
              );
            }
            authType = effectiveAuthType;

            let decrypted: string;
            try {
              decrypted = decryptProviderCredentialSecret(credential, userId);
            } catch {
              return failure('Failed to decrypt stored provider credentials', 401);
            }
            if (effectiveAuthType === 'api_key' || effectiveAuthType === 'none') {
              apiKey = decrypted;
            } else {
              accessToken = decrypted;
            }

            const metadata = normalizeMetadata(credential.non_secret_metadata);
            if (!headers) headers = readHeaderMap(metadata.headers);
            if (!organization && typeof metadata.organization === 'string') {
              organization = metadata.organization;
            }
            if (!project && typeof metadata.project === 'string') {
              project = metadata.project;
            }
          } else {
            // Backward compatibility during migration: use a legacy portal_byok
            // secret for the same provider and origin when no v2 credential exists.
            if (savedConfig?.mode === 'portal_byok') {
              const legacySecret = await getUserAiProviderSecret(userId, options?.db);
              const legacyProviderId = detectProviderFromLegacy({
                provider: savedConfig.provider,
                baseUrl: savedConfig.base_url ?? undefined,
              });
              const legacyOrigin = legacySecret?.key_origin
                ? originIfHttpUrl(legacySecret.key_origin)
                : null;
              const legacyBase = savedConfig.base_url?.trim() || '';
              if (
                legacySecret?.encrypted_api_key &&
                legacyProviderId === resolvedProviderId &&
                (!legacyBase || !legacyOrigin || originIfHttpUrl(legacyBase) === legacyOrigin)
              ) {
                try {
                  const legacyPlain = decryptSecret(
                    {
                      encrypted: legacySecret.encrypted_api_key,
                      iv: legacySecret.iv,
                      authTag: legacySecret.auth_tag,
                    },
                    userId,
                    legacySecret.key_origin,
                  );
                  if (legacyPlain) {
                    if (authType === 'oauth_pkce') accessToken = legacyPlain;
                    else apiKey = legacyPlain;
                    if (!baseUrl && legacyBase) baseUrl = legacyBase;
                  }
                } catch {
                  // Ignore legacy secret failures; empty env fallback below may still apply.
                }
              }
            }
            if (!apiKey && !accessToken) {
              const envSecret = readEnvFallback(resolvedDefinition);
              if (envSecret) {
                apiKey = envSecret;
              }
            }
          }
        }

        if (!authType) {
          const credentialAuthType = storedCredential
            ? normalizeAuthType(storedCredential.auth_type)
            : null;
          authType =
            credentialAuthType ?? resolvedDefinition.authTypes[0] ?? 'api_key';
        }
        if (!resolvedDefinition.authTypes.includes(authType)) {
          return failure(
            `Authentication type "${authType}" is not supported by ${resolvedDefinition.name}.`,
            400,
            { code: 'INVALID_AUTH_TYPE' },
          );
        }

        if (!apiKey && !accessToken && authType !== 'none') {
          return failure('Provide an API key for this provider.', 401);
        }

        if (!baseUrl) {
          const storedOrigin = storedCredential
            ? originIfHttpUrl(storedCredential.key_origin)
            : null;
          const savedBase = savedConfig?.base_url?.trim() || '';
          if (
            savedBase &&
            (!storedOrigin || originIfHttpUrl(savedBase) === storedOrigin)
          ) {
            baseUrl = savedBase;
          } else {
            const defaultBase = resolvedDefinition.defaultBaseUrl.trim();
            if (defaultBase && (!storedOrigin || originIfHttpUrl(defaultBase) === storedOrigin)) {
              baseUrl = defaultBase;
            } else if (storedCredential?.key_origin) {
              baseUrl = storedCredential.key_origin;
            } else {
              baseUrl = defaultBase;
            }
          }
        }

        if (!baseUrl) {
          return failure(
            resolvedDefinition.requiresBaseUrl
              ? `${resolvedDefinition.name} requires a base URL to test the connection.`
              : 'A valid Base URL is required to test the connection.',
            400,
          );
        }

        if (storedCredential) {
          const storedOrigin = originIfHttpUrl(storedCredential.key_origin);
          const baseOrigin = originIfHttpUrl(baseUrl);
          if (storedOrigin && baseOrigin && storedOrigin !== baseOrigin) {
            return failure('Provide an API key for this provider.', 401);
          }
        }

        if (!model && savedConfig?.model_id) {
          model = savedConfig.model_id.trim();
        }
      }
    }

    if (!baseUrl) {
      return failure('A valid Base URL is required to test the connection.', 400);
    }

    const isLocalProvider = Boolean(
      useV2 &&
        definition &&
        (definition.isLocal ||
          providerId === 'ollama' ||
          providerId === 'lmstudio'),
    );

    let safeAgent: SafeAgentResult;
    if (isLocalProvider) {
      if (process.env.AI_ALLOW_LOCAL_ENDPOINTS !== '1') {
        return failure(
          'Local provider endpoints are disabled. Set AI_ALLOW_LOCAL_ENDPOINTS=1 to enable local connections.',
          403,
          { code: 'LOCAL_ENDPOINT_BLOCKED' },
        );
      }
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        return failure('A valid Base URL is required to test the connection.', 400);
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
        return failure(
          'Local provider URLs must use a loopback host on port 11434 (Ollama) or 1234 (LM Studio).',
          403,
          { code: 'LOCAL_ENDPOINT_BLOCKED' },
        );
      }
      const targetIp = host === '::1' ? '::1' : '127.0.0.1';
      const agent =
        parsed.protocol === 'https:'
          ? new SafeHttpsAgent(targetIp, host, port)
          : new SafeHttpAgent(targetIp, port);
      safeAgent = {
        agent,
        validatedUrl: parsed.toString(),
        targetIp,
        hostname: host,
        port,
        protocol: parsed.protocol as 'http:' | 'https:',
        redirect: 'error',
      };
    } else {
      safeAgent = await createSafeAgent(baseUrl, {
        allowCustom: true,
        dnsLookup: options?.dnsLookup,
      });
    }

    if (!model) return failure('Select a model to test chat completion.', 400);
    if (/recraft|dall-e|midjourney|flux|stable-diffusion/i.test(model)) {
      return failure(`Model "${model}" is an image generation model. Select a text model.`, 422);
    }

    const startTime = Date.now();
    const effectiveFetch = createSsrfSafeFetch(safeAgent, options?.fetchFn);
    let client: ProviderClient | ServerVercelProviderClient;

    if (useV2 && providerId && definition) {
      const adapterModel = await createLanguageModel({
        providerId,
        modelId: model,
        baseUrl: safeAgent.validatedUrl,
        ...(apiKey ? { apiKey } : {}),
        ...(accessToken ? { accessToken } : {}),
        ...(headers ? { headers } : {}),
        ...(organization ? { organization } : {}),
        ...(project ? { project } : {}),
        fetchFn: effectiveFetch,
      });
      client = new ServerVercelProviderClient({
        baseUrl: safeAgent.validatedUrl,
        apiKey,
        model,
        timeoutMs: 15_000,
        agent: safeAgent.agent,
        fetchFn: options?.fetchFn,
        providerId,
        authType: authType ?? undefined,
        headers,
        organization,
        project,
        adapterModel,
      });
    } else {
      const useSdk = isVercelAiSdkEnabled();
      client = useSdk
        ? new ServerVercelProviderClient({
            baseUrl: safeAgent.validatedUrl,
            apiKey,
            model,
            timeoutMs: 15_000,
            agent: safeAgent.agent,
            fetchFn: options?.fetchFn,
          })
        : new ProviderClient({
            baseUrl: safeAgent.validatedUrl,
            apiKey,
            model,
            timeoutMs: 15_000,
            agent: safeAgent.agent,
            fetchFn: effectiveFetch,
          });
    }

    const completion = await client.generateChatCompletion(
      [
        { role: 'system', content: 'You are a connectivity check. Reply with OK.' },
        { role: 'user', content: 'Reply with OK.' },
      ],
      {
        responseFormat: 'text',
        maxTokens: 32,
        temperature: 0,
        timeoutMs: 15_000,
        maxRetries: 0,
        signal: request.signal,
      },
    );
    if (!completion.text.trim()) return failure('The model returned no text.', 502);

    let structuredOutput = false;
    try {
      const probe = await client.generateChatCompletion(
        [
          { role: 'system', content: 'You are a connectivity check. Return valid JSON only.' },
          { role: 'user', content: 'Return exactly this JSON object: {"ok":true}' },
        ],
        {
          responseFormat: 'json_prompt',
          maxTokens: 32,
          temperature: 0,
          timeoutMs: 15_000,
          maxRetries: 0,
          signal: request.signal,
        },
      );
      structuredOutput = parseStructuredProbeResult(probe);
    } catch {
      structuredOutput = false;
    }

    const message = serverMode && baseUrl === VERCEL_AI_GATEWAY_URL
      ? `Vercel AI Gateway chat verified for ${model}`
      : 'Chat completion verified';
    const resolvedSuccessProviderId =
      (useV2 ? providerId : null) ??
      detectProviderFromLegacy({
        provider: input.provider,
        baseUrl,
        apiKey: useV2 ? undefined : apiKey,
      }) ??
      (serverMode && baseUrl === VERCEL_AI_GATEWAY_URL ? 'vercel_gateway' : null);

    return Response.json({
      ok: true,
      message,
      latencyMs: Date.now() - startTime,
      status: 200,
      providerId: resolvedSuccessProviderId,
      modelId: model,
      capabilities: { structuredOutput },
    });
  } catch (error) {
    if (error instanceof SSRFError) return failure(error.message, 400, { code: error.code });
    if (error instanceof ProviderError) {
      if (error.status === 402) {
        return failure(
          'The AI provider requires payment for this request. Check the account credits and any spending limit on the API key, or select a free model the provider offers.',
          402,
          { code: 'PROVIDER_PAYMENT_REQUIRED', providerStatus: 402 },
        );
      }
      if (
        error.status === 404 ||
        (error.status === 400 &&
          /model[^.]*not found|not found[^.]*model|model[^.]*does not exist/i.test(
            `${error.message} ${error.responseBody ?? ''}`,
          ))
      ) {
        return failure('Model not found.', 404, {
          code: 'MODEL_NOT_FOUND',
          providerStatus: error.status,
        });
      }
      const status = error.status === 403 ? 401 : error.status;
      const exposedStatus = [401, 429, 503, 504].includes(status) ? status : 502;
      const detail = extractSafeUpstreamError(error.responseBody);
      const message = detail
        ? `Chat completion failed (HTTP ${error.status}): ${detail}`
        : `Chat completion failed (HTTP ${error.status}).`;
      return failure(message, exposedStatus, {
        providerStatus: error.status,
      });
    }
    return failure('Connection test failed.', 500);
  }
}
