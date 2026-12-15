import { GmailDraftApiError } from '@/lib/email-confirmations/gmail';
import { protectedRoute } from '@/lib/http/protected-route';
import { resolveOutreachAccessContext } from '@/lib/recruiter-outreach/access-policy';
import { syncOutreachReplies } from '@/lib/recruiter-outreach/outreach-service';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 45;

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-sync-replies:${profile.id}`, {
      windowMs: 60_000,
      max: 15,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many reply sync requests.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });
    try {
      const result = await syncOutreachReplies(access);
      return { ok: true, ...result };
    } catch (err) {
      if (err instanceof GmailDraftApiError && err.insufficientScope) {
        return Response.json(
          { error: err.message, code: 'GMAIL_RECONNECT_REQUIRED' },
          { status: 409 },
        );
      }
      throw err;
    }
  });
}
