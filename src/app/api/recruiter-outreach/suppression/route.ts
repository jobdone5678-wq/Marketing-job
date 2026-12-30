import { protectedRoute } from '@/lib/http/protected-route';
import { addToSuppressionList } from '@/lib/recruiter-outreach/outreach-service';
import { OutreachSuppressionSchema } from '@/lib/recruiter-outreach/validation';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-suppress:${profile.id}`, {
      windowMs: 60_000,
      max: 30,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many suppression requests.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = OutreachSuppressionSchema.parse(await request.json());
    await addToSuppressionList(profile.id, body);
    return { ok: true };
  });
}
