'use client';

import {
  Briefcase,
  Clock,
  FileText,
  MailCheck,
  MessageSquareReply,
  Users,
} from 'lucide-react';
import type { OutreachSummaryStats } from '@/lib/recruiter-outreach/types';

export function OutreachStats({ stats }: { stats: OutreachSummaryStats }) {
  const cards = [
    {
      label: 'Total Relevant Jobs',
      value: stats.totalRelevantJobs,
      icon: Briefcase,
      accent: 'text-foreground bg-muted/60',
    },
    {
      label: 'Contacts Available',
      value: stats.contactsAvailable,
      icon: Users,
      accent: 'text-emerald-600 bg-emerald-500/10 dark:text-emerald-400',
    },
    {
      label: 'Discovery Pending',
      value: stats.discoveryPending,
      icon: Clock,
      accent: 'text-blue-600 bg-blue-500/10 dark:text-blue-400',
    },
    {
      label: 'Drafts Ready',
      value: stats.draftsReady,
      icon: FileText,
      accent: 'text-indigo-600 bg-indigo-500/10 dark:text-indigo-400',
    },
    {
      label: 'Emails Sent',
      value: stats.emailsSent,
      icon: MailCheck,
      accent: 'text-primary bg-primary/10',
    },
    {
      label: 'Replies Received',
      value: stats.repliesReceived,
      icon: MessageSquareReply,
      accent: 'text-emerald-700 bg-emerald-500/15 dark:text-emerald-300',
    },
  ];

  return (
    <section aria-label="Recruiter outreach summary" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <div
            key={card.label}
            className="border-border/70 bg-card flex flex-col justify-between gap-2 rounded-[14px] border p-4 shadow-2xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground text-[12px] font-medium leading-tight">
                {card.label}
              </span>
              <span className={`flex size-7 shrink-0 items-center justify-center rounded-[8px] ${card.accent}`}>
                <Icon className="size-3.5 stroke-[1.75]" aria-hidden="true" />
              </span>
            </div>
            <p className="figure text-foreground text-[22px] font-semibold tracking-tight">
              {card.value}
            </p>
          </div>
        );
      })}
    </section>
  );
}
