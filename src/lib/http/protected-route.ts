import 'server-only';
import { withDatabaseTiming, databaseTiming } from '@/lib/db/timing';
import { runWithCacheStats, cacheStats } from '@/lib/db/cache-stats';
import { applyServerTiming } from '@/lib/http/server-timing';
import { requireProfile } from '@/lib/auth/require-profile';
import { requireSameOrigin, errorResponse } from '@/lib/db/admin';
import type { UserProfile } from '@/types/database';
import { ZodError } from 'zod';
export async function protectedRoute(
  request: Request,
  work: (profile: UserProfile) => Promise<unknown>
) {
  return withDatabaseTiming(() =>
    runWithCacheStats(async () => {
      const started = performance.now();
      let authenticated = started;
      const timed = (response: Response) => {
        const db = databaseTiming();
        return applyServerTiming(response, started, authenticated, db, cacheStats());
      };
      try {
        if (!['GET', 'HEAD'].includes(request.method)) requireSameOrigin(request);
        const profile = await requireProfile();
        authenticated = performance.now();
        const result = await work(profile);
        return timed(result instanceof Response ? result : Response.json(result));
      } catch (error) {
        if (authenticated === started) authenticated = performance.now();
        if (error instanceof ZodError || error instanceof SyntaxError)
          return timed(
            Response.json(
              { error: 'Invalid request. Check required fields and try again.' },
              { status: 400 }
            )
          );
        return timed(errorResponse(error));
      }
    })
  );
}
