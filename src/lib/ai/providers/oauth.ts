import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { getEncryptionKey } from '../encryption';

export const OPENROUTER_AUTHORIZE_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_TOKEN_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
export const OPENROUTER_ORIGIN = 'https://openrouter.ai';
export const OPENROUTER_OAUTH_COOKIE = 'ai_oauth_openrouter';
export const OPENROUTER_OAUTH_COOKIE_PATH = '/api/ai/oauth/openrouter';
export const OPENROUTER_OAUTH_MAX_AGE_SECONDS = 600;
export const OPENROUTER_OAUTH_SESSION_MS = 10 * 60 * 1000;

const COOKIE_AAD = Buffer.from('openrouter_oauth_pkce_cookie_v1', 'utf8');

export interface PkcePair {
  state: string;
  verifier: string;
  challenge: string;
}

export interface BuildOpenRouterAuthorizeUrlInput {
  callbackUrl: string;
  challenge: string;
  state?: string | null;
}

export interface OpenRouterOAuthSessionInput {
  state: string;
  verifier: string;
  userId: string;
  returnTo?: string | null;
  expires?: number;
  expiresAt?: number;
}

export interface OpenRouterOAuthSession {
  state: string;
  verifier: string;
  userId: string;
  returnTo: string;
  expires: number;
  expiresAt: number;
}

export interface OAuthCookieOptions {
  key?: string | Buffer;
  now?: number;
}

export interface ExchangeOpenRouterCodeOptions {
  code: string;
  verifier?: string;
  codeVerifier?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OpenRouterKeyExchangeResult {
  key: string;
  userId: string | null;
}

export class OpenRouterOAuthError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(message: string, code = 'OAUTH_ERROR', status?: number) {
    super(message);
    this.name = 'OpenRouterOAuthError';
    this.code = code;
    this.status = status;
  }
}

/** Generates a PKCE verifier/challenge pair (S256) and a random state value. */
export function generatePkce(): PkcePair {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { state, verifier, challenge };
}

/** Builds the official OpenRouter PKCE authorization URL. */
export function buildOpenRouterAuthorizeUrl({
  callbackUrl,
  challenge,
  state,
}: BuildOpenRouterAuthorizeUrlInput): string {
  if (typeof callbackUrl !== 'string' || !callbackUrl.trim()) {
    throw new Error('callbackUrl is required.');
  }
  if (typeof challenge !== 'string' || !challenge.trim()) {
    throw new Error('challenge is required.');
  }
  const params = new URLSearchParams();
  params.set('callback_url', callbackUrl.trim());
  params.set('code_challenge', challenge.trim());
  params.set('code_challenge_method', 'S256');
  if (typeof state === 'string' && state.trim()) {
    params.set('state', state.trim());
  }
  return `${OPENROUTER_AUTHORIZE_URL}?${params.toString()}`;
}

/** Sanitizes post-OAuth redirects to /dashboard/... or /. */
export function sanitizeReturnTo(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (trimmed === '/') return '/';
  if (!trimmed.startsWith('/dashboard/')) return fallback;
  if (
    trimmed.length > 500 ||
    trimmed.includes('//') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    /[\r\n\u0000?#]/.test(trimmed)
  ) {
    return fallback;
  }
  const segments = trimmed.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    return fallback;
  }
  return trimmed;
}

export const sanitizeOAuthReturnTo = sanitizeReturnTo;

function resolveCookieKey(keyOverride?: string | Buffer): Buffer {
  return getEncryptionKey(keyOverride);
}

function resolveStoredSession(input: unknown, now: number): OpenRouterOAuthSession | null {
  if (!input || typeof input !== 'object') return null;
  const parsed = input as Record<string, unknown>;
  const state = typeof parsed.state === 'string' ? parsed.state.trim() : '';
  const verifier = typeof parsed.verifier === 'string' ? parsed.verifier.trim() : '';
  const userId = typeof parsed.userId === 'string' ? parsed.userId.trim() : '';
  const expiresValue =
    typeof parsed.expires === 'number'
      ? parsed.expires
      : typeof parsed.expiresAt === 'number'
        ? parsed.expiresAt
        : NaN;
  if (!state || !verifier || !userId) return null;
  if (!Number.isFinite(expiresValue) || expiresValue <= now) return null;
  return {
    state,
    verifier,
    userId,
    returnTo: sanitizeReturnTo(parsed.returnTo),
    expires: expiresValue,
    expiresAt: expiresValue,
  };
}

