import type { Metadata } from 'next';
import { Suspense } from 'react';
import { requireProfile } from '@/lib/auth/require-profile';
import { resolveOutreachAccessContext } from '@/lib/recruiter-outreach/access-policy';
import { getOutreachDashboardData } from '@/lib/recruiter-outreach/contact-repository';
import { OutreachDashboard } from '@/components/recruiter-outreach/OutreachDashboard';
import { WorkspaceSkeleton } from '@/components/layout/workspace-ui';

export const metadata: Metadata = {
  title: 'Recruiter Outreach · Dashboard',
  description: 'Review discovered recruiter contacts and send personalized job applications via Gmail.',
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function RecruiterOutreachPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const jobSlug = typeof params.job === 'string' && params.job.trim() ? params.job.trim() : undefined;

  let initialData = null;
  try {
    const profile = await requireProfile();
    const access = await resolveOutreachAccessContext({ id: profile.id, email: profile.email });
    const data = await getOutreachDashboardData(access, { jobSlug });
    initialData = {
      access: {
        tier: access.tier,
        isAdmin: access.isAdmin,
        canAccessProspeo: access.canAccessProspeo,
      },
      ...data,
    };
  } catch {
    initialData = null;
  }

  return (
    <Suspense fallback={<WorkspaceSkeleton rows={6} />}>
      <OutreachDashboard initialData={initialData} />
    </Suspense>
  );
}
