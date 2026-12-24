import type { AutofillProfile } from './nextkinhr';

/** Single storage key holding the most recent autofill profile response. */
export const AUTOFILL_PROFILE_CACHE_KEY = 'nk:autofill-profile';

export interface AutofillProfileMeta {
  candidateId: string | null;
  profileRevision?: number | null;
  updatedAt?: string | null;
  screening?: Parameters<typeof import('../../src/lib/ai/verified-facts').buildVerifiedFacts>[2];
}

export interface AutofillSessionProfileResponse {
  data: AutofillProfile;
  meta?: AutofillProfileMeta;
}

export interface StoredAutofill {
  tokenKey: string;
  etag: string | null;
  body: AutofillSessionProfileResponse;
  savedAt: number;
  revision: number | null;
}

interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

const memory = new Map<string, StoredAutofill>();

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Non-reversible fingerprint of a bearer token so two accounts never share an entry. */
export function autofillTokenKey(token: string): string {
  return `t${token.length.toString(16)}_${fnv1a(token)}`;
}

function storageArea(): StorageArea | null {
  const scope = globalThis as unknown as {
    chrome?: { storage?: { local?: StorageArea } };
    browser?: { storage?: { local?: StorageArea } };
  };
  return scope.chrome?.storage?.local ?? scope.browser?.storage?.local ?? null;
}

function isStoredAutofill(value: unknown): value is StoredAutofill {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<StoredAutofill>;
  if (typeof entry.tokenKey !== 'string') return false;
  if (typeof entry.savedAt !== 'number') return false;
  if (entry.etag !== null && typeof entry.etag !== 'string') return false;
  if (entry.revision !== null && typeof entry.revision !== 'number') return false;
  return !!entry.body && typeof entry.body === 'object';
}

/** Reads the cached profile for this token, or null on a miss or storage failure. */
export async function readAutofillCache(token: string): Promise<StoredAutofill | null> {
  const tokenKey = autofillTokenKey(token);
  const area = storageArea();
  if (area) {
    try {
      const stored = await area.get(AUTOFILL_PROFILE_CACHE_KEY);
      const entry = stored[AUTOFILL_PROFILE_CACHE_KEY];
      if (!isStoredAutofill(entry) || entry.tokenKey !== tokenKey) return null;
      return entry;
    } catch {
      // Fall through to the in-memory copy when extension storage is unavailable.
    }
  }
  const entry = memory.get(AUTOFILL_PROFILE_CACHE_KEY);
  if (!entry || entry.tokenKey !== tokenKey) return null;
  return entry;
}

/** Stores the cached profile under the token fingerprint. Never throws. */
export async function writeAutofillCache(token: string, entry: StoredAutofill): Promise<void> {
  const value: StoredAutofill = { ...entry, tokenKey: autofillTokenKey(token) };
  memory.set(AUTOFILL_PROFILE_CACHE_KEY, value);
  const area = storageArea();
  if (!area) return;
  try {
    await area.set({ [AUTOFILL_PROFILE_CACHE_KEY]: value });
  } catch {
    // Storage is best-effort; the in-memory copy still serves this session.
  }
}

/** Drops the cached profile from both persistent and in-memory storage. Never throws. */
export async function clearAutofillCache(): Promise<void> {
  memory.delete(AUTOFILL_PROFILE_CACHE_KEY);
  const area = storageArea();
  if (!area) return;
  try {
    await area.remove(AUTOFILL_PROFILE_CACHE_KEY);
  } catch {
    // Nothing else to clear.
  }
}