/** Encrypts an OAuth PKCE session into an opaque cookie token. */
export function createOAuthStateCookie(
  input: OpenRouterOAuthSessionInput,
  options: OAuthCookieOptions = {},
): string {
  const state = typeof input?.state === 'string' ? input.state.trim() : '';
  const verifier = typeof input?.verifier === 'string' ? input.verifier.trim() : '';
  const userId = typeof input?.userId === 'string' ? input.userId.trim() : '';
  if (!state || !verifier || !userId) {
    throw new Error('OAuth state cookie requires state, verifier, and userId.');
  }
  const expiresValue =
    typeof input.expires === 'number'
      ? input.expires
      : typeof input.expiresAt === 'number'
        ? input.expiresAt
        : (options.now ?? Date.now()) + OPENROUTER_OAUTH_SESSION_MS;
  if (!Number.isFinite(expiresValue)) {
    throw new Error('OAuth state cookie requires a numeric expiry.');
  }
  const payload = {
    state,
    verifier,
    userId,
    returnTo: sanitizeReturnTo(input.returnTo),
    expires: expiresValue,
  };
  const key = resolveCookieKey(options.key);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(COOKIE_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString('base64url');
}

/** Decrypts and validates an OAuth PKCE session cookie. Returns null if invalid or expired. */
export function readOAuthStateCookie(
  token: string | null | undefined,
  options: OAuthCookieOptions = {},
): OpenRouterOAuthSession | null {
  if (!token || typeof token !== 'string') return null;
  try {
    const data = Buffer.from(token, 'base64url');
    if (data.length < 29) return null;
    const iv = data.subarray(0, 12);
    const authTag = data.subarray(12, 28);
    const ciphertext = data.subarray(28);
    const key = resolveCookieKey(options.key);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(COOKIE_AAD);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plaintext) as unknown;
    return resolveStoredSession(parsed, options.now ?? Date.now());
  } catch {
    return null;
  }
}

export const encryptOAuthCookie = createOAuthStateCookie;
export const decryptOAuthCookie = readOAuthStateCookie;

export function secureCompareStrings(left: unknown, right: unknown): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
  );
}

export function readCookieValue(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function buildOAuthCookieHeader(
  value: string,
  {
    maxAge = OPENROUTER_OAUTH_MAX_AGE_SECONDS,
    secure = false,
    path = OPENROUTER_OAUTH_COOKIE_PATH,
  }: { maxAge?: number; secure?: boolean; path?: string } = {},
): string {
  let cookie = `${OPENROUTER_OAUTH_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=${maxAge}`;
  if (secure) cookie += '; Secure';
  return cookie;
}

export function buildClearOAuthCookieHeader(secure = false): string {
  return buildOAuthCookieHeader('', { maxAge: 0, secure });
}

/** Exchanges an OpenRouter authorization code + PKCE verifier for an API key. */
export async function exchangeOpenRouterCode(
  input: ExchangeOpenRouterCodeOptions | string,
  maybeOptions?: Omit<ExchangeOpenRouterCodeOptions, 'code'>,
): Promise<OpenRouterKeyExchangeResult> {
  const options: ExchangeOpenRouterCodeOptions =
    typeof input === 'string' ? { code: input, ...(maybeOptions ?? {}) } : input;

  const code = typeof options.code === 'string' ? options.code.trim() : '';
  const verifier =
    typeof options.verifier === 'string'
      ? options.verifier.trim()
      : typeof options.codeVerifier === 'string'
        ? options.codeVerifier.trim()
        : '';
  if (!code) {
    throw new OpenRouterOAuthError('Missing authorization code.', 'MISSING_CODE');
  }
  if (!verifier) {
    throw new OpenRouterOAuthError('Missing PKCE verifier.', 'MISSING_VERIFIER');
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 15000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? typeof AbortSignal.any === 'function'
      ? AbortSignal.any([options.signal, timeoutSignal])
      : options.signal
    : timeoutSignal;

  let response: Response;
  try {
    response = await fetchImpl(OPENROUTER_TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        code,
        code_verifier: verifier,
        code_challenge_method: 'S256',
      }),
      signal,
      cache: 'no-store',
      redirect: 'error',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isTimeout =
      /timeout/i.test(message) ||
      (signal.reason && /timeout/i.test(String(signal.reason)));
    throw new OpenRouterOAuthError(
      isTimeout ? 'OpenRouter token exchange timed out.' : 'OpenRouter token exchange failed.',
      'TOKEN_EXCHANGE_FAILED',
      isTimeout ? 504 : 502,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OpenRouterOAuthError(
      'OpenRouter returned an invalid token response.',
      'INVALID_EXCHANGE_RESPONSE',
      response.status,
    );
  }

  if (!response.ok) {
    throw new OpenRouterOAuthError(
      `OpenRouter token exchange failed (HTTP ${response.status}).`,
      'TOKEN_EXCHANGE_FAILED',
      response.status,
    );
  }

  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const key = typeof record.key === 'string' ? record.key.trim() : '';
  if (!key) {
    throw new OpenRouterOAuthError(
      'OpenRouter did not return an API key.',
      'MISSING_EXCHANGE_KEY',
      502,
    );
  }
  const providerUserId =
    typeof record.user_id === 'string' && record.user_id.trim()
      ? record.user_id.trim()
      : null;
  return { key, userId: providerUserId };
}

export const exchangeCodeForOpenRouterKey = exchangeOpenRouterCode;
