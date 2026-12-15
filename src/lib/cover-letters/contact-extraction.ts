import type {
  CoverLetterDbClient,
  DiscoveredContact,
  DiscoveredContactSource,
} from './types';

const EMAIL_CANDIDATE_REGEX =
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

const STRICT_EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

const GENERIC_NOREPLY_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'no_reply',
  'no.reply',
  'donotreply',
  'do-not-reply',
  'do_not_reply',
  'do.not.reply',
  'mailer-daemon',
  'mailerdaemon',
  'postmaster',
  'bounce',
  'bounces',
  'notifications',
  'notification',
  'automated',
  'auto-reply',
  'autoreply',
  'auto_reply',
  'unsubscribe',
  'daemon',
  'nobody',
  'null',
  'void',
]);

const PLACEHOLDER_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'domain.com',
  'yourdomain.com',
  'yourcompany.com',
  'placeholder.com',
  'invalid',
  'localhost',
  'website.com',
  'elementskit.com',
  'wixpress.com',
  'sentry.io',
  'wordpress.org',
]);

const PLACEHOLDER_LOCAL_PARTS = new Set([
  'your.name',
  'yourname',
  'firstname.lastname',
  'first.last',
  'name',
  'email',
  'you',
]);

const ASSET_EXTENSION_REGEX =
  /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|ts|woff2?|ttf|eot|pdf|docx?|zip)$/i;

export const SOURCE_LABELS: Record<DiscoveredContactSource, string> = {
  prospeo: 'Prospeo',
  freehire: 'FreeHire',
  job_record: 'Job Record',
  job_description: 'Job Description',
  company_website: 'Company Website',
};

export function sanitizeSingleLineText(
  value: unknown,
  maxLength = 120,
): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLength);
}

export function normalizeContactEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\r\n]/.test(raw)) return null;

  let candidate = raw.trim();
  if (!candidate) return null;

  candidate = candidate.replace(/^mailto:/i, '').trim();
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep original if malformed percent encoding
  }
  candidate = candidate.replace(/^[<("'[{%\s]+/, '').replace(/[>"')\]}.,;:!?\s]+$/, '').trim();

  if (!candidate || candidate.length > 320) return null;
  if (!STRICT_EMAIL_REGEX.test(candidate)) return null;

  const atIndex = candidate.lastIndexOf('@');
  if (atIndex <= 0) return null;

  const localPart = candidate.slice(0, atIndex).toLowerCase();
  const domain = candidate.slice(atIndex + 1).toLowerCase();

  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return null;
  }
  if (domain.startsWith('-') || domain.endsWith('-') || domain.includes('..')) {
    return null;
  }

  const tld = domain.split('.').pop() || '';
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    return null;
  }
  if (ASSET_EXTENSION_REGEX.test(domain)) {
    return null;
  }

  return `${candidate.slice(0, atIndex)}@${domain}`;
}

export function isIgnoredSystemOrPlaceholderEmail(email: string): boolean {
  const atIndex = email.lastIndexOf('@');
  if (atIndex <= 0) return true;

  const localPart = email.slice(0, atIndex).toLowerCase();
  const localBase = localPart.split('+')[0] || localPart;
  const domain = email.slice(atIndex + 1).toLowerCase();

  if (GENERIC_NOREPLY_LOCAL_PARTS.has(localPart) || GENERIC_NOREPLY_LOCAL_PARTS.has(localBase)) {
    return true;
  }
  if (/^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)(?:[+._-]|$)/i.test(localPart)) {
    return true;
  }
  if (PLACEHOLDER_DOMAINS.has(domain)) {
    return true;
  }
  if (PLACEHOLDER_LOCAL_PARTS.has(localBase) && (domain === 'test.com' || domain === 'email.com')) {
    return true;
  }
  if (localPart === 'test' && domain === 'test.com') {
    return true;
  }

  return false;
}

