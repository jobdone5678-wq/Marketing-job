import 'server-only';
import { CaptureError } from '@/lib/db/admin';
import { resolveDefaultServerAiConfig } from './server-ai-config';

export function getAIModel() {
  return resolveDefaultServerAiConfig().model;
}

export function getAIResponseFormat() {
  return process.env.OPENAI_RESPONSE_FORMAT?.trim() === 'json_schema'
    ? ('json_schema' as const)
    : ('json_object' as const);
}

function configuration() {
  const resolved = resolveDefaultServerAiConfig();
  const baseURL = resolved.baseUrl?.trim().replace(/\/+$/, '') || undefined;
  const missing = resolved.apiKey ? [] : ['OPENAI_API_KEY'];
  const issues: string[] = [];

  if (resolved.configurationError) {
    issues.push(resolved.configurationError);
  }

  if (baseURL) {
    try {
      const url = new URL(baseURL);
      const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        issues.push(
          'Server AI base URL must be an HTTP(S) API base URL without credentials, query parameters or fragments.',
        );
      }
      if (process.env.NODE_ENV === 'production' && (isLocal || url.protocol !== 'https:')) {
        issues.push(
          'Production AI requires a public HTTPS API endpoint. A localhost gateway runs only on your computer.',
        );
      }
    } catch {
      issues.push('Server AI base URL must be a valid API base URL.');
    }
  }

  return {
    apiKey: resolved.apiKey,
    baseURL,
    model: resolved.model,
    providerId: resolved.providerId,
    missing: resolved.configurationError ? [] : missing,
    issues,
  };
}

export function aiConfiguration() {
  const { model, missing, issues } = configuration();
  return {
    configured: missing.length === 0 && issues.length === 0,
    provider: 'openai' as const,
    model,
    missing,
    issues,
  };
}

export function requireAIConfiguration() {
  const { apiKey, baseURL, model, missing, issues } = configuration();
  if (issues.length) throw new CaptureError(issues.join(' '), 503);
  if (missing.length) {
    throw new CaptureError(
      'AI is not configured in this server or worker. Set OPENAI_API_KEY (or AI_PROVIDER_DEFAULT_API_KEY / AI_GATEWAY_API_KEY) on the processing worker and server, then restart the configured service.',
      503,
    );
  }
  return { apiKey, baseURL: baseURL?.replace('//localhost:', '//127.0.0.1:'), model };
}
