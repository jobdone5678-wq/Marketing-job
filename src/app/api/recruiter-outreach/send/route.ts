import { CoverLetterError } from '@/lib/cover-letters/types';
import { protectedRoute } from '@/lib/http/protected-route';
import {
  OutreachAuthorizationError,
  resolveOutreachAccessContext,
} from '@/lib/recruiter-outreach/access-policy';
import {
  OutreachServiceError,
  sendOutreachEmail,
} from '@/lib/recruiter-outreach/outreach-service';
import { OutreachSendEmailSchema } from '@/lib/recruiter-outreach/validation';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-send:${profile.id}`, {
      windowMs: 60_000,
      max: 20,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many send requests. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = OutreachSendEmailSchema.parse(await request.json());
    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });

    try {
      return await sendOutreachEmail(access, body);
    } catch (error) {
      if (
        error instanceof OutreachAuthorizationError ||
        error instanceof OutreachServiceError ||
        error instanceof CoverLetterError
      ) {
        return Response.json(
          { error: error.message, code: error.code },
          { status: error.status },
        );
      }
      throw error;
    }
  });
}
