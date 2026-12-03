'use client';

import * as React from 'react';
import { useParams, useRouter } from 'next/navigation';
import { CandidateForm } from '@/components/candidate/candidate-form';
import { AiProviderSettings } from '@/components/candidate/ai-provider-settings';
import { getCandidateById } from '@/lib/candidate/candidates';
import type { Candidate } from '@/types/database';
import { WorkspaceSkeleton } from '@/components/layout/workspace-ui';
import { toast } from 'sonner';

export default function EditCandidatePage() {
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;

  const [candidate, setCandidate] = React.useState<Candidate | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!id) return;
    getCandidateById(id)
      .then((data) => {
        if (data) {
          setCandidate(data);
        } else {
          toast.error('Candidate not found');
          router.push('/dashboard/candidates');
        }
      })
      .catch(() => {
        toast.error('Failed to load candidate');
        router.push('/dashboard/candidates');
      })
      .finally(() => {
        setLoading(false);
      });
  }, [id, router]);

  if (loading) {
    return (
      <div className="portal-page">
        <WorkspaceSkeleton />
      </div>
    );
  }

  if (!candidate) return null;

  return (
    <div className="space-y-8 pb-12">
      <CandidateForm initialCandidate={candidate} backUrl="/dashboard/candidates" />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <AiProviderSettings candidateId={candidate.id} />
      </div>
    </div>
  );
}
