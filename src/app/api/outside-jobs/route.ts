import { protectedRoute } from '@/lib/http/protected-route';
import {
  encodeOutsideJobsCursor,
  listOutsideJobsFeed,
  parseOutsideJobsCursor,
} from '@/lib/db/list-queries';
import { applicationUrlKey } from '@/lib/jobs/application-state';
import { CaptureError } from '@/lib/db/admin';

export async function GET(request: Request) {
  return protectedRoute(request, async (profile) => {
    const { searchParams } = new URL(request.url);
    const rawSearch = searchParams.get('q')?.trim() || '';
    const safeSearch = rawSearch.replace(/[%_,()'"\\:]/g, ' ').trim();
    const cursor = parseOutsideJobsCursor(searchParams.get('cursor'));
    const rawLimit = searchParams.get('limit');
    let limit: number | undefined;
    if (rawLimit !== null) {
      const parsedLimit = Number(rawLimit);
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
        throw new CaptureError('Invalid limit.');
      }
      limit = parsedLimit;
    }

    const { items, hasMore } = await listOutsideJobsFeed(profile, {
      search: safeSearch,
      cursor,
      limit,
    });
    const postings = new Map<string, any>();
    for (const job of items) {
      const key = applicationUrlKey(job.job_url) || job.id;
      const previous = postings.get(key);
      if (!previous || (job.status === 'Applied' && previous.status !== 'Applied')) {
        postings.set(key, job);
      }
    }
    const last = items[items.length - 1];
    return {
      success: true,
      outsideJobs: [...postings.values()],
      nextCursor:
        hasMore && last
          ? encodeOutsideJobsCursor({
              createdAt: String(last.created_at),
              id: String(last.id),
            })
          : null,
    };
  });
}