export function validateAndBuildContact(input: {
  email: unknown;
  name?: unknown;
  role?: unknown;
  source: DiscoveredContactSource;
  verified?: boolean;
}): DiscoveredContact | null {
  const email = normalizeContactEmail(input.email);
  if (!email || isIgnoredSystemOrPlaceholderEmail(email)) {
    return null;
  }

  return {
    email,
    name: sanitizeSingleLineText(input.name, 120),
    role: sanitizeSingleLineText(input.role, 120),
    source: input.source,
    sourceLabel: SOURCE_LABELS[input.source],
    verified:
      input.source === 'freehire' || input.source === 'prospeo'
        ? Boolean(input.verified)
        : false,
  };
}

function contactPriority(contact: DiscoveredContact): number {
  if (contact.source === 'prospeo' && contact.verified) return 6;
  if (contact.source === 'freehire' && contact.verified) return 5;
  if (contact.source === 'freehire') return 4;
  if (contact.source === 'job_record') return 3;
  if (contact.source === 'company_website') return 2;
  return 1;
}

export function dedupeDiscoveredContacts(
  contacts: DiscoveredContact[],
): DiscoveredContact[] {
  const byEmail = new Map<string, DiscoveredContact>();

  for (const contact of contacts) {
    const validated = validateAndBuildContact(contact);
    if (!validated) continue;

    const key = validated.email.toLowerCase();
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, validated);
      continue;
    }

    const preferIncoming = contactPriority(validated) > contactPriority(existing);
    const primary = preferIncoming ? validated : existing;
    const secondary = preferIncoming ? existing : validated;

    byEmail.set(key, {
      ...primary,
      name: primary.name ?? secondary.name,
      role: primary.role ?? secondary.role,
      verified:
        primary.source === 'freehire' || primary.source === 'prospeo'
          ? existing.verified || validated.verified
          : false,
    });
  }

  return Array.from(byEmail.values());
}

export function stripHtmlForEmailExtraction(raw: string): string {
  const mailtoEmails: string[] = [];
  const cleanedHtml = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/href\s*=\s*["']mailto:([^"'?#]+)(?:[?#][^"']*)?["']/gi, (_match, addr: string) => {
      mailtoEmails.push(addr);
      return ' ';
    });

  const strippedText = cleanedHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

  return mailtoEmails.length > 0 ? `${mailtoEmails.join(' ')} ${strippedText}` : strippedText;
}

