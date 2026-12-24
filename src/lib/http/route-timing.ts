import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { withDatabaseTiming, databaseTiming } from '@/lib/db/timing';
import { runWithCacheStats, cacheStats } from '@/lib/db/cache-stats';
import { applyServerTiming } from '@/lib/http/server-timing';

// Set only after all imports above resolve. Custom VM test loaders cache a
// module's exports before executing its requires, so optional-require callers
// check this marker to reject a partially initialized module.
export const ROUTE_TIMING_READY = true;

const authMarks = new AsyncLocalStorage<() => void>();

/**
 * Mark authentication as finished from a helper called inside the route's
 * timing scope (e.g. extensionProfile). No-op outside withRouteTiming.
 */
export function markRouteAuth(): void {
  const markAuth = authMarks.getStore();
  if (markAuth) markAuth();
}

/**
 * Wrap a v1/extension route body with the same Server-Timing instrumentation
 * as protectedRoute(): database timing on the outside, cache stats inside, and
 * an auth marker the handler can call once authentication has completed.
 * Thrown errors propagate unchanged so callers keep their own error mapping.
 */
export async function withRouteTiming(
  work: (markAuth: () => void) => Promise<Response>
): Promise<Response> {
  return withDatabaseTiming(() =>
    runWithCacheStats(async () => {
      const startedAt = performance.now();
      let authenticatedAt = startedAt;
      let authMarked = false;
      const markAuth = () => {
        if (authMarked) return;
        authMarked = true;
        authenticatedAt = performance.now();
      };

      const response = await authMarks.run(markAuth, () => work(markAuth));
      return applyServerTiming(
        response,
        startedAt,
        authenticatedAt,
        databaseTiming(),
        cacheStats()
      );
    })
  );
}
