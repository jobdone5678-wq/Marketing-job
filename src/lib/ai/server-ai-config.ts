import { getProvider } from './providers/registry';

const OPENAI_URL = 'https://api.openai.com/v1';
const SUBQ_URL = 'https://api.subq.ai/v1';
export const VERCEL_AI_GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1';
const DEFAULT_GATEWAY_MODEL = 'openai/gpt-4o-mini';
const DEFAULT_SUBQ_MODEL = 'subq-savant-1.4';

const KNOWN_PROVIDER_HOSTS: Readonly<Record<string, string>> = Object.freeze({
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
  'api.subq.ai': 'subq',
});

const PROVIDER_ENV_KEY_MAP: Readonly<Record<string, readonly string[]>> = Object.freeze({
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  google: ['GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  groq: ['GROQ_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  xai: ['XAI_API_KEY'],
  together: ['TOGETHER_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  deepinfra: ['DEEPINFRA_API_KEY'],
  cerebras: ['CEREBRAS_API_KEY'],
  vercel_gateway: ['AI_GATEWAY_API_KEY'],
  subq: ['SUBQ_API_KEY'],
});

export interface ResolvedServerAiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerId?: string;
  configurationError?: string;
}

function normalizeBase(url: string): string {
  return url.replace(/\/chat\/completions\/?$|\/+$/i, '');
}

function detectHostProvider(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const hostname = new URL(url).hostname.toLowerCase();
  return KNOWN_PROVIDER_HOSTS[hostname];
}

function detectKeyProvider(apiKey: string): {
  providerId: string;
  baseUrl: string;
  defaultModel: string;
} | undefined {
  if (apiKey.startsWith('vck_')) {
    return {
      providerId: 'vercel_gateway',
      baseUrl: VERCEL_AI_GATEWAY_URL,
      defaultModel: DEFAULT_GATEWAY_MODEL,
    };
  }
  if (apiKey.startsWith('AIza')) {
    return {
      providerId: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-2.5-flash',
    };
  }
  if (apiKey.startsWith('sk-or-')) {
    return {
      providerId: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'openai/gpt-4o-mini',
    };
  }
  if (apiKey.startsWith('gsk_')) {
    return {
      providerId: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
    };
  }
  if (apiKey.startsWith('xai-')) {
    return {
      providerId: 'xai',
      baseUrl: 'https://api.x.ai/v1',
      defaultModel: 'grok-2-latest',
    };
  }
  if (/^sk-(?:proj|svcacct|admin)-/.test(apiKey)) {
    return {
      providerId: 'openai',
      baseUrl: OPENAI_URL,
      defaultModel: 'gpt-4o-mini',
    };
  }
  return undefined;
}

function readExplicitProviderKey(providerId: string | undefined): string {
  if (!providerId) return '';
  const vars = PROVIDER_ENV_KEY_MAP[providerId];
  if (!vars) return '';
  for (const name of vars) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return '';
}

function defaultBaseUrlForProvider(providerId: string | undefined): string | undefined {
  if (!providerId) return undefined;
  if (providerId === 'subq') return SUBQ_URL;
  if (providerId === 'google') return 'https://generativelanguage.googleapis.com/v1beta/openai';
  return getProvider(providerId)?.defaultBaseUrl?.trim() || undefined;
}

export function resolveDefaultServerAiConfig(): ResolvedServerAiConfig {
  const defaultKey = process.env.AI_PROVIDER_DEFAULT_API_KEY?.trim();
  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  const gatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  const subqKey = process.env.SUBQ_API_KEY?.trim();
  const rawProvider = process.env.AI_PROVIDER?.trim().toLowerCase() || '';
  const provider =
    rawProvider === 'vercel' || rawProvider === 'gateway'
      ? 'vercel_gateway'
      : rawProvider === 'gemini'
        ? 'google'
        : rawProvider;
  const gatewaySelected = provider === 'vercel_gateway';
  const baseOverride = (
    defaultKey ? process.env.AI_PROVIDER_DEFAULT_BASE_URL : process.env.OPENAI_BASE_URL
  )?.trim();
  const subqBaseConfigured = !!baseOverride && normalizeBase(baseOverride) === SUBQ_URL;
  const overrideHost = baseOverride && URL.canParse(baseOverride)
    ? new URL(baseOverride).hostname.toLowerCase()
    : undefined;
  const overrideProvider = detectHostProvider(baseOverride);

  // Explicit SUBQ mode or SUBQ base URL paired with SUBQ_API_KEY.
  if (provider === 'subq' || (!gatewaySelected && subqBaseConfigured && subqKey)) {
    return {
      providerId: 'subq',
      baseUrl: SUBQ_URL,
      apiKey: subqKey || '',
      model: process.env.SUBQ_MODEL?.trim() || DEFAULT_SUBQ_MODEL,
      ...(!subqKey && {
        configurationError: 'Server AI is configured for SUBQ. Set SUBQ_API_KEY in Vercel.',
      }),
    };
  }

  // Explicit Vercel AI Gateway mode or gateway-only credential.
  if (gatewaySelected || (!defaultKey && !openAiKey && gatewayKey)) {
    const model = process.env.AI_GATEWAY_MODEL?.trim() || DEFAULT_GATEWAY_MODEL;
    if (baseOverride && overrideProvider && overrideProvider !== 'vercel_gateway') {
      return {
        providerId: 'vercel_gateway',
        baseUrl: VERCEL_AI_GATEWAY_URL,
        apiKey: '',
        model,
        configurationError: `Server AI configuration mismatch: AI_PROVIDER is set to "vercel_gateway", but base URL points to "${overrideHost}".`,
      };
    }
    return {
      providerId: 'vercel_gateway',
      baseUrl: VERCEL_AI_GATEWAY_URL,
      apiKey: gatewayKey || '',
      model: model.includes('/') ? model : `openai/${model}`,
    };
  }

  // Resolve key from AI_PROVIDER_DEFAULT_API_KEY, provider-specific env var, or OPENAI_API_KEY.
  const providerSpecificKey =
    provider && provider !== 'openai' && provider !== 'custom'
      ? readExplicitProviderKey(provider)
      : '';
  const usingDefaultFamily = Boolean(defaultKey);
  const apiKey = defaultKey || providerSpecificKey || openAiKey || '';
  const modelOverride = (
    usingDefaultFamily ? process.env.AI_PROVIDER_DEFAULT_MODEL : process.env.OPENAI_MODEL
  )?.trim();

  const detected = apiKey ? detectKeyProvider(apiKey) : undefined;

  // Preserve explicit SUBQ mismatch guard when a recognizable foreign key is paired with SUBQ URL.
  if (subqBaseConfigured && detected) {
    return {
      providerId: detected.providerId,
      baseUrl: detected.baseUrl,
      apiKey: '',
      model: modelOverride || detected.defaultModel,
      configurationError:
        'Server AI is configured for SUBQ. Set SUBQ_API_KEY in Vercel with a key issued by SUBQ.',
    };
  }

  // Never silently redirect an explicit AI_PROVIDER to a conflicting base URL.
  if (provider && provider !== 'custom' && baseOverride) {
    const hostMismatch =
      overrideProvider !== undefined
        ? overrideProvider !== provider
        : Boolean(defaultBaseUrlForProvider(provider));
    if (hostMismatch) {
      return {
        providerId: provider,
        baseUrl: baseOverride,
        apiKey: '',
        model: modelOverride || '',
        configurationError: `Server AI configuration mismatch: AI_PROVIDER is "${provider}", but the configured base URL points to "${overrideHost || 'an unrecognized host'}". Update AI_PROVIDER and base URL so they belong to the same provider.`,
      };
    }
  }

  // Never silently forward an unambiguous API key to a different provider's base URL
  // or silently rewrite the model to a paid default on mismatch.
  if (detected && baseOverride && overrideProvider !== detected.providerId) {
    return {
      providerId: detected.providerId,
      baseUrl: baseOverride,
      apiKey: '',
      model: modelOverride || '',
      configurationError: `Server AI configuration mismatch: the configured API key belongs to "${detected.providerId}", but the configured base URL points to "${overrideHost || 'another provider'}". Align the API key, base URL, and model to the same provider.`,
    };
  }

  // Reject explicit AI_PROVIDER conflicting with an unambiguous API key prefix.
  if (provider && provider !== 'custom' && detected && detected.providerId !== provider) {
    return {
      providerId: provider,
      baseUrl: baseOverride || defaultBaseUrlForProvider(provider) || OPENAI_URL,
      apiKey: '',
      model: modelOverride || '',
      configurationError: `Server AI configuration mismatch: AI_PROVIDER is "${provider}", but the configured API key belongs to "${detected.providerId}".`,
    };
  }

  const effectiveProviderId =
    (provider && provider !== 'custom' ? provider : undefined) ||
    overrideProvider ||
    detected?.providerId ||
    (baseOverride ? 'custom' : 'openai');

  const baseUrl =
    baseOverride ||
    detected?.baseUrl ||
    defaultBaseUrlForProvider(effectiveProviderId) ||
    OPENAI_URL;

  const model =
    modelOverride ||
    detected?.defaultModel ||
    (effectiveProviderId === 'openrouter' || effectiveProviderId === 'vercel_gateway'
      ? 'openai/gpt-4o-mini'
      : 'gpt-4o-mini');

  const hostname = URL.canParse(baseUrl) ? new URL(baseUrl).hostname.toLowerCase() : '';
  if (hostname === 'generativelanguage.googleapis.com' && modelOverride && !modelOverride.startsWith('gemini-')) {
    return {
      providerId: 'google',
      baseUrl,
      apiKey: '',
      model: modelOverride,
      configurationError: `Server AI configuration mismatch: model "${modelOverride}" is not compatible with Google Gemini.`,
    };
  }

  return {
    providerId: effectiveProviderId,
    baseUrl,
    apiKey,
    model,
  };
}

/**
 * Checks rollback feature flag SERVER_ENABLE_VERCEL_AI_SDK.
 * Enabled by default; set to 'false' or '0' to use the legacy client.
 */
export function isVercelAiSdkEnabled(): boolean {
  const flag = process.env.SERVER_ENABLE_VERCEL_AI_SDK;
  return flag !== 'false' && flag !== '0';
}
