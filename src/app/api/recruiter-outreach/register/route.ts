import { after } from 'next/server';
import { protectedRoute } from '@/lib/http/protected-route';
import {
  drainPendingDiscoveryForWorkspace,
  registerJobsForDiscovery,
} from '@/lib/recruiter-outreach/queue-service';
import { OutreachRegisterJobsSchema } from '@/lib/recruiter-outreach/validation';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-register:${profile.id}`, {
      windowMs: 60_000,
      max: 20,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many discovery registration requests.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = OutreachRegisterJobsSchema.parse(await request.json());
    const result = await registerJobsForDiscovery(profile.id, body.jobs);

    if (result.enqueued > 0) {
      after(async () => {
        try {
          await drainPendingDiscoveryForWorkspace(profile.id, 3);
        } catch {
          // Handled via durable queue retries
        }
      });
    }

    return { ok: true, ...result };
  });
}
