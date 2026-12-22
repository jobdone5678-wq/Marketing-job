import 'server-only';
import { generateText } from 'ai';
import { createLanguageModel } from './providers/adapters';
import { detectProviderFromLegacy } from './providers/registry';

type Configuration = { apiKey: string; baseURL?: string; model: string };
const networkCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EACCES',
  'EPERM',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

// Explicit operator check only: no database, task claiming, or real document input.
export async function checkAITransport(config: Configuration, local: Record<string, string> = {}) {
  const effective = {
    OPENAI_BASE_URL: config.baseURL || 'https://api.openai.com/v1',
    OPENAI_API_KEY: config.apiKey,
    OPENAI_MODEL: config.model,
  };
  const localDifferences = Object.entries(effective)
    .filter(([name, value]) => {
      if (!local[name]?.trim()) return false;
      const expected = local[name].trim();
      if (name === 'OPENAI_BASE_URL')
        return (
          expected.replace('//localhost:', '//127.0.0.1:').replace(/\/+$/, '') !==
          value.replace(/\/+$/, '')
        );
      return expected !== value;
    })
    .map(([name]) => name);
  const endpoint = new URL(effective.OPENAI_BASE_URL).origin;
  const detectedProvider = detectProviderFromLegacy({
    baseUrl: effective.OPENAI_BASE_URL,
    apiKey: effective.OPENAI_API_KEY,
  });
  const providerId =
    detectedProvider === 'google' && /\/openai\/?$/i.test(effective.OPENAI_BASE_URL)
      ? 'custom'
      : detectedProvider ?? 'custom';

  try {
    const model = await createLanguageModel({
      providerId,
      modelId: config.model,
      baseUrl: config.baseURL,
      apiKey: effective.OPENAI_API_KEY,
    });
    const result = await generateText({
      model,
      messages: [
        {
          role: 'user',
          content: 'Invented connection test only. Return JSON with test equal to true.',
        },
      ],
      abortSignal: AbortSignal.timeout(20000),
      maxRetries: 0,
    });
    return { ok: !!result.text, endpoint, localDifferences };
  } catch (error: unknown) {
    let code: string | null = null;
    let cause: unknown = error;
    for (let i = 0; i < 6 && cause && typeof cause === 'object'; i++) {
      const entry = cause as { code?: unknown; cause?: unknown };
      if (typeof entry.code === 'string' && networkCodes.has(entry.code)) code = entry.code;
      cause = entry.cause;
    }
    const errorRecord =
      error && typeof error === 'object'
        ? (error as { statusCode?: unknown; status?: unknown; name?: unknown; message?: unknown; cause?: unknown })
        : {};
    const causeRecord =
      errorRecord.cause && typeof errorRecord.cause === 'object'
        ? (errorRecord.cause as { statusCode?: unknown; status?: unknown; name?: unknown; message?: unknown })
        : {};
    const rawStatus =
      errorRecord.statusCode ??
      errorRecord.status ??
      causeRecord.statusCode ??
      causeRecord.status ??
      null;
    const status = typeof rawStatus === 'number' ? rawStatus : null;
    const errorText = [
      String(errorRecord.name ?? ''),
      String(errorRecord.message ?? ''),
      String(causeRecord.name ?? ''),
      String(causeRecord.message ?? ''),
    ]
      .join(' ')
      .toLowerCase();
    const isTimeout = /timeout|timed out/.test(errorText);
    const isConnection =
      code !== null ||
      /apiconnectionerror|connection error|fetch failed|socket|enotfound|econnrefused/.test(errorText);
    const failure = isTimeout
      ? 'timeout'
      : isConnection
        ? 'connection'
        : status === 401
          ? 'authentication'
          : status === 402
            ? 'payment_required'
            : status === 403
              ? 'access_denied'
              : status === 400 || status === 404 || status === 422
                ? 'request_rejected'
                : status === 429
                  ? 'rate_limited'
                  : status !== null && status >= 500
                    ? 'provider_unavailable'
                    : 'provider';
    return { ok: false, endpoint, localDifferences, failure, status, code };
  }
}
