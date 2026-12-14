import { protectedRoute } from '@/lib/http/protected-route';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';
import {
  getCoverLetterDraftReadiness,
  saveCoverLetterDraft,
} from '@/lib/cover-letters/draft-service';
import {
  CoverLetterError,
  SaveCoverLetterDraftRequestSchema,
} from '@/lib/cover-letters/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  return protectedRoute(request, async (profile) => {
    const { slug } = await context.params;
    if (!slug || !slug.trim()) {
      return Response.json({ error: 'Job identifier is required.' }, { status: 400 });
    }

    try {
      return await getCoverLetterDraftReadiness(profile.id, decodeURIComponent(slug.trim()));
    } catch (error) {
      if (error instanceof CoverLetterError) {
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      throw error;
    }
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  return protectedRoute(request, async (profile) => {
    const { slug } = await context.params;
    if (!slug || !slug.trim()) {
      return Response.json({ error: 'Job identifier is required.' }, { status: 400 });
    }

    const rate = await checkRateLimitDistributed(`cover-letter-save:${profile.id}`, {
      windowMs: 60_000,
      max: 30,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many draft save requests. Please wait a moment and try again.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = SaveCoverLetterDraftRequestSchema.parse(await request.json());

    try {
      return await saveCoverLetterDraft(
        profile.id,
        decodeURIComponent(slug.trim()),
        body,
      );
    } catch (error) {
      if (error instanceof CoverLetterError) {
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      throw error;
    }
  });
}
