import { protectedRoute } from '@/lib/http/protected-route';
import { resolveOutreachAccessContext } from '@/lib/recruiter-outreach/access-policy';
import { getOutreachDashboardData } from '@/lib/recruiter-outreach/contact-repository';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-read:${profile.id}`, {
      windowMs: 60_000,
      max: 60,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many requests. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const url = new URL(request.url);
    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });

    const data = await getOutreachDashboardData(access, {
      jobSlug: url.searchParams.get('job') || undefined,
      company: url.searchParams.get('company') || undefined,
      source: url.searchParams.get('source') || undefined,
      verification: url.searchParams.get('verification') || undefined,
      relevance: url.searchParams.get('relevance') || undefined,
      status: url.searchParams.get('status') || undefined,
    });

    return {
      access: {
        tier: access.tier,
        isAdmin: access.isAdmin,
        canAccessProspeo: access.canAccessProspeo,
      },
      ...data,
    };
  });
}
