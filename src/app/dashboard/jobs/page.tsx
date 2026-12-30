import type { Metadata } from 'next';
import { Suspense } from 'react';
import { after } from 'next/server';
import { redirect } from 'next/navigation';
import { searchNextkinhrJobs, getNextkinhrFacets } from '@/lib/jobs/nextkinhr-api';
import { JobsFeedClient } from '@/app/jobs/JobsFeedClient';
import { JobsFeedSkeleton } from '@/components/jobs/feed/JobsFeedSkeleton';
import { requireProfile } from '@/lib/auth/require-profile';
import { database } from '@/lib/db/admin';
import { candidateJobApplications } from '@/lib/jobs/applications';
import { ALL_ROLES } from '@/lib/profile/roles-data';
import { getJobDiscoveryStatusMap } from '@/lib/recruiter-outreach/contact-repository';
import {
  drainPendingDiscoveryForWorkspace,
  registerJobsForDiscovery,
} from '@/lib/recruiter-outreach/queue-service';
import type { JobDiscoveryStatus } from '@/lib/recruiter-outreach/types';

export const metadata: Metadata = {
  title: 'Jobs · Dashboard',
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function DashboardJobsPage({ searchParams }: PageProps) {
  const params = await searchParams;

  // Detect a completely bare URL (no query params at all). When the candidate
  // has a country or role on file, redirect once so the feed starts with
  // personalised defaults the user can then change or clear.
  const hasAnyParam = Object.keys(params).length > 0;

  const page = Math.max(1, parseInt(typeof params.page === 'string' ? params.page : '1', 10) || 1);
  const pageSize = 20;
  const offset = (page - 1) * pageSize;

  const urlParams = new URLSearchParams();
  if (typeof params.q === 'string' && params.q) urlParams.set('q', params.q);
  if (typeof params.category === 'string' && params.category) urlParams.set('category', params.category);
  if (typeof params.work_mode === 'string' && params.work_mode) urlParams.set('work_mode', params.work_mode);
  if (typeof params.countries === 'string' && params.countries) urlParams.set('countries', params.countries);
  if (typeof params.skills === 'string' && params.skills) urlParams.set('skills', params.skills);
  if (typeof params.seniority === 'string' && params.seniority) urlParams.set('seniority', params.seniority);
  if (typeof params.reality === 'string' && params.reality) urlParams.set('reality', params.reality);
  if (typeof params.sort === 'string' && params.sort) urlParams.set('sort', params.sort);

  let candidateResume: { text: string; skills: string[] } | null = null;
  let candidateId: string | null = null;
  let activeProfileId: string | null = null;

  try {
    const profile = await requireProfile();
    if (profile) {
      activeProfileId = profile.id;
      const db = database();
      const { data: candidate } = await db
        .from('candidates')
        .select('id, primary_skills, secondary_skills, confirmed_facts')
        .eq('user_id', profile.id)
        .maybeSingle();

      if (candidate) {
        candidateId = candidate.id;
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

      // Apply personalised defaults on a bare URL visit
      if (!hasAnyParam && profile) {
        const defaults = new URLSearchParams();

        // Country defaults: use the candidate's explicit preferred countries first
        // (the "Specific countries" they picked in their profile), then fall back to
        // résumé-derived countries, then a single country resolved from contact text
        // (e.g. "India" → "in"). The feed accepts a comma-separated union, so every
        // preferred country is applied — not just the first.
        const defaultCountries: string[] = [];

        if (candidate) {
          const facts = (candidate.confirmed_facts || {}) as Record<string, any>;
          const locCountries: string[] = Array.isArray(facts.location?.countries)
            ? facts.location.countries
            : [];
          for (const code of locCountries) {
            const lc = String(code || '').toLowerCase();
            if (lc) defaultCountries.push(lc);
          }
        }

        if (defaultCountries.length === 0) {
          const resumeCountries: string[] = Array.isArray(profile.resume_countries)
            ? profile.resume_countries
            : [];
          for (const code of resumeCountries) {
            const lc = String(code || '').toLowerCase();
            if (lc) defaultCountries.push(lc);
          }
        }

        if (defaultCountries.length === 0 && candidate) {
          const facts = (candidate.confirmed_facts || {}) as Record<string, any>;
          const contactLocation = String(facts.full_address || facts.contacts?.location || facts.location?.whereBased || '').trim();
          const explicitCountry = typeof facts.country === 'string' ? facts.country : undefined;
          if (contactLocation || explicitCountry) {
            const { baseCountry } = await import('@/lib/profile/base-country');
            const { COUNTRIES: countryList } = await import('@/lib/profile/countries');
            const resolved = baseCountry(explicitCountry, contactLocation);
            let profileCountry: string | undefined;
            if (resolved) {
              const match = countryList.find(
                (c) => c.name.toLowerCase() === resolved.toLowerCase() ||
                       c.code.toLowerCase() === resolved.toLowerCase()
              );
              if (match) profileCountry = match.code.toLowerCase();
            }
            if (!profileCountry && contactLocation) {
              const direct = countryList.find(
                (c) => c.name.toLowerCase() === contactLocation.toLowerCase()
              );
              if (direct) profileCountry = direct.code.toLowerCase();
            }
            if (profileCountry) defaultCountries.push(profileCountry);
          }
        }

        if (defaultCountries.length > 0) {
          defaults.set('countries', Array.from(new Set(defaultCountries)).join(','));
        }

        // Role default: confirmed_facts.roles stores labels ("Full-Stack"),
        // but the category filter needs ids ("fullstack")
        if (candidate) {
          const facts = (candidate.confirmed_facts || {}) as Record<string, any>;
          const roles: string[] = Array.isArray(facts.roles) ? facts.roles : [];
          const firstRole = roles[0];
          if (firstRole) {
            const match = ALL_ROLES.find(
              (r) => r.id === firstRole || r.label === firstRole
            );
            if (match) defaults.set('category', match.id);
          }
        }

        if (defaults.size > 0) {
          redirect(`/dashboard/jobs?${defaults.toString()}`);
        }
      }
    }
  } catch (err) {
    // Allow redirect to propagate (Next.js throws NEXT_REDIRECT)
    if (err && typeof err === 'object' && 'digest' in err) throw err;
    // Unauthenticated or guest view fallback
  }

  const [initial, facets, applications] = await Promise.all([
    searchNextkinhrJobs(urlParams, pageSize, offset),
    getNextkinhrFacets(),
    candidateId ? candidateJobApplications(candidateId).catch(() => null) : null,
  ]);
  const appliedKeys = applications ? Array.from(applications.appliedKeys.urls) : [];

  let discoveryStatuses: Record<string, { status: JobDiscoveryStatus; contactCount: number }> = {};
  if (activeProfileId && initial?.items?.length) {
    try {
      discoveryStatuses = await getJobDiscoveryStatusMap(
        activeProfileId,
        initial.items.map((item) => item.public_slug),
      );
    } catch {
      // Non-blocking when outreach tables are not yet migrated
    }

    const ownerId = activeProfileId;
    const jobsBatch = initial.items.map((item) => ({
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
    }));

    after(async () => {
      try {
        const res = await registerJobsForDiscovery(ownerId, jobsBatch, { maxJobsPerBatch: 5 });
        if (res.enqueued > 0) {
          await drainPendingDiscoveryForWorkspace(ownerId, 2);
        }
      } catch {
        // Never break jobs feed on background discovery failure
      }
    });
  }

  return (
    <Suspense fallback={<JobsFeedSkeleton />}>
      <JobsFeedClient
        initial={initial}
        currentPage={page}
        pageSize={pageSize}
        facets={facets}
        appliedKeys={appliedKeys}
        candidateResume={candidateResume}
        discoveryStatuses={discoveryStatuses}
        error={initial?.error || null}
      />
    </Suspense>
  );
}
