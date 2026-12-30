import type { CredentialInput, ProviderDefinition, ProviderId } from './types';

function defineProvider(definition: ProviderDefinition): ProviderDefinition {
  return Object.freeze({
    ...definition,
    envVars: Object.freeze([...definition.envVars]) as string[],
    authTypes: Object.freeze([...definition.authTypes]) as ProviderDefinition['authTypes'],
    defaultHeaders: Object.freeze({ ...definition.defaultHeaders }),
    capabilities: Object.freeze([...definition.capabilities]) as ProviderDefinition['capabilities'],
  });
}

/**
 * Server-supported AI provider registry.
 *
 * Base URLs and credential environment variable names follow each provider's
 * official documentation and the bundled models.dev snapshot.
 */
export const PROVIDERS: ProviderDefinition[] = Object.freeze([
  defineProvider({
    id: 'openai',
    name: 'OpenAI',
    npmPackage: '@ai-sdk/openai',
    apiStyle: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    envVars: ['OPENAI_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Official OpenAI language, vision, and embedding models.',
    docsUrl: 'https://platform.openai.com/docs/models',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'anthropic',
    name: 'Anthropic',
    npmPackage: '@ai-sdk/anthropic',
    apiStyle: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    envVars: ['ANTHROPIC_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Anthropic Claude language and vision models.',
    docsUrl: 'https://docs.anthropic.com/en/docs/about-claude/models',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'google',
    name: 'Google',
    npmPackage: '@ai-sdk/google',
    apiStyle: 'google',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envVars: ['GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Google Gemini language, vision, and embedding models.',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/models',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'openrouter',
    name: 'OpenRouter',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    envVars: ['OPENROUTER_API_KEY'],
    authTypes: ['api_key', 'oauth_pkce'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'OpenRouter aggregated access to many hosted language and vision models.',
    docsUrl: 'https://openrouter.ai/models',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'deepseek',
    name: 'DeepSeek',
    npmPackage: '@ai-sdk/deepseek',
    apiStyle: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com',
    envVars: ['DEEPSEEK_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'DeepSeek reasoning and general-purpose language models.',
    docsUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'groq',
    name: 'Groq',
    npmPackage: '@ai-sdk/groq',
    apiStyle: 'groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    envVars: ['GROQ_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Groq low-latency hosted language and vision models.',
    docsUrl: 'https://console.groq.com/docs/models',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'mistral',
    name: 'Mistral AI',
    npmPackage: '@ai-sdk/mistral',
    apiStyle: 'mistral',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    envVars: ['MISTRAL_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Mistral AI language, vision, and embedding models.',
    docsUrl: 'https://docs.mistral.ai/getting-started/models/',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'xai',
    name: 'xAI',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://api.x.ai/v1',
    envVars: ['XAI_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'xAI Grok language and vision models.',
    docsUrl: 'https://docs.x.ai/docs/models',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'together',
    name: 'Together AI',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    envVars: ['TOGETHER_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Together AI open-model inference platform.',
    docsUrl: 'https://docs.together.ai/docs/serverless-models',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'fireworks',
    name: 'Fireworks AI',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1/',
    envVars: ['FIREWORKS_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Fireworks AI fast hosted open-model inference.',
    docsUrl: 'https://fireworks.ai/docs/',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'deepinfra',
    name: 'DeepInfra',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepinfra.com/v1/openai',
    envVars: ['DEEPINFRA_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'DeepInfra hosted open-model inference and embeddings.',
    docsUrl: 'https://deepinfra.com/models',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'cerebras',
    name: 'Cerebras',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    envVars: ['CEREBRAS_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Cerebras high-throughput hosted language and vision models.',
    docsUrl: 'https://inference-docs.cerebras.ai/models/overview',
    capabilities: ['language', 'vision'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'vercel_gateway',
    name: 'Vercel AI Gateway',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'https://ai-gateway.vercel.sh/v1',
    envVars: ['AI_GATEWAY_API_KEY'],
    authTypes: ['api_key'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Vercel AI Gateway unified access to multiple model providers.',
    docsUrl: 'https://vercel.com/docs/ai-gateway',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'ollama',
    name: 'Ollama',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:11434/v1',
    envVars: ['OLLAMA_API_KEY'],
    authTypes: ['none'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: true,
    defaultHeaders: {},
    description: 'Local Ollama runtime via its OpenAI-compatible API.',
    docsUrl: 'https://docs.ollama.com/api/openai-compatibility',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'lmstudio',
    name: 'LM Studio',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    envVars: ['LMSTUDIO_API_KEY'],
    authTypes: ['none'],
    requiresBaseUrl: false,
    allowsCustomBaseUrl: true,
    isLocal: true,
    defaultHeaders: {},
    description: 'Local LM Studio server via its OpenAI-compatible API.',
    docsUrl: 'https://lmstudio.ai/models',
    capabilities: ['language', 'vision', 'embedding'],
    supportsModelDiscovery: true,
  }),
  defineProvider({
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    npmPackage: '@ai-sdk/openai-compatible',
    apiStyle: 'openai-compatible',
    defaultBaseUrl: '',
    envVars: [],
    authTypes: ['api_key'],
    requiresBaseUrl: true,
    allowsCustomBaseUrl: true,
    isLocal: false,
    defaultHeaders: {},
    description: 'Any user-supplied OpenAI-compatible chat completions endpoint.',
    docsUrl: '',
    capabilities: ['language'],
    supportsModelDiscovery: false,
  }),
]) as ProviderDefinition[];

const PROVIDER_LOOKUP = new Map<string, ProviderDefinition>(
  PROVIDERS.map((provider) => [provider.id, provider]),
);

export function getProvider(id: string): ProviderDefinition | undefined {
  return PROVIDER_LOOKUP.get(id);
}

export function listProviders(): ProviderDefinition[] {
  return [...PROVIDERS];
}

const LEGACY_PROVIDER_ALIASES: Record<string, ProviderId> = {
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  gemini: 'google',
  google_generative_ai: 'google',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  groq: 'groq',
  mistral: 'mistral',
  xai: 'xai',
  x_ai: 'xai',
  together: 'together',
  togetherai: 'together',
  together_ai: 'together',
  fireworks: 'fireworks',
  fireworks_ai: 'fireworks',
  deepinfra: 'deepinfra',
  deep_infra: 'deepinfra',
  cerebras: 'cerebras',
  vercel_gateway: 'vercel_gateway',
  vercel: 'vercel_gateway',
  gateway: 'vercel_gateway',
  ollama: 'ollama',
  lm_studio: 'lmstudio',
  'lm-studio': 'lmstudio',
  lmstudio: 'lmstudio',
  custom: 'custom',
  'openai-compatible': 'custom',
  openai_compatible: 'custom',
};

const BASE_URL_HOST_ALIASES: Record<string, ProviderId> = {
  'api.openai.com': 'openai',
  'api.anthropic.com': 'anthropic',
  'generativelanguage.googleapis.com': 'google',
  'openrouter.ai': 'openrouter',
  'api.deepseek.com': 'deepseek',
  'api.groq.com': 'groq',
  'api.mistral.ai': 'mistral',
  'api.x.ai': 'xai',
  'api.together.xyz': 'together',
  'api.together.ai': 'together',
  'api.fireworks.ai': 'fireworks',
  'api.deepinfra.com': 'deepinfra',
  'api.cerebras.ai': 'cerebras',
  'ai-gateway.vercel.sh': 'vercel_gateway',
};

function detectProviderFromBaseUrl(rawBaseUrl: string | undefined): ProviderId | null {
  const value = rawBaseUrl?.trim();
  if (!value) return null;

  let parsed: URL;
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      parsed = new URL(value);
    } else {
      const isLocalHost = /^(?:localhost|127\.0\.0\.1|\[?::1\]?)(?::|\/|$)/i.test(value);
      parsed = new URL(`${isLocalHost ? 'http' : 'https'}://${value}`);
    }
  } catch {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]';

  if (isLoopback) {
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if (port === '11434') return 'ollama';
    if (port === '1234') return 'lmstudio';
    if (hostname.includes('ollama')) return 'ollama';
    if (hostname.includes('lmstudio')) return 'lmstudio';
  }

  if (hostname.includes('ollama')) return 'ollama';
  if (hostname.includes('lmstudio') || hostname.includes('lm-studio')) return 'lmstudio';

  return BASE_URL_HOST_ALIASES[hostname] ?? null;
}

function detectProviderFromApiKey(apiKey: string | undefined): ProviderId | null {
  const key = apiKey?.trim();
  if (!key) return null;
  if (key.startsWith('sk-or-')) return 'openrouter';
  if (key.startsWith('AIza')) return 'google';
  if (key.startsWith('vck_')) return 'vercel_gateway';
  if (key.startsWith('gsk_')) return 'groq';
  if (key.startsWith('xai-')) return 'xai';
  if (/^sk-(?:proj|svcacct|admin)-/.test(key)) return 'openai';
  return null;
}

export interface LegacyProviderDetectionInput {
  provider?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
}

/**
 * Maps legacy provider names, known base URL hosts, and unambiguous API key
 * prefixes to registry provider IDs. It never rewrites model IDs and never uses
 * secret prefixes to substitute a different model.
 */
export function detectProviderFromLegacy(
  input: LegacyProviderDetectionInput = {},
): ProviderId | null {
  const rawProvider = input.provider?.trim().toLowerCase();
  if (rawProvider) {
    const alias = LEGACY_PROVIDER_ALIASES[rawProvider];
    if (alias) return alias;
  }

  const fromUrl = detectProviderFromBaseUrl(input.baseUrl ?? undefined);
  if (fromUrl) return fromUrl;

  const fromKey = detectProviderFromApiKey(input.apiKey ?? undefined);
  if (fromKey) return fromKey;

  if (input.baseUrl?.trim()) return 'custom';
  return null;
}

/**
 * Builds authentication/custom headers for a provider credential without
 * logging or mutating any input values.
 */
export function registryAuthHeaders(
  definition: ProviderDefinition,
  credential: CredentialInput,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(definition.defaultHeaders ?? {})) {
    if (typeof value === 'string') headers[name] = value;
  }

  const apiKey = credential.apiKey?.trim();
  const accessToken = credential.accessToken?.trim();
  const setBearer = (token: string) => {
    headers.Authorization = `Bearer ${token}`;
  };

  switch (credential.authType) {
    case 'api_key':
      if (apiKey) {
        if (definition.apiStyle === 'anthropic') {
          headers['x-api-key'] = apiKey;
        } else if (definition.apiStyle === 'google') {
          headers['x-goog-api-key'] = apiKey;
        } else {
          setBearer(apiKey);
        }
      } else if (accessToken) {
        setBearer(accessToken);
      }
      break;
    case 'oauth_pkce':
    case 'service_account':
    case 'entra_id':
    case 'aws_sigv4': {
      const token = accessToken || apiKey;
      if (token) setBearer(token);
      break;
    }
    case 'none':
      // Local providers need no auth by default, but remote local-compatible
      // servers may optionally accept an API key as a bearer token.
      if (apiKey) setBearer(apiKey);
      else if (accessToken) setBearer(accessToken);
      break;
  }

  if (definition.id === 'openai') {
    if (credential.organization) headers['OpenAI-Organization'] = credential.organization;
    if (credential.project) headers['OpenAI-Project'] = credential.project;
  }

  if (credential.headers) {
    for (const [name, value] of Object.entries(credential.headers)) {
      if (typeof value === 'string') headers[name] = value;
    }
  }

  return headers;
}
