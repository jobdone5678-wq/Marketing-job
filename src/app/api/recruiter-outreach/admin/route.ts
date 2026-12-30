import { protectedRoute } from '@/lib/http/protected-route';
import {
  OutreachAuthorizationError,
  resolveOutreachAccessContext,
} from '@/lib/recruiter-outreach/access-policy';
import { getProspeoAdminStatus } from '@/lib/recruiter-outreach/admin-service';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 20;

export async function GET(request: Request) {
  return protectedRoute(request, async (profile) => {
    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });
    try {
      return await getProspeoAdminStatus(access, { forceRefresh: false });
    } catch (error) {
      if (error instanceof OutreachAuthorizationError) {
        return Response.json(
          { error: error.message, code: error.code },
          { status: error.status },
        );
      }
      throw error;
    }
  });
}

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-admin-test:${profile.id}`, {
      windowMs: 60_000,
      max: 15,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many admin test connection requests.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });
    try {
      return await getProspeoAdminStatus(access, { forceRefresh: true });
    } catch (error) {
      if (error instanceof OutreachAuthorizationError) {
        return Response.json(
          { error: error.message, code: error.code },
          { status: error.status },
        );
      }
      throw error;
    }
  });
}
