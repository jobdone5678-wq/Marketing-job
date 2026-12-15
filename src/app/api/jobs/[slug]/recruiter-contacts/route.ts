import { protectedRoute } from '@/lib/http/protected-route';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';
import { discoverRecruiterContacts } from '@/lib/cover-letters/contact-discovery';
import { DiscoverRecruiterContactsRequestSchema } from '@/lib/cover-letters/types';

export const runtime = 'nodejs';
export const maxDuration = 15;

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  return protectedRoute(request, async (profile) => {
    const { slug } = await context.params;
    if (!slug || !slug.trim()) {
      return Response.json({ error: 'Job identifier is required.' }, { status: 400 });
    }

    const rate = await checkRateLimitDistributed(`recruiter-contacts:${profile.id}`, {
      windowMs: 60_000,
      max: 60,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many contact lookup requests. Please wait a moment and try again.' },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) },
        },
      );
    }

    const rawText = await request.text();
    let parsedJson: unknown = {};
    if (rawText.trim()) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return Response.json({ error: 'Invalid JSON request body.' }, { status: 400 });
      }
    }

    const body = DiscoverRecruiterContactsRequestSchema.parse(parsedJson);

    return await discoverRecruiterContacts(
      profile.id,
      decodeURIComponent(slug.trim()),
      body,
    );
  });
}
