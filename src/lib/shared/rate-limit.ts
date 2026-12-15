export type RateLimitOptions = {
  windowMs: number;
  max: number;
};

const trackers = new Map<string, { count: number; resetAt: number }>();

// Periodic cleanup of expired entries
if (typeof setInterval !== 'undefined') {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, value] of trackers.entries()) {
      if (value.resetAt <= now) {
        trackers.delete(key);
      }
    }
  }, 60000);
  timer.unref?.();
}

export function checkRateLimit(
  identifier: string,
  options: RateLimitOptions = { windowMs: 60000, max: 30 }
): { allowed: boolean; remaining: number; resetInMs: number } {
  const now = Date.now();
  const entry = trackers.get(identifier);

  if (!entry || entry.resetAt <= now) {
    trackers.set(identifier, { count: 1, resetAt: now + options.windowMs });
    return { allowed: true, remaining: options.max - 1, resetInMs: options.windowMs };
  }

  if (entry.count >= options.max) {
    return { allowed: false, remaining: 0, resetInMs: Math.max(0, entry.resetAt - now) };
  }

  entry.count += 1;
  return {
    allowed: true,
    remaining: options.max - entry.count,
    resetInMs: Math.max(0, entry.resetAt - now),
  };
}

export type RateLimitResult = { allowed: boolean; remaining: number; resetInMs: number };

let distributedAvailable = true;
let distributedCheckedAt = 0;
const DISTRIBUTED_RETRY_MS = 30_000;

/**
 * Distributed fixed-window rate limit backed by Postgres (app_private.rate_limits).
 *
 * The in-memory `checkRateLimit` above is per-instance: on serverless the real
 * limit becomes `max x instances` and resets on every cold start. This variant
 * shares one counter across all instances.
 *
 * Cost control: the local counter is a free first gate. Postgres is only
 * consulted once a caller crosses `localShare` of its budget, so ordinary
 * traffic pays zero extra round-trips and only near-limit callers pay one.
 * Fails open to the local limiter if the migration is missing or the DB is down.
 */
export async function checkRateLimitDistributed(
  identifier: string,
  options: RateLimitOptions = { windowMs: 60000, max: 30 }
): Promise<RateLimitResult> {
  const local = checkRateLimit(identifier, options);
  if (!local.allowed) return local;

  // Below half the budget: trust the local gate, skip the network.
  const localShare = Math.max(1, Math.floor(options.max / 2));
  if (local.remaining > options.max - localShare) return local;

  if (!distributedAvailable && Date.now() - distributedCheckedAt < DISTRIBUTED_RETRY_MS) {
    return local;
  }
  try {
    const { database } = await import('../db/admin');
    const { data, error } = await database().rpc('rate_limit_hit', {
      p_bucket: identifier,
      p_max: options.max,
      p_window_seconds: Math.max(1, Math.round(options.windowMs / 1000)),
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== 'boolean') throw new Error('rate_limit_hit returned no row');
    distributedAvailable = true;
    distributedCheckedAt = Date.now();
    return {
      allowed: row.allowed,
      remaining: Number(row.remaining) || 0,
      resetInMs: Number(row.reset_in_ms) || 0,
    };
  } catch {
    distributedAvailable = false;
    distributedCheckedAt = Date.now();
    return checkRateLimit(identifier, options);
  }
}

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return request.headers.get('x-real-ip') || '127.0.0.1';
}
