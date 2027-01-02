/**
 * Shared provider error classification and safe, actionable user-facing messages.
 * Never includes API keys, auth headers, or raw upstream gateway request IDs.
 */

export interface AiErrorSourceContext {
  providerId?: string | null;
  modelId?: string | null;
  baseUrl?: string | null;
  source?: string | null;
  providerMode?: string | null;
}

function readErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown; statusCode?: unknown }).status;
  if (typeof status === 'number' && Number.isFinite(status)) return status;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === 'number' && Number.isFinite(statusCode)) return statusCode;
  return null;
}

function readErrorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const e = error as { message?: unknown; responseBody?: unknown; code?: unknown };
  return [
    typeof e.code === 'string' ? e.code : '',
    typeof e.message === 'string' ? e.message : '',
    typeof e.responseBody === 'string' ? e.responseBody : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function isModelUnavailableError(error: unknown): boolean {
  const status = readErrorStatus(error);
  const text = readErrorText(error);
  if (status === 404) return true;
  if (/MODEL_NOT_FOUND/i.test(text)) return true;
  if (
    (status === 400 || status === 403 || status === 422 || status === null) &&
    /model[^.\n]{0,60}(?:does not exist|not found|not available|no longer available|unknown model|invalid model)|(?:no such model|unknown model)/i.test(
      text,
    )
  ) {
    return true;
  }
  return false;
}

export function isPaymentRequiredError(error: unknown): boolean {
  const status = readErrorStatus(error);
  if (status === 402) return true;
  const text = readErrorText(error);
  return /PAYMENT_REQUIRED|INSUFFICIENT_QUOTA|QUOTA_EXCEEDED/i.test(text);
}

export function safeProviderHost(baseUrl?: string | null): string | null {
  if (!baseUrl || typeof baseUrl !== 'string') return null;
  try {
    return new URL(baseUrl).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export function describeConfigOwner(context?: AiErrorSourceContext): {
  isServerManaged: boolean;
  label: string;
} {
  const source = context?.source?.trim().toLowerCase();
  const mode = context?.providerMode?.trim().toLowerCase();
  if (source === 'server_default' || (!source && mode === 'server')) {
    return { isServerManaged: true, label: 'server AI configuration' };
  }
  if (source === 'task_override') {
    return { isServerManaged: false, label: 'your AI Provider Settings (task override)' };
  }
  return { isServerManaged: false, label: 'your Portal AI Provider Settings' };
}

export function formatModelUnavailableMessage(context?: AiErrorSourceContext): string {
  const model = context?.modelId?.trim();
  const host = safeProviderHost(context?.baseUrl);
  const providerLabel =
    host ||
    (context?.providerId?.trim() && context.providerId !== 'custom'
      ? context.providerId.trim()
      : 'the configured AI provider');
  const owner = describeConfigOwner(context);
  const subject = model ? `Model "${model}"` : 'The configured AI model';

  if (owner.isServerManaged) {
    return `${subject} is unavailable or does not exist on ${providerLabel} (from ${owner.label}). Check the server AI model setting in Vercel or switch to your own key in AI Provider Settings.`;
  }
  return `${subject} is unavailable or does not exist on ${providerLabel} (from ${owner.label}). Open Profile -> AI Provider Settings to choose an available model or switch to Server mode.`;
}

export function formatPaymentRequiredMessage(context?: AiErrorSourceContext): string {
  const host = safeProviderHost(context?.baseUrl);
  const providerLabel =
    host ||
    (context?.providerId?.trim() && context.providerId !== 'custom'
      ? context.providerId.trim()
      : 'the configured AI provider');
  const owner = describeConfigOwner(context);
  return `The AI provider (${providerLabel}) returned Payment Required (HTTP 402) using ${owner.label}. Check credits/spending limits or select an authorized free model in AI Provider Settings.`;
}
