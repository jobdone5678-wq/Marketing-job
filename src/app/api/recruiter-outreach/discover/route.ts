import { protectedRoute } from '@/lib/http/protected-route';
import { searchNextkinhrJobs } from '@/lib/jobs/nextkinhr-api';
import { resolveOutreachAccessContext } from '@/lib/recruiter-outreach/access-policy';
import {
  discoverContactsDirect,
  drainPendingDiscoveryForWorkspace,
  registerJobsForDiscovery,
  requeueDiscoveryJobs,
} from '@/lib/recruiter-outreach/queue-service';
import { OutreachDirectDiscoverSchema } from '@/lib/recruiter-outreach/validation';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const rate = await checkRateLimitDistributed(`outreach-discover:${profile.id}`, {
      windowMs: 60_000,
      max: 15,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many contact lookup requests. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = OutreachDirectDiscoverSchema.parse(await request.json());
    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });

    if (body.mode === 'company') {
      const { job, result } = await discoverContactsDirect(profile.id, {
        companyName: body.companyName,
        companyDomain: body.companyDomain,
        targetRole: body.targetRole,
        accessContext: access,
      });

      return {
        ok: result.status !== 'failed',
        mode: 'company' as const,
        jobSlug: job.jobSlug,
        status: result.status,
        contactsSaved: result.contactsSaved,
        contactsCount: result.contacts.length,
        usedProspeo: result.usedProspeo,
        errorMessage: result.errorMessage,
        contacts: result.contacts,
      };
    }

    const params = new URLSearchParams();
    if (body.query?.trim()) {
      params.set('q', body.query.trim());
    }

    const feed = await searchNextkinhrJobs(params, body.limit, 0);
    const items = feed?.items ?? [];

    const reg =
      items.length > 0
        ? await registerJobsForDiscovery(
            profile.id,
            items.map((item) => ({
              public_slug: item.public_slug,
              external_id: item.external_id ?? null,
              title: item.title,
              company: item.company ?? null,
              company_slug: item.company_slug ?? null,
              location: item.location ?? null,
              url: item.url ?? null,
              apply_url: item.apply_url ?? null,
              source_url: item.source_url ?? null,
              description: item.description ?? null,
              category: item.enrichment?.category ?? null,
            })),
            { maxJobsPerBatch: body.limit },
          )
        : { registered: 0, enqueued: 0, skipped: 0, jobIds: [] };

    const requeued = await requeueDiscoveryJobs(profile.id, {
      includeFailed: true,
      includeQuotaExhausted: true,
    });

    const processed = await drainPendingDiscoveryForWorkspace(
      profile.id,
      Math.max(body.limit, 5),
      { accessContext: access },
    );

    return {
      ok: true,
      mode: 'current_jobs' as const,
      fetched: items.length,
      registered: reg.registered,
      requeued: requeued.requeued,
      processed,
    };
  });
}
