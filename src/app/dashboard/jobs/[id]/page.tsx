import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { after } from 'next/server';
import { sanitizeJobHtml } from '@/lib/shared/html-sanitizer';
import {
  getNextkinhrJob,
  getSimilarNextkinhrJobs,
  getNextkinhrJobCopies,
} from '@/lib/jobs/nextkinhr-api';
import { JobDetailClient } from '@/app/jobs/[id]/JobDetailClient';
import { requireProfile } from '@/lib/auth/require-profile';
import { database } from '@/lib/db/admin';
import { getJobDiscoveryStatusMap } from '@/lib/recruiter-outreach/contact-repository';
import {
  drainPendingDiscoveryForWorkspace,
  registerJobsForDiscovery,
} from '@/lib/recruiter-outreach/queue-service';
import type { JobDiscoveryStatus } from '@/lib/recruiter-outreach/types';

interface DashboardJobDetailPageProps {
  params: Promise<{ id: string }>;
}

const loadJob = cache(async (id: string) => {
  try {
    return { job: await getNextkinhrJob(id) };
  } catch (error) {
    console.error('Unable to load FreeHire job details in dashboard:', error);
    return { unavailable: true };
  }
});

export async function generateMetadata({ params }: DashboardJobDetailPageProps): Promise<Metadata> {
  const { id } = await params;
  const { job } = await loadJob(id);
  return {
    title: job
      ? `${job.title}${job.company ? ` at ${job.company}` : ''} · nextkinhr`
      : 'Job Details · nextkinhr',
    description: job?.enrichment?.summary || job?.title,
  };
}

export default async function DashboardJobDetailPage({ params }: DashboardJobDetailPageProps) {
  const { id } = await params;
  const result = await loadJob(id);

  if (result.unavailable) {
    return (
      <div className="p-8 text-center">
        <p className="text-muted-foreground text-sm">
          This job opening could not be loaded from FreeHire. Try refreshing the page.
        </p>
      </div>
    );
  }

  if (!result.job) notFound();
  const job = { ...result.job, description: sanitizeJobHtml(result.job.description) };

  let candidateResume: { text: string; skills: string[] } | null = null;
  let canDraftCoverLetter = false;
  let activeProfileId: string | null = null;
  try {
    const profile = await requireProfile();
    if (profile) {
      activeProfileId = profile.id;
      canDraftCoverLetter =
        profile.role === 'candidate' && profile.status === 'active';
      const db = database();
      const { data: candidate } = await db
        .from('candidates')
        .select('id, primary_skills, secondary_skills, confirmed_facts')
        .eq('user_id', profile.id)
        .maybeSingle();

      if (candidate) {
        const facts = (candidate.confirmed_facts || {}) as Record<string, any>;
        const text = String(facts.raw_text || facts.resume_text || '');
        const skillsList: string[] = Array.isArray(facts.skills)
          ? facts.skills
          : [
              ...(candidate.primary_skills ? candidate.primary_skills.split(/,\s*/) : []),
              ...(candidate.secondary_skills ? candidate.secondary_skills.split(/,\s*/) : []),
            ].filter(Boolean);
        candidateResume = { text, skills: skillsList };
      }
    }
  } catch {
    // Unauthenticated or guest view fallback
  }

  const [similarJobs, copies] = await Promise.all([
    getSimilarNextkinhrJobs(id),
    getNextkinhrJobCopies(id),
  ]);

  let discoveryStatus: { status: JobDiscoveryStatus; contactCount: number } | null = null;
  if (activeProfileId) {
    try {
      const map = await getJobDiscoveryStatusMap(activeProfileId, [job.public_slug]);
      discoveryStatus = map[job.public_slug] ?? null;
    } catch {
      // Non-blocking fallback
    }

    const ownerId = activeProfileId;
    const jobInput = {
      public_slug: job.public_slug,
      external_id: job.external_id ?? null,
      title: job.title,
      company: job.company ?? null,
      company_slug: job.company_slug ?? null,
      location: job.location ?? null,
      url: job.url ?? null,
      apply_url: job.apply_url ?? null,
      source_url: job.source_url ?? null,
      description: result.job.description ?? null,
      category: job.enrichment?.category ?? null,
    };

    after(async () => {
      try {
        const reg = await registerJobsForDiscovery(ownerId, [jobInput], { maxJobsPerBatch: 1 });
        if (reg.enqueued > 0) {
          await drainPendingDiscoveryForWorkspace(ownerId, 1);
        }
      } catch {
        // Non-blocking
      }
    });
  }

  return (
    <JobDetailClient
      job={job}
      similarJobs={similarJobs}
      copies={copies}
      candidateResume={candidateResume}
      canDraftCoverLetter={canDraftCoverLetter}
      discoveryStatus={discoveryStatus}
    />
  );
}
