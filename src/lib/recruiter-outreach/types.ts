export type RelevanceClassification =
  | 'JOB_SPECIFIC'
  | 'DEPARTMENT_RECRUITER'
  | 'COMPANY_RECRUITER'
  | 'GENERAL_RECRUITMENT'
  | 'UNVERIFIED';

export type VerificationStatus = 'verified' | 'unverified' | 'catch_all' | 'unknown';

export type DiscoverySource =
  | 'prospeo'
  | 'freehire'
  | 'job_record'
  | 'job_description'
  | 'company_website'
  | 'manual';

export type LicensePolicy = 'prospeo_restricted' | 'public_posting' | 'user_entered';

export type JobDiscoveryStatus =
  | 'pending'
  | 'discovering'
  | 'contacts_available'
  | 'no_contact_found'
  | 'quota_exhausted'
  | 'failed';

export type DiscoveryQueueStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'no_contact_found'
  | 'quota_exhausted'
  | 'failed'
  | 'skipped';

export type OutreachMessageStatus =
  | 'NOT_CONTACTED'
  | 'DRAFT'
  | 'READY_TO_SEND'
  | 'SENDING'
  | 'SENT'
  | 'REPLIED'
  | 'FAILED'
  | 'SUPPRESSED';

export type WorkspaceAccessTier = 'admin' | 'internal' | 'contractor' | 'external';

export interface OutreachAccessContext {
  userId: string;
  email: string;
  tier: WorkspaceAccessTier;
  isAdmin: boolean;
  canAccessProspeo: boolean;
  externalAccessFlagEnabled: boolean;
}

export interface ProspeoAccountInfo {
  currentPlan: string;
  currentTeamMembers: number;
  remainingCredits: number;
  usedCredits: number;
  nextQuotaRenewalDays: number | null;
  nextQuotaRenewalDate: string | null;
  checkedAt: string;
}

export interface ProspeoRateLimitSnapshot {
  dailyRemaining: number | null;
  dailyLimit: number | null;
  dailyResetSeconds: number | null;
  minuteRemaining: number | null;
  minuteLimit: number | null;
  minuteResetSeconds: number | null;
  secondLimit: number | null;
}

export interface ProspeoEmailBlock {
  status?: string | null;
  revealed?: boolean | null;
  email?: string | null;
  verification_method?: string | null;
  email_mx_provider?: string | null;
}

export interface ProspeoLocationBlock {
  country?: string | null;
  country_code?: string | null;
  state?: string | null;
  city?: string | null;
  timezone?: string | null;
}

export interface ProspeoPersonObject {
  person_id: string;
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  headline?: string | null;
  current_job_title?: string | null;
  current_job_key?: string | null;
  linkedin_url?: string | null;
  skills?: string[] | null;
  email?: ProspeoEmailBlock | null;
  location?: ProspeoLocationBlock | null;
}

export interface ProspeoCompanyObject {
  company_id?: string | null;
  company_oid?: string | null;
  name?: string | null;
  website?: string | null;
  linkedin_url?: string | null;
  industry?: string | null;
  headcount?: number | null;
}

export interface ProspeoSearchPersonFilters {
  company?: {
    names?: { include?: string[]; exclude?: string[] };
    websites?: { include?: string[]; exclude?: string[] };
  };
  person_job_title?: {
    include?: string[];
    exclude?: string[];
    match_mode?: 'CONTAINS' | 'EXACT' | 'SIMILAR';
  };
  person_department?: {
    include?: string[];
    exclude?: string[];
  };
  person_seniority?: {
    include?: string[];
    exclude?: string[];
  };
  person_location_search?: {
    include?: string[];
    exclude?: string[];
  };
  person_contact_details?: {
    email?: string[];
    mobile?: string[];
    operator?: 'AND' | 'OR';
  };
}

export interface ProspeoSearchPersonRequest {
  page?: number;
  filters: ProspeoSearchPersonFilters;
}

export interface ProspeoSearchPersonResult {
  free: boolean;
  results: Array<{
    person: ProspeoPersonObject;
    company: ProspeoCompanyObject | null;
  }>;
  pagination: {
    currentPage: number;
    perPage: number;
    totalPage: number;
    totalCount: number;
  };
  rateLimits: ProspeoRateLimitSnapshot;
}

