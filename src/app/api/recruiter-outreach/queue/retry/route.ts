import { z } from 'zod';
import { protectedRoute } from '@/lib/http/protected-route';
import {
  drainPendingDiscoveryForWorkspace,
  requeueDiscoveryJobs,
} from '@/lib/recruiter-outreach/queue-service';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 45;

const RetryRequestSchema = z.object({
  jobSlug: z.string().trim().min(1).max(300).optional(),
  includeQuotaExhausted: z.boolean().optional().default(true),
  includeFailed: z.boolean().optional().default(true),
});

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-retry:${profile.id}`, {
      windowMs: 60_000,
      max: 15,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many queue retry requests.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const raw = await request.text();
    const parsed = RetryRequestSchema.parse(raw.trim() ? JSON.parse(raw) : {});

    const res = await requeueDiscoveryJobs(profile.id, {
      jobSlug: parsed.jobSlug,
      includeQuotaExhausted: parsed.includeQuotaExhausted,
      includeFailed: parsed.includeFailed,
    });

    const processed = await drainPendingDiscoveryForWorkspace(profile.id, 3);
    return { ok: true, requeued: res.requeued, processed };
  });
}
