import { cacheGet, cacheSet, CACHE_KEYS } from '../db/cache';
import {
  dedupeDiscoveredContacts,
  validateAndBuildContact,
} from './contact-extraction';
import type { CoverLetterDbClient, DiscoveredContact } from './types';

export const FREEHIRE_CONTACT_TIMEOUT_MS = 2_500;
export const FREEHIRE_CONTACT_CACHE_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_NOT_FOUND_TTL_SECONDS = 10 * 60;
const NEGATIVE_TRANSIENT_TTL_SECONDS = 120;

export interface FreeHireLookupOptions {
  db?: CoverLetterDbClient;
  fetchFn?: typeof fetch;
  apiBase?: string;
  apiKey?: string | null;
  timeoutMs?: number;
  nowMs?: number;
  bypassMemoryCache?: boolean;
}

export interface FreeHireLookupResult {
  ok: boolean;
  contacts: DiscoveredContact[];
  cached: boolean;
  fetchedAt: string;
  reason?:
    | 'timeout'
    | 'rate_limited'
    | 'not_found'
    | 'unauthenticated'
    | 'upstream_error'
    | 'invalid_payload';
}

interface CacheEntry {
  contacts: DiscoveredContact[];
  fetchedAt: string;
  expiresAtMs: number;
}

const memoryCache = new Map<string, CacheEntry>();

export function clearFreeHireContactMemoryCache(): void {
  memoryCache.clear();
}

function resolveApiBase(override?: string): string {
  const raw =
    override ||
    process.env.FREEHIRE_API_URL ||
    process.env.NEXT_PUBLIC_FREEHIRE_API_URL ||
    'https://freehire.me';
  return raw.replace(/\/+$/, '');
}

function resolveServerApiKey(override?: string | null): string | null {
  if (override !== undefined) {
    return override && override.trim() ? override.trim() : null;
  }
  const envKey = process.env.FREEHIRE_API_KEY;
  return envKey && envKey.trim() ? envKey.trim() : null;
}

function normalizeUpstreamContacts(payload: unknown): DiscoveredContact[] | null {
  if (!payload || typeof payload !== 'object') {
    if (Array.isArray(payload)) {
      return extractContactsFromArray(payload);
    }
    return null;
  }

  const record = payload as Record<string, unknown>;
  let rawList: unknown = null;

  if (Array.isArray(record.contacts)) {
    rawList = record.contacts;
  } else if (Array.isArray(record.data)) {
    rawList = record.data;
  } else if (
    record.data &&
    typeof record.data === 'object' &&
    Array.isArray((record.data as Record<string, unknown>).contacts)
  ) {
    rawList = (record.data as Record<string, unknown>).contacts;
  }

  if (!Array.isArray(rawList)) {
    return null;
  }

  return extractContactsFromArray(rawList);
}

function extractContactsFromArray(rawList: unknown[]): DiscoveredContact[] {
  const normalized: DiscoveredContact[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    const email = obj.email ?? obj.contact_email ?? obj.work_email;
    const name = obj.name ?? obj.full_name ?? obj.contact_name ?? null;
    const role = obj.role ?? obj.title ?? obj.job_title ?? obj.position ?? null;
    const verified =
      typeof obj.verified === 'boolean'
        ? obj.verified
        : typeof obj.is_verified === 'boolean'
          ? obj.is_verified
          : obj.verification_status === 'verified';

    const contact = validateAndBuildContact({
      email,
      name,
      role,
      source: 'freehire',
      verified,
    });
    if (contact) {
      normalized.push(contact);
    }
  }

  return dedupeDiscoveredContacts(normalized);
}

async function readCachedContacts(
  slug: string,
  nowMs: number,
  options?: FreeHireLookupOptions,
): Promise<CacheEntry | null> {
  if (!options?.bypassMemoryCache) {
    const mem = memoryCache.get(slug);
    if (mem) {
      if (mem.expiresAtMs > nowMs) {
        return mem;
      }
      memoryCache.delete(slug);
    }
  }

  if (!options?.db) return null;

  try {
    const { data, error } = await options.db
      .from('recruiter_contact_cache')
      .select('freehire_slug, contacts, fetched_at, expires_at')
      .eq('freehire_slug', slug)
      .maybeSingle();

    if (error || !data) return null;

    const expiresAtMs = Date.parse(String(data.expires_at || ''));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      return null;
    }

    const contacts = Array.isArray(data.contacts)
      ? extractContactsFromArray(data.contacts)
      : [];
    const fetchedAt =
      typeof data.fetched_at === 'string' && data.fetched_at
        ? data.fetched_at
        : new Date(nowMs).toISOString();

    const entry: CacheEntry = { contacts, fetchedAt, expiresAtMs };
    if (!options?.bypassMemoryCache) {
      memoryCache.set(slug, entry);
    }
    return entry;
  } catch {
    return null;
  }
}