export interface ProspeoEnrichPersonRequest {
  only_verified_email?: boolean;
  enrich_mobile?: boolean;
  only_verified_mobile?: boolean;
  data: {
    person_id?: string;
    first_name?: string;
    last_name?: string;
    full_name?: string;
    linkedin_url?: string;
    email?: string;
    company_name?: string;
    company_website?: string;
    company_linkedin_url?: string;
  };
}

export interface ProspeoEnrichPersonResult {
  freeEnrichment: boolean;
  person: ProspeoPersonObject | null;
  company: ProspeoCompanyObject | null;
  rateLimits: ProspeoRateLimitSnapshot;
}

export interface OutreachJobRecord {
  id: string;
  workspaceOwnerId: string;
  canonicalJobKey: string;
  jobSlug: string;
  externalId: string | null;
  title: string;
  companyName: string | null;
  companySlug: string | null;
  companyDomain: string | null;
  department: string | null;
  location: string | null;
  jobUrl: string | null;
  applyUrl: string | null;
  descriptionExcerpt: string | null;
  discoveryStatus: JobDiscoveryStatus;
  discoveryError: string | null;
  lastDiscoveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecruiterContactRecord {
  id: string;
  workspaceOwnerId: string;
  provider: string;
  providerPersonId: string | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  headline: string | null;
  companyName: string | null;
  companyDomain: string | null;
  location: string | null;
  linkedinUrl: string | null;
  email: string | null;
  verificationStatus: VerificationStatus;
  discoverySource: DiscoverySource;
  relevanceClassification: RelevanceClassification;
  licensePolicy: LicensePolicy;
  discoveredAt: string;
  lastVerifiedAt: string | null;
  retentionExpiresAt: string | null;
}

export interface OutreachDashboardContactItem {
  associationId: string;
  contactId: string;
  jobSlug: string;
  jobTitle: string;
  companyName: string | null;
  companyDomain: string | null;
  jobUrl: string | null;
  applyUrl: string | null;
  recruiterName: string | null;
  designation: string | null;
  email: string | null;
  emailRedacted: boolean;
  verificationStatus: VerificationStatus;
  discoverySource: DiscoverySource;
  relevanceClassification: RelevanceClassification;
  relevanceScore: number;
  relevanceReason: string | null;
  licensePolicy: LicensePolicy;
  discoveredAt: string;
  outreachStatus: OutreachMessageStatus;
  outreachMessageId: string | null;
  gmailDraftId: string | null;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  subject: string | null;
  bodyText: string | null;
  sentAt: string | null;
  repliedAt: string | null;
  replySnippet: string | null;
  lastError: string | null;
  suppressed: boolean;
}

export interface OutreachSummaryStats {
  totalRelevantJobs: number;
  contactsAvailable: number;
  discoveryPending: number;
  draftsReady: number;
  emailsSent: number;
  repliesReceived: number;
}

export interface DiscoveryQueueItem {
  id: string;
  jobSlug: string;
  jobTitle: string;
  companyName: string | null;
  companyDomain: string | null;
  status: DiscoveryQueueStatus;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastError: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface ProspeoAdminStatus {
  enabled: boolean;
  configured: boolean;
  freeOnly: boolean;
  externalUserAccess: boolean;
  autoDiscoveryEnabled: boolean;
  outreachEnabled: boolean;
  autoSendEmails: boolean;
  connectionStatus: 'connected' | 'unconfigured' | 'error';
  connectionError: string | null;
  account: ProspeoAccountInfo | null;
  limits: {
    monthlyCreditLimit: number;
    dailySearchLimit: number;
    dailyEnrichLimit: number;
    requestsPerMinute: number;
    requestsPerSecond: number;
    maxContactsPerJob: number;
  };
  usage: {
    monthlyCreditsReservedOrUsed: number;
    dailySearchCount: number;
    dailyEnrichCount: number;
    pendingQueueCount: number;
    failedLookupCount: number;
    quotaExhaustedCount: number;
  };
}
