type CacheEntry<T> = {
  value: T;
  freshUntil: number;
  staleUntil: number;
};

type CacheOptions = {
  freshMs?: number;
  staleMs?: number;
};

type CacheListener = () => void;

const DEFAULT_FRESH_MS = 30_000;
const DEFAULT_STALE_MS = 300_000;

const entries = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<CacheListener>>();

function notifyListeners(key: string): void {
  const keyListeners = listeners.get(key);
  if (!keyListeners) return;
  for (const listener of [...keyListeners]) listener();
}

function isCacheable(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/**
 * Resolves a value for `key`, sharing one in-flight fetcher per key so concurrent
 * callers never duplicate the same request. Failures and empty results are not cached.
 */
function fetchShared<T>(
  key: string,
  fetcher: () => Promise<T>,
  freshMs: number,
  staleMs: number
): Promise<T> {
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  // Holder lets the async body compare itself against the live in-flight entry
  // without a self-referencing const.
  const current: { promise?: Promise<T> } = {};
  const request = (async () => {
    const value = await fetcher();
    // Only store when this request is still the live one for the key (it may have
    // been invalidated while in flight).
    if (isCacheable(value) && inFlight.get(key) === current.promise) {
      const now = Date.now();
      entries.set(key, { value, freshUntil: now + freshMs, staleUntil: now + staleMs });
      notifyListeners(key);
    }
    return value;
  })();

  current.promise = request;
  inFlight.set(key, request);
  const settle = () => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  };
  request.then(settle, settle);
  return request;
}

function revalidateInBackground<T>(
  key: string,
  fetcher: () => Promise<T>,
  freshMs: number,
  staleMs: number
): void {
  if (inFlight.has(key)) return;
  // Background failures are swallowed here; the caller already received the stale value.
  void fetchShared(key, fetcher, freshMs, staleMs).catch(() => undefined);
}

/**
 * Browser-safe SWR-style cache. Fresh hits resolve immediately, stale hits resolve
 * immediately and revalidate in the background, misses await the fetcher.
 */
export async function cachedFetchJson<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts?: CacheOptions
): Promise<T> {
  const freshMs = opts?.freshMs ?? DEFAULT_FRESH_MS;
  const staleMs = opts?.staleMs ?? DEFAULT_STALE_MS;
  const entry = entries.get(key) as CacheEntry<T> | undefined;
  const now = Date.now();

  if (entry) {
    if (entry.freshUntil > now) return entry.value;
    if (entry.staleUntil > now) {
      revalidateInBackground(key, fetcher, freshMs, staleMs);
      return entry.value;
    }
    entries.delete(key);
  }

  return fetchShared(key, fetcher, freshMs, staleMs);
}

/** Drops cached entries (and any in-flight writes) whose key starts with `prefix`. */
export function invalidateClientCache(prefix?: string): void {
  if (prefix === undefined) {
    entries.clear();
    inFlight.clear();
    return;
  }
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
  for (const key of [...inFlight.keys()]) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
}

/** Returns the cached value for `key` (fresh or stale) without triggering a fetch. */
export function peekClientCache<T>(key: string): T | undefined {
  const entry = entries.get(key) as CacheEntry<T> | undefined;
  if (!entry) return undefined;
  if (entry.staleUntil <= Date.now()) {
    entries.delete(key);
    return undefined;
  }
  return entry.value;
}

/** Subscribes to background revalidation results for `key`. Returns an unsubscribe fn. */
export function subscribeClientCache(key: string, listener: CacheListener): () => void {
  let keyListeners = listeners.get(key);
  if (!keyListeners) {
    keyListeners = new Set<CacheListener>();
    listeners.set(key, keyListeners);
  }
  keyListeners.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}
