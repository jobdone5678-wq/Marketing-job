'use client';

import { RotateCcw } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

export interface OutreachFilterValues {
  company: string;
  jobTitle: string;
  source: string;
  verification: string;
  relevance: string;
  status: string;
  dateRange: string;
}

interface OutreachFiltersProps {
  filters: OutreachFilterValues;
  onChange: (next: OutreachFilterValues) => void;
  onReset: () => void;
}

export function OutreachFilters({ filters, onChange, onReset }: OutreachFiltersProps) {
  const update = (key: keyof OutreachFilterValues, value: string) =>
    onChange({ ...filters, [key]: value });

  const hasFilters = Object.values(filters).some(Boolean);

  return (
    <div className="border-border/70 bg-card grid gap-2.5 rounded-[14px] border p-3.5 sm:grid-cols-2 lg:grid-cols-7">
      <Input
        aria-label="Filter by company"
        placeholder="Company..."
        value={filters.company}
        onChange={(e) => update('company', e.target.value)}
        className="h-9 rounded-[10px] text-[13px]"
      />
      <Input
        aria-label="Filter by job title"
        placeholder="Job title..."
        value={filters.jobTitle}
        onChange={(e) => update('jobTitle', e.target.value)}
        className="h-9 rounded-[10px] text-[13px]"
      />
      <select
        aria-label="Filter by contact source"
        value={filters.source}
        onChange={(e) => update('source', e.target.value)}
        className="border-input bg-background h-9 rounded-[10px] border px-2.5 text-[13px]"
      >
        <option value="">All sources</option>
        <option value="prospeo">Prospeo</option>
        <option value="job_description">Job Description</option>
        <option value="company_website">Company Website</option>
        <option value="freehire">FreeHire</option>
        <option value="job_record">Job Record</option>
        <option value="manual">Manual</option>
      </select>
      <select
        aria-label="Filter by verification status"
        value={filters.verification}
        onChange={(e) => update('verification', e.target.value)}
        className="border-input bg-background h-9 rounded-[10px] border px-2.5 text-[13px]"
      >
        <option value="">All verification</option>
        <option value="verified">Verified</option>
        <option value="catch_all">Catch-all</option>
        <option value="unverified">Unverified</option>
        <option value="unknown">Public / Unchecked</option>
      </select>
      <select
        aria-label="Filter by job relevance"
        value={filters.relevance}
        onChange={(e) => update('relevance', e.target.value)}
        className="border-input bg-background h-9 rounded-[10px] border px-2.5 text-[13px]"
      >
        <option value="">All relevance</option>
        <option value="JOB_SPECIFIC">Job Specific</option>
        <option value="DEPARTMENT_RECRUITER">Department Recruiter</option>
        <option value="COMPANY_RECRUITER">Company Recruiter</option>
        <option value="GENERAL_RECRUITMENT">General Recruiting</option>
        <option value="UNVERIFIED">Unverified</option>
      </select>
      <select
        aria-label="Filter by outreach status"
        value={filters.status}
        onChange={(e) => update('status', e.target.value)}
        className="border-input bg-background h-9 rounded-[10px] border px-2.5 text-[13px]"
      >
        <option value="">All statuses</option>
        <option value="NOT_CONTACTED">Not Contacted</option>
        <option value="DRAFT">Draft</option>
        <option value="READY_TO_SEND">Ready to Send</option>
        <option value="SENT">Sent</option>
        <option value="REPLIED">Replied</option>
        <option value="FAILED">Failed</option>
        <option value="SUPPRESSED">Suppressed</option>
      </select>
      <div className="flex items-center gap-2">
        <select
          aria-label="Filter by discovery date"
          value={filters.dateRange}
          onChange={(e) => update('dateRange', e.target.value)}
          className="border-input bg-background h-9 min-w-0 flex-1 rounded-[10px] border px-2.5 text-[13px]"
        >
          <option value="">Any date</option>
          <option value="24h">Last 24h</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </select>
        {hasFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onReset}
            title="Reset filters"
            className="h-9 shrink-0 px-2.5"
          >
            <RotateCcw className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
