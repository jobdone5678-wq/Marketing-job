import { protectedRoute } from '@/lib/http/protected-route';
import { checkRateLimit } from '@/lib/shared/rate-limit';
import { generateCoverLetter } from '@/lib/cover-letters/generator';
import {
  CoverLetterError,
  GenerateCoverLetterRequestSchema,
} from '@/lib/cover-letters/types';

export const runtime = 'nodejs';
export const maxDuration = 90;

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  return protectedRoute(request, async (profile) => {
    const { slug } = await context.params;
    if (!slug || !slug.trim()) {
      return Response.json({ error: 'Job identifier is required.' }, { status: 400 });
    }

    const rate = checkRateLimit(`cover-letter-gen:${profile.id}`, { windowMs: 60_000, max: 15 });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many generation requests. Please wait a moment and try again.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = GenerateCoverLetterRequestSchema.parse(await request.json());

    try {
      return await generateCoverLetter(profile.id, body, { signal: request.signal });
    } catch (error) {
      if (error instanceof CoverLetterError) {
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      throw error;
    }
  });
}
