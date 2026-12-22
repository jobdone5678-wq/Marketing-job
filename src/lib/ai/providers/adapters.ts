import type { LanguageModel } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createMistral } from '@ai-sdk/mistral';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { getProvider } from './registry';
import type { AdapterSettings, ProviderApiStyle, ProviderId } from './types';

function adapterNameFor(providerId: ProviderId): ProviderApiStyle {
  switch (providerId) {
    case 'openai':
      return 'openai';
    case 'anthropic':
      return 'anthropic';
    case 'google':
      return 'google';
    case 'groq':
      return 'groq';
    case 'mistral':
      return 'mistral';
    case 'deepseek':
      return 'deepseek';
    default:
      return 'openai-compatible';
  }
}

function mergeHeaders(
  defaults: Record<string, string>,
  custom: Record<string, string> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(defaults ?? {})) {
    if (typeof value === 'string') merged[name] = value;
  }
  if (custom) {
    for (const [name, value] of Object.entries(custom)) {
      if (typeof value === 'string') merged[name] = value;
    }
  }
  return merged;
}

function requireToken(settings: AdapterSettings): string | undefined {
  return settings.apiKey?.trim() || settings.accessToken?.trim() || undefined;
}

function resolveBaseUrl(settings: AdapterSettings, providerId: ProviderId): string {
  const definition = getProvider(providerId);
  if (!definition) {
    throw new Error(`Unknown AI provider: ${providerId}`);
  }

  const provided = settings.baseUrl?.trim();
  if (definition.requiresBaseUrl && !provided) {
    throw new Error(`${definition.name} requires a base URL.`);
  }

  const baseUrl = provided || definition.defaultBaseUrl.trim();
  if (definition.requiresBaseUrl && !baseUrl) {
    throw new Error(`${definition.name} requires a base URL.`);
  }
  return baseUrl;
}

function createCompatibleModel(settings: AdapterSettings, baseUrl: string): LanguageModel {
  const definition = getProvider(settings.providerId);
  const provider = createOpenAICompatible({
    name: settings.providerId,
    baseURL: baseUrl,
    apiKey: requireToken(settings),
    headers: mergeHeaders(definition?.defaultHeaders ?? {}, settings.headers),
    fetch: settings.fetchFn,
  });
  return provider(settings.modelId);
}

export async function createLanguageModel(settings: AdapterSettings): Promise<LanguageModel> {
  const providerId = settings.providerId?.trim();
  if (!providerId) {
    throw new Error('An AI provider ID is required.');
  }

  const definition = getProvider(providerId);
  if (!definition) {
    throw new Error(`Unknown AI provider: ${providerId}`);
  }

  const modelId = settings.modelId?.trim();
  if (!modelId) {
    throw new Error('A model ID is required.');
  }

  const baseUrl = resolveBaseUrl(settings, providerId);
  const headers = mergeHeaders(definition.defaultHeaders, settings.headers);
  const apiKey = settings.apiKey?.trim() || undefined;
  const accessToken = settings.accessToken?.trim() || undefined;
  const fetchFn = settings.fetchFn;

  switch (definition.apiStyle) {
    case 'openai': {
      const provider = createOpenAI({
        apiKey: apiKey || accessToken,
        baseURL: baseUrl,
        headers,
        organization: settings.organization,
        project: settings.project,
        fetch: fetchFn,
      });
      // Use Chat Completions (not the Responses API) so existing structured
      // output fallback tiers and OpenAI-compatible gateways keep parity.
      return provider.chat(modelId);
    }
    case 'anthropic': {
      const provider = createAnthropic({
        ...(apiKey ? { apiKey } : {}),
        ...(accessToken && !apiKey ? { authToken: accessToken } : {}),
        baseURL: baseUrl,
        headers,
        fetch: fetchFn,
      });
      return provider(modelId);
    }
    case 'google': {
      const provider = createGoogleGenerativeAI({
        apiKey: apiKey || accessToken,
        baseURL: baseUrl,
        headers,
        fetch: fetchFn,
      });
      return provider(modelId);
    }
    case 'groq': {
      const provider = createGroq({
        apiKey: apiKey || accessToken,
        baseURL: baseUrl,
        headers,
        fetch: fetchFn,
      });
      return provider(modelId);
    }
    case 'mistral': {
      const provider = createMistral({
        apiKey: apiKey || accessToken,
        baseURL: baseUrl,
        headers,
        fetch: fetchFn,
      });
      return provider(modelId);
    }
    case 'deepseek': {
      const provider = createDeepSeek({
        apiKey: apiKey || accessToken,
        baseURL: baseUrl,
        headers,
        fetch: fetchFn,
      });
      return provider(modelId);
    }
    case 'openai-compatible':
    default:
      return createCompatibleModel({ ...settings, modelId }, baseUrl);
  }
}

export { adapterNameFor };