async function writeCachedContacts(
  slug: string,
  contacts: DiscoveredContact[],
  nowMs: number,
  options?: FreeHireLookupOptions,
): Promise<string> {
  const fetchedAt = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + FREEHIRE_CONTACT_CACHE_TTL_MS;
  const expiresAt = new Date(expiresAtMs).toISOString();

  if (!options?.bypassMemoryCache) {
    memoryCache.set(slug, { contacts, fetchedAt, expiresAtMs });
  }

  if (options?.db) {
    try {
      await options.db.from('recruiter_contact_cache').upsert(
        {
          freehire_slug: slug,
          contacts,
          fetched_at: fetchedAt,
          expires_at: expiresAt,
        },
        { onConflict: 'freehire_slug' },
      );
    } catch {
      // Cache persistence is best-effort; never fail lookup if DB write errors
    }
  }

  return fetchedAt;
}

export async function fetchFreeHireRecruiterContacts(
  jobSlug: string,
  options?: FreeHireLookupOptions,
): Promise<FreeHireLookupResult> {
  const slug = jobSlug.trim();
  const nowMs = options?.nowMs ?? Date.now();
  const fallbackIso = new Date(nowMs).toISOString();

  if (!slug) {
    return {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'not_found',
    };
  }

  const useSharedRedis = !options?.db && !options?.fetchFn && !options?.bypassMemoryCache;
  if (useSharedRedis) {
    const redisHit = await cacheGet<FreeHireLookupResult>(CACHE_KEYS.recruiterContacts(slug));
    if (redisHit) {
      return { ...redisHit, cached: true };
    }
  }

  const cached = await readCachedContacts(slug, nowMs, options);
  if (cached) {
    const hit: FreeHireLookupResult = {
      ok: true,
      contacts: cached.contacts,
      cached: true,
      fetchedAt: cached.fetchedAt,
    };
    if (useSharedRedis) {
      const ttlSeconds = Math.max(1, Math.round((cached.expiresAtMs - nowMs) / 1000));
      cacheSet(CACHE_KEYS.recruiterContacts(slug), hit, ttlSeconds);
    }
    return hit;
  }

  const fetchImpl = options?.fetchFn ?? fetch;
  const apiBase = resolveApiBase(options?.apiBase);
  const apiKey = resolveServerApiKey(options?.apiKey);
  const timeoutMs = options?.timeoutMs ?? FREEHIRE_CONTACT_TIMEOUT_MS;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers['X-API-Key'] = apiKey;
  }

  let response: Response;
  try {
    response = await fetchImpl(
      `${apiBase}/api/v1/jobs/${encodeURIComponent(slug)}/recruiter-contacts`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      },
    );
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    const res: FreeHireLookupResult = {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: isTimeout ? 'timeout' : 'upstream_error',
    };
    if (useSharedRedis) {
      cacheSet(CACHE_KEYS.recruiterContacts(slug), res, NEGATIVE_TRANSIENT_TTL_SECONDS);
    }
    return res;
  }

  if (response.status === 404) {
    const res: FreeHireLookupResult = {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'not_found',
    };
    if (useSharedRedis) {
      cacheSet(CACHE_KEYS.recruiterContacts(slug), res, NEGATIVE_NOT_FOUND_TTL_SECONDS);
    }
    return res;
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'unauthenticated',
    };
  }

  if (response.status === 429) {
    return {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'rate_limited',
    };
  }

  if (!response.ok) {
    const res: FreeHireLookupResult = {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'upstream_error',
    };
    if (useSharedRedis) {
      cacheSet(CACHE_KEYS.recruiterContacts(slug), res, NEGATIVE_TRANSIENT_TTL_SECONDS);
    }
    return res;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'invalid_payload',
    };
  }

  const contacts = normalizeUpstreamContacts(payload);
  if (contacts === null) {
    return {
      ok: false,
      contacts: [],
      cached: false,
      fetchedAt: fallbackIso,
      reason: 'invalid_payload',
    };
  }

  const fetchedAt = await writeCachedContacts(slug, contacts, nowMs, options);
  const result: FreeHireLookupResult = {
    ok: true,
    contacts,
    cached: false,
    fetchedAt,
  };
  if (useSharedRedis) {
    cacheSet(
      CACHE_KEYS.recruiterContacts(slug),
      result,
      Math.round(FREEHIRE_CONTACT_CACHE_TTL_MS / 1000),
    );
  }
  return result;
}
