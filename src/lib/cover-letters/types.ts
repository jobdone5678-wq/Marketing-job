import { z } from 'zod';

export type CoverLetterErrorCode =
  | 'GMAIL_NOT_CONNECTED'
  | 'GMAIL_RECONNECT_REQUIRED'
  | 'DRAFT_SAVE_IN_PROGRESS'
  | 'EMAIL_SEND_IN_PROGRESS'
  | 'RESUME_TOO_LARGE'
  | 'NO_CANDIDATE_DATA'
  | 'DIRECT_PROVIDER_MODE'
  | 'AUTH_FAILED'
  | 'SERVER_AI_AUTH_FAILED'
  | 'MODEL_NOT_FOUND'
  | 'PAYMENT_REQUIRED'
  | 'AI_CONFIG_MISMATCH'
  | 'AI_NOT_CONFIGURED'
  | 'GROUNDING_FAILED'
  | 'PROVIDER_ERROR';

export class CoverLetterError extends Error {
  readonly status: number;
  readonly code: CoverLetterErrorCode;

  constructor(message: string, status: number, code: CoverLetterErrorCode) {
    super(message);
    this.name = 'CoverLetterError';
    this.status = status;
    this.code = code;
  }
}

export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const MAX_COVER_LETTER_ATTACHMENT_BYTES = 18 * 1024 * 1024;
export const MAX_GMAIL_ENCODED_MESSAGE_BYTES = 25 * 1024 * 1024;

export function hasGmailSendScope(scopes: readonly string[]): boolean {
  return scopes.includes(GMAIL_COMPOSE_SCOPE) || scopes.includes(GMAIL_SEND_SCOPE);
}

export type GmailConnectionState =
  | 'connected_drafts'
  | 'connected_readonly'
  | 'reconnect_required'
  | 'disconnected';

export interface GmailReadinessStatus {
  state: GmailConnectionState;
  configured: boolean;
  mailboxEmail: string | null;
  hasDraftPermission: boolean;
  hasSendPermission: boolean;
  lastError: string | null;
}

export interface ResumeReadinessStatus {
  hasOriginalFile: boolean;
  documentId: string | null;
  filename: string | null;
  sizeBytes: number | null;
  oversized: boolean;
  maxBytes: number;
  hasProfileData: boolean;
  canGenerate: boolean;
  warning: string | null;
}

export interface SavedCoverLetterDraftSummary {
  gmailDraftId: string;
  gmailMessageId: string | null;
  gmailDraftUrl: string;
  subject: string;
  recipientEmail: string | null;
  recipientName: string | null;
  hasAttachment: boolean;
  attachmentFilename: string | null;
  updatedAt: string;
}

export interface CoverLetterDraftReadinessResponse {
  jobSlug: string;
  gmail: GmailReadinessStatus;
  resume: ResumeReadinessStatus;
  savedDraft: SavedCoverLetterDraftSummary | null;
}

export interface CandidateTruthContext {
  candidateName: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  linkedinUrl: string | null;
  portfolioUrl: string | null;
  summary: string | null;
  skills: string[];
  employments: Array<{
    employer: string;
    role: string;
    location: string | null;
    start: string | null;
    end: string | null;
    current: boolean;
    summary: string | null;
    highlights: string[];
  }>;
  projects: Array<{
    name: string;
    description: string | null;
    skills: string[];
  }>;
  education: Array<{
    institution: string;
    degree: string | null;
    field: string | null;
    year: string | null;
  }>;
  certifications: string[];
  resumeTextExcerpt: string | null;
  hasProfileData: boolean;
}

export interface OriginalResumeAttachment {
  documentId: string;
  rawFilename: string;
  attachmentFilename: string;
  mimeType:
    | 'application/pdf'
    | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  bytes: Buffer;
  sizeBytes: number;
}

export const GenerateCoverLetterRequestSchema = z.object({
  jobTitle: z.string().trim().min(1).max(300),
  companyName: z.string().trim().max(200).optional().nullable(),
  jobDescription: z.string().trim().max(20000).optional().nullable(),
  recipientName: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    z.string().trim().max(120).nullable().optional(),
  ),
  regenerate: z.boolean().optional().default(false),
});

export type GenerateCoverLetterRequest = z.infer<typeof GenerateCoverLetterRequestSchema>;

export const GeneratedCoverLetterSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !/[\r\n]/.test(value), 'Subject must be a single line.'),
  coverLetter: z.string().trim().min(100).max(4000),
  groundedFactsUsed: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
});

export type GeneratedCoverLetter = z.infer<typeof GeneratedCoverLetterSchema>;

const optionalTrimmedText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    z.string().trim().max(max).nullable().optional(),
  );

const optionalEmailSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
  z
    .string()
    .trim()
    .email('Enter a valid recipient email address.')
    .max(320)
    .refine((value) => !/[\r\n]/.test(value), 'Invalid email format.')
    .nullable()
    .optional(),
);

export const SaveCoverLetterDraftRequestSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1, 'Subject line is required.')
    .max(200, 'Subject line must be 200 characters or fewer.')
    .refine((value) => !/[\r\n]/.test(value), 'Subject must be a single line.'),
  coverLetter: z
    .string()
    .trim()
    .min(20, 'Cover letter must be at least 20 characters.')
    .max(15000, 'Cover letter must be 15,000 characters or fewer.'),
  jobTitle: z.string().trim().min(1).max(300),
  companyName: optionalTrimmedText(200),
  recipientEmail: optionalEmailSchema,
  recipientName: optionalTrimmedText(120),
  clientRequestId: z.string().uuid().optional(),
});

export type SaveCoverLetterDraftRequest = z.infer<typeof SaveCoverLetterDraftRequestSchema>;

export const SendCoverLetterEmailRequestSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1, 'Subject line is required.')
    .max(200, 'Subject line must be 200 characters or fewer.')
    .refine((value) => !/[\r\n]/.test(value), 'Subject must be a single line.'),
  coverLetter: z
    .string()
    .trim()
    .min(20, 'Cover letter must be at least 20 characters.')
    .max(15000, 'Cover letter must be 15,000 characters or fewer.'),
  jobTitle: z.string().trim().min(1).max(300),
  companyName: optionalTrimmedText(200),
  recipientEmail: z
    .string()
    .trim()
    .min(1, 'Recipient email address is required to send via Gmail.')
    .email('Enter a valid recipient email address.')
    .max(320)
    .refine((value) => !/[\r\n]/.test(value), 'Invalid email format.'),
  recipientName: optionalTrimmedText(120),
  clientRequestId: z.string().uuid().optional(),
});

export type SendCoverLetterEmailRequest = z.infer<typeof SendCoverLetterEmailRequestSchema>;

export interface CoverLetterDbQueryBuilder
  extends PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }> {
  select: (columns?: string) => CoverLetterDbQueryBuilder;
  eq: (column: string, value: unknown) => CoverLetterDbQueryBuilder;
  or: (filters: string) => CoverLetterDbQueryBuilder;
  in: (column: string, values: unknown[]) => CoverLetterDbQueryBuilder;
  order: (column: string, options?: { ascending?: boolean }) => CoverLetterDbQueryBuilder;
  limit: (count: number) => CoverLetterDbQueryBuilder;
  update: (values: Record<string, unknown>) => CoverLetterDbQueryBuilder;
  upsert: (
    values: Record<string, unknown>,
    options?: { onConflict?: string },
  ) => Promise<{ data?: unknown; error?: unknown }>;
  maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
}

export interface CoverLetterDbClient {
  from: (table: string) => CoverLetterDbQueryBuilder;
  storage: {
    from: (bucket: string) => {
      download: (
        path: string,
      ) => Promise<{ data: { arrayBuffer: () => Promise<ArrayBuffer> } | null; error: unknown }>;
      /**
       * Metadata-only lookup. Optional so existing test doubles that only
       * implement download() keep working; production always provides it.
       */
      info?: (
        path: string,
      ) => Promise<{
        data: { size?: number; contentLength?: number; contentType?: string } | null;
        error: unknown;
      }>;
    };
  };
}

export type DiscoveredContactSource =
  | 'prospeo'
  | 'freehire'
  | 'job_record'
  | 'job_description'
  | 'company_website';

export interface DiscoveredContact {
  email: string;
  name: string | null;
  role: string | null;
  source: DiscoveredContactSource;
  sourceLabel: string;
  verified: boolean;
}

export type ContactDiscoverySourceStatus = 'freehire' | 'fallback' | 'empty';

export interface ContactDiscoveryResult {
  jobSlug: string;
  contacts: DiscoveredContact[];
  sourceStatus: ContactDiscoverySourceStatus;
  autoSelectedContact: DiscoveredContact | null;
  cached: boolean;
  discoveredAt: string;
}

export const DiscoverRecruiterContactsRequestSchema = z.object({
  jobTitle: optionalTrimmedText(300),
  companyName: optionalTrimmedText(200),
  companySlug: optionalTrimmedText(200),
  jobUrl: optionalTrimmedText(1000),
  applyUrl: optionalTrimmedText(1000),
  jobDescription: optionalTrimmedText(20000),
  isFreeHireJob: z.boolean().optional().default(true),
});

export type DiscoverRecruiterContactsRequest = z.infer<
  typeof DiscoverRecruiterContactsRequestSchema
>;

export interface SaveCoverLetterDraftResponse {
  ok: true;
  action: 'created' | 'updated' | 'recreated';
  gmailDraftId: string;
  gmailMessageId: string | null;
  gmailDraftUrl: string;
  mailboxEmail: string;
  hasAttachment: boolean;
  attachmentFilename: string | null;
  recipientIncluded: boolean;
  notes: string[];
  warnings: string[];
}

export interface SendCoverLetterEmailResponse {
  ok: true;
  gmailMessageId: string;
  gmailThreadId: string | null;
  gmailSentUrl: string;
  mailboxEmail: string;
  recipientEmail: string;
  hasAttachment: boolean;
  attachmentFilename: string | null;
  warnings: string[];
}
