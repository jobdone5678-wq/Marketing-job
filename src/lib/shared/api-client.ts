import { cachedFetchJson } from '@/lib/shared/client-cache';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number | null
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...options?.headers,
      },
    });
  } catch {
    throw new ApiRequestError(
      'Could not reach NextKinHR. Check your internet connection or proxy/VPN, then check the saved request status.',
      null
    );
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiRequestError(
      'The server returned an unreadable response. Retry the status check.',
      response.status
    );
  }
  if (!response.ok)
    throw new ApiRequestError(data.error || 'The request failed. Retry.', response.status);
  return data as T;
}

export async function api<T>(url: string, options?: RequestInit): Promise<T> {
  return requestJson<T>(url, options);
}

export type ApiCachedOptions = RequestInit & {
  freshMs?: number;
  staleMs?: number;
  cacheKey?: string;
};

export async function apiCached<T>(url: string, options?: ApiCachedOptions): Promise<T> {
  const { freshMs, staleMs, cacheKey, ...init } = options ?? {};
  const method = (init.method ?? 'GET').toUpperCase();
  const bodyless = init.body === undefined || init.body === null;
  const cacheable = (method === 'GET' || method === 'HEAD') && bodyless;

  if (!cacheable) return requestJson<T>(url, init);

  const key = cacheKey ?? `api:${url}`;
  return cachedFetchJson(key, () => requestJson<T>(url, init), { freshMs, staleMs });
}