export function extractEmailsFromJobDescription(
  jobDescription: string | null | undefined,
): DiscoveredContact[] {
  if (!jobDescription || !jobDescription.trim()) return [];

  const text = stripHtmlForEmailExtraction(jobDescription);
  const matches = text.match(EMAIL_CANDIDATE_REGEX) ?? [];
  const extracted: DiscoveredContact[] = [];

  for (const token of matches) {
    const contact = validateAndBuildContact({
      email: token,
      name: null,
      role: null,
      source: 'job_description',
      verified: false,
    });
    if (contact) {
      extracted.push(contact);
    }
  }

  return dedupeDiscoveredContacts(extracted);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function jobUrlMatchesSlug(
  jobUrl: string | null | undefined,
  jobSlug: string,
): boolean {
  if (!jobUrl || !jobSlug.trim()) return false;
  const trimmedSlug = jobSlug.trim();
  const candidates = new Set([trimmedSlug, encodeURIComponent(trimmedSlug)]);

  for (const slugForm of candidates) {
    const pattern = new RegExp(`/jobs/${escapeRegExp(slugForm)}(?:$|[/?#])`, 'i');
    if (pattern.test(jobUrl)) return true;
  }
  return false;
}

function normalizeMatchText(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

interface SubmissionContactRow {
  id?: string;
  job_url?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  vendor_contact_email?: string | null;
  vendor_contact_name?: string | null;
  rtr_document?: {
    vendor_contact_email?: string | null;
    vendor_contact_name?: string | null;
  } | null;
  updated_at?: string | null;
}

interface OutsideJobRow {
  job_url?: string | null;
  company?: string | null;
  title?: string | null;
  description?: string | null;
  description_html?: string | null;
  updated_at?: string | null;
}

async function getDb(injectedDb?: CoverLetterDbClient): Promise<CoverLetterDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as CoverLetterDbClient;
}

export async function extractFallbackJobContacts(
  actorId: string,
  jobSlug: string,
  input: {
    jobTitle?: string | null;
    companyName?: string | null;
    jobDescription?: string | null;
  },
  injectedDb?: CoverLetterDbClient,
): Promise<DiscoveredContact[]> {
  const db = await getDb(injectedDb);
  const collected: DiscoveredContact[] = [];
  let fallbackDescription = input.jobDescription?.trim() || '';

  const { data: candidateRow } = await db
    .from('candidates')
    .select('id')
    .eq('user_id', actorId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const candidateId =
    candidateRow && typeof candidateRow.id === 'string' ? candidateRow.id : null;

  if (candidateId) {
    const [{ data: submissionRows }, outsideRes] = await Promise.all([
      db
        .from('job_submissions')
        .select(
          'id, job_url, company_name, job_title, vendor_contact_email, vendor_contact_name, rtr_document, updated_at',
        )
        .eq('candidate_id', candidateId)
        .order('updated_at', { ascending: false })
        .limit(50),
      !fallbackDescription
        ? db
            .from('outside_jobs')
            .select('job_url, company, title, description, description_html, updated_at')
            .eq('candidate_id', candidateId)
            .order('updated_at', { ascending: false })
            .limit(50)
        : Promise.resolve({ data: null }),
    ]);

    const rows = Array.isArray(submissionRows)
      ? (submissionRows as SubmissionContactRow[])
      : [];

    const normalizedTitle = normalizeMatchText(input.jobTitle);
    const normalizedCompany = normalizeMatchText(input.companyName);

    // Deterministic matching: URL with path boundary first, then exact case-insensitive (company_name, job_title)
    const matchedSubmission =
      rows.find((row) => jobUrlMatchesSlug(row.job_url, jobSlug)) ??
      (normalizedTitle && normalizedCompany
        ? rows.find(
            (row) =>
              normalizeMatchText(row.company_name) === normalizedCompany &&
              normalizeMatchText(row.job_title) === normalizedTitle,
          )
        : undefined);

    if (matchedSubmission) {
      const primaryRecordContact = validateAndBuildContact({
        email: matchedSubmission.vendor_contact_email,
        name: matchedSubmission.vendor_contact_name,
        role: 'Recruiter / Vendor Contact',
        source: 'job_record',
        verified: false,
      });
      if (primaryRecordContact) {
        collected.push(primaryRecordContact);
      }

      const rtrContact = validateAndBuildContact({
        email: matchedSubmission.rtr_document?.vendor_contact_email,
        name: matchedSubmission.rtr_document?.vendor_contact_name,
        role: 'Recruiter / Vendor Contact',
        source: 'job_record',
        verified: false,
      });
      if (rtrContact) {
        collected.push(rtrContact);
      }

      if (collected.length === 0 && matchedSubmission.id) {
        try {
          const { data: rtrRows } = await db
            .from('rtr_documents')
            .select('vendor_contact_email, vendor_contact_name, created_at')
            .eq('candidate_id', candidateId)
            .eq('submission_id', matchedSubmission.id)
            .order('created_at', { ascending: false })
            .limit(5);

          if (Array.isArray(rtrRows)) {
            for (const rtrRow of rtrRows) {
              const docContact = validateAndBuildContact({
                email: rtrRow.vendor_contact_email,
                name: rtrRow.vendor_contact_name,
                role: 'Recruiter / Vendor Contact',
                source: 'job_record',
                verified: false,
              });
              if (docContact) collected.push(docContact);
            }
          }
        } catch {
          // Ignore optional rtr_documents lookup errors
        }
      }
    }

    if (!fallbackDescription) {
      const outsideRows = outsideRes?.data;
      const outsideList = Array.isArray(outsideRows)
        ? (outsideRows as OutsideJobRow[])
        : [];

      const matchedOutside =
        outsideList.find((row) => jobUrlMatchesSlug(row.job_url, jobSlug)) ??
        (normalizedTitle && normalizedCompany
          ? outsideList.find(
              (row) =>
                normalizeMatchText(row.company) === normalizedCompany &&
                normalizeMatchText(row.title) === normalizedTitle,
            )
          : undefined);

      if (matchedOutside) {
        fallbackDescription =
          matchedOutside.description_html || matchedOutside.description || '';
      }
    }
  }

  collected.push(...extractEmailsFromJobDescription(fallbackDescription));
  return dedupeDiscoveredContacts(collected);
}
