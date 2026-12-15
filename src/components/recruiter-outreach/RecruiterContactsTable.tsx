'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  BanIcon,
  ExternalLinkIcon,
  FileEditIcon,
  MailIcon,
  SendIcon,
  SparklesIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { OutreachDashboardContactItem } from '@/lib/recruiter-outreach/types';
import {
  OutreachStatusBadge,
  RelevanceBadge,
  VerificationBadge,
} from './OutreachStatusBadge';

const SOURCE_DISPLAY: Record<string, string> = {
  prospeo: 'Prospeo',
  freehire: 'FreeHire',
  job_record: 'Job Record',
  job_description: 'Job Description',
  company_website: 'Company Website',
  manual: 'Manual',
};

interface RecruiterContactsTableProps {
  contacts: OutreachDashboardContactItem[];
  pageSize?: number;
  onCompose: (contact: OutreachDashboardContactItem, mode: 'compose' | 'generate' | 'draft' | 'send') => void;
  onSuppress: (contact: OutreachDashboardContactItem) => void;
}

export function RecruiterContactsTable({
  contacts,
  pageSize = 15,
  onCompose,
  onSuppress,
}: RecruiterContactsTableProps) {
  const [page, setPage] = React.useState(1);

  const totalPages = Math.max(1, Math.ceil(contacts.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const slice = contacts.slice((safePage - 1) * pageSize, safePage * pageSize);

  if (contacts.length === 0) {
    return (
      <div className="border-border/80 bg-muted/10 rounded-[16px] border border-dashed p-10 text-center">
        <p className="text-foreground text-[14px] font-medium">No matching recruiter contacts</p>
        <p className="text-muted-foreground mx-auto mt-1 max-w-md text-[13px]">
          Adjust your filters or browse Current Jobs so automated discovery can find verified hiring contacts.
        </p>
      </div>
    );
  }

  return (
    <div className="border-border/70 bg-card overflow-hidden rounded-[16px] border shadow-2xs">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-border/70 bg-muted/30 text-muted-foreground border-b text-[11px] font-medium uppercase tracking-wide">
              <th className="px-4 py-3">Recruiter</th>
              <th className="px-4 py-3">Designation</th>
              <th className="px-4 py-3">Company</th>
              <th className="px-4 py-3">Related Job</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Verification</th>
              <th className="px-4 py-3">Source</th>
              <th className="px-4 py-3">Relevance</th>
              <th className="px-4 py-3">Discovered</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-border/60 divide-y">
            {slice.map((item) => {
              const sentUrl = item.gmailMessageId
                ? `https://mail.google.com/mail/u/0/#sent/${encodeURIComponent(item.gmailMessageId)}`
                : null;
              const isSentOrReplied =
                item.outreachStatus === 'SENT' || item.outreachStatus === 'REPLIED';

              return (
                <tr
                  key={item.associationId}
                  className="hover:bg-muted/20 transition-colors"
                >
                  <td className="px-4 py-3 font-medium text-foreground">
                    {item.recruiterName || 'Hiring Contact'}
                  </td>
                  <td className="text-muted-foreground max-w-[180px] truncate px-4 py-3">
                    {item.designation || 'Recruiting'}
                  </td>
                  <td className="px-4 py-3 text-foreground">
                    <div className="font-medium">{item.companyName || '—'}</div>
                    {item.companyDomain && (
                      <div className="text-muted-foreground text-[11px]">{item.companyDomain}</div>
                    )}
                  </td>
                  <td className="max-w-[200px] px-4 py-3">
                    <Link
                      href={`/dashboard/jobs/${encodeURIComponent(item.jobSlug)}`}
                      className="text-foreground hover:text-primary inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
                    >
                      <span className="truncate">{item.jobTitle}</span>
                    </Link>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px]">
                    {item.emailRedacted ? (
                      <span className="text-muted-foreground italic">Restricted</span>
                    ) : (
                      item.email || '—'
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <VerificationBadge status={item.verificationStatus} />
                  </td>
                  <td className="text-muted-foreground px-4 py-3 text-[12px]">
                    {SOURCE_DISPLAY[item.discoverySource] ?? item.discoverySource}
                  </td>
                  <td className="px-4 py-3">
                    <RelevanceBadge classification={item.relevanceClassification} />
                  </td>
                  <td className="text-muted-foreground px-4 py-3 text-[12px] whitespace-nowrap">
                    {new Date(item.discoveredAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3">
                    <div className="space-y-1">
                      <OutreachStatusBadge status={item.outreachStatus} />
                      {item.replySnippet && (
                        <p className="text-muted-foreground max-w-[160px] truncate text-[11px]">
                          {item.replySnippet}
                        </p>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <Link
                        href={`/dashboard/jobs/${encodeURIComponent(item.jobSlug)}`}
                        className="border-border hover:bg-accent inline-flex h-7 items-center gap-1 rounded-[8px] border px-2 text-[11px] font-medium"
                        title="View Related Job"
                      >
                        <ExternalLinkIcon className="size-3" />
                        <span>Job</span>
                      </Link>

                      {!isSentOrReplied && !item.suppressed && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onCompose(item, 'compose')}
                            className="h-7 rounded-[8px] px-2 text-[11px]"
                            title="Compose Email"
                          >
                            <MailIcon className="mr-1 size-3" />
                            Compose
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onCompose(item, 'generate')}
                            className="h-7 rounded-[8px] px-2 text-[11px]"
                            title="Generate Cover Letter"
                          >
                            <SparklesIcon className="mr-1 size-3" />
                            AI Letter
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onCompose(item, 'draft')}
                            className="h-7 rounded-[8px] px-2 text-[11px]"
                            title="Save Gmail Draft"
                          >
                            <FileEditIcon className="mr-1 size-3" />
                            Draft
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => onCompose(item, 'send')}
                            className="h-7 rounded-[8px] px-2 text-[11px]"
                            title="Review & Send"
                          >
                            <SendIcon className="mr-1 size-3" />
                            Review &amp; Send
                          </Button>
                        </>
                      )}

                      {sentUrl && (
                        <a
                          href={sentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 inline-flex h-7 items-center gap-1 rounded-[8px] border px-2 text-[11px] font-medium hover:underline"
                        >
                          <ExternalLinkIcon className="size-3" />
                          <span>View Sent Email</span>
                        </a>
                      )}

                      {item.email && !item.suppressed && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => onSuppress(item)}
                          className="text-muted-foreground hover:text-destructive h-7 rounded-[8px] px-1.5 text-[11px]"
                          title="Add to suppression list (opt-out)"
                          aria-label={`Suppress ${item.email}`}
                        >
                          <BanIcon className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="border-border/60 flex items-center justify-between border-t px-4 py-3 text-[12px]">
          <span className="text-muted-foreground">
            Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, contacts.length)} of{' '}
            {contacts.length} contacts
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 rounded-[8px] px-3 text-[12px]"
            >
              Previous
            </Button>
            <span className="text-muted-foreground">
              Page {safePage} / {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-8 rounded-[8px] px-3 text-[12px]"
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
