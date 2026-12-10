import { decryptToken } from '../email-confirmations/crypto';
import {
  buildGmailDraftWebUrl,
  createGmailDraft,
  GmailDraftApiError,
  refreshGmailAccessToken,
  updateGmailDraft,
} from '../email-confirmations/gmail';
import { buildGmailDraftRawMessage } from '../email-confirmations/mime';
import {
  assembleCandidateTruthContext,
  resolveCandidateOriginalResume,
} from './candidate-context';
import {
  CoverLetterError,
  GMAIL_COMPOSE_SCOPE,
  MAX_COVER_LETTER_ATTACHMENT_BYTES,
  SaveCoverLetterDraftRequestSchema,
  type CoverLetterDbClient,
  type CoverLetterDraftReadinessResponse,
  type GmailReadinessStatus,
  type SaveCoverLetterDraftRequest,
  type SaveCoverLetterDraftResponse,
  type SavedCoverLetterDraftSummary,
} from './types';

interface EmailConnectionRow {
  id: string;
  owner_id: string;
  provider: string;
  mailbox_email: string;
  refresh_token_encrypted: string;
  status: string;
  last_error: string | null;
  granted_scopes?: string[] | null;
}

interface CoverLetterDraftRow {
  id: string;
  owner_id: string;
  job_slug: string;
  job_title: string;
  company_name: string | null;
  gmail_connection_id: string | null;
  mailbox_email: string | null;
  gmail_draft_id: string;
  gmail_message_id: string | null;
  gmail_draft_url: string;
  subject: string;
  recipient_email: string | null;
  recipient_name: string | null;
  has_attachment: boolean;
  attachment_filename: string | null;
  last_client_request_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DraftServiceOptions {
  db?: CoverLetterDbClient;
  fetchFn?: typeof fetch;
  gmailConfigured?: () => boolean;
  readEmailConfig?: () => {
    clientId: string;
    clientSecret: string;
    encryptionKey: string;
  };
}

const inFlightSaves = new Map<
  string,
  { clientRequestId: string | null; promise: Promise<SaveCoverLetterDraftResponse> }
>();

const recentSavedResults = new Map<
  string,
  { clientRequestId: string; response: SaveCoverLetterDraftResponse; expiresAt: number }
>();

async function getDb(injectedDb?: CoverLetterDbClient): Promise<CoverLetterDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as CoverLetterDbClient;
}

export function deriveGmailReadiness(
  connection: EmailConnectionRow | null | undefined,
  configured: boolean,
): GmailReadinessStatus {
  if (!connection || connection.status === 'disconnected') {
    return {
      state: 'disconnected',
      configured,
      mailboxEmail: null,
      hasDraftPermission: false,
      lastError: null,
    };
  }

  const scopes = Array.isArray(connection.granted_scopes) ? connection.granted_scopes : [];
  const hasComposeScope = scopes.includes(GMAIL_COMPOSE_SCOPE);

  if (connection.status === 'reconnect_required') {
    return {
      state: 'reconnect_required',
      configured,
      mailboxEmail: connection.mailbox_email,
      hasDraftPermission: false,
      lastError: connection.last_error,
    };
  }

  if (!hasComposeScope) {
    return {
      state: 'connected_readonly',
      configured,
      mailboxEmail: connection.mailbox_email,
      hasDraftPermission: false,
      lastError: connection.last_error,
    };
  }

  return {
    state: 'connected_drafts',
    configured,
    mailboxEmail: connection.mailbox_email,
    hasDraftPermission: true,
    lastError: connection.last_error,
  };
}

function mapSavedRow(row: CoverLetterDraftRow | null | undefined): SavedCoverLetterDraftSummary | null {
  if (!row) return null;
  return {
    gmailDraftId: row.gmail_draft_id,
    gmailMessageId: row.gmail_message_id ?? null,
    gmailDraftUrl: row.gmail_draft_url,
    subject: row.subject,
    recipientEmail: row.recipient_email ?? null,
    recipientName: row.recipient_name ?? null,
    hasAttachment: Boolean(row.has_attachment),
    attachmentFilename: row.attachment_filename ?? null,
    updatedAt: row.updated_at,
  };
}

async function fetchActiveGmailConnection(
  ownerId: string,
  db: CoverLetterDbClient,
): Promise<EmailConnectionRow | null> {
  const { data } = await db
    .from('email_connections')
    .select('*')
    .eq('owner_id', ownerId)
    .eq('provider', 'gmail')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return (data as EmailConnectionRow | null) ?? null;
}

export async function getCoverLetterDraftReadiness(
  ownerId: string,
  jobSlug: string,
  options?: DraftServiceOptions,
): Promise<CoverLetterDraftReadinessResponse> {
  const db = await getDb(options?.db);

  let configured = false;
  try {
    if (options?.gmailConfigured) {
      configured = options.gmailConfigured();
    } else {
      const cfg = await import('../email-confirmations/config');
      configured = cfg.gmailConfigured();
    }
  } catch {
    configured = false;
  }

  const [connection, truth, savedDraftRes] = await Promise.all([
    fetchActiveGmailConnection(ownerId, db),
    assembleCandidateTruthContext(ownerId, db),
    db
      .from('cover_letter_drafts')
      .select('*')
      .eq('owner_id', ownerId)
      .eq('job_slug', jobSlug)
      .maybeSingle(),
  ]);

  const resumeRes = await resolveCandidateOriginalResume(ownerId, truth.candidateName, {
    db,
    includeBytes: false,
  });

  const gmail = deriveGmailReadiness(connection, configured);
  const canGenerate = Boolean(truth.hasProfileData || (resumeRes.hasOriginalFile && !resumeRes.oversized));

  let resumeWarning = resumeRes.warning;
  if (!resumeRes.hasOriginalFile && truth.hasProfileData && !resumeWarning) {
    resumeWarning =
      'No original PDF or DOCX resume file is uploaded. You can still generate and save a text-only draft, then attach your resume in Gmail before sending.';
  }

  return {
    jobSlug,
    gmail,
    resume: {
      hasOriginalFile: resumeRes.hasOriginalFile,
      documentId: resumeRes.documentId,
      filename: resumeRes.filename,
      sizeBytes: resumeRes.sizeBytes,
      oversized: resumeRes.oversized,
      maxBytes: MAX_COVER_LETTER_ATTACHMENT_BYTES,
      hasProfileData: truth.hasProfileData,
      canGenerate,
      warning: resumeWarning,
    },
    savedDraft: mapSavedRow(savedDraftRes?.data as CoverLetterDraftRow | null),
  };
}

export async function saveCoverLetterDraft(
  ownerId: string,
  jobSlug: string,
  rawInput: SaveCoverLetterDraftRequest,
  options?: DraftServiceOptions,
): Promise<SaveCoverLetterDraftResponse> {
  const parsed = SaveCoverLetterDraftRequestSchema.parse(rawInput);
  const lockKey = `${ownerId}::${jobSlug}`;

  const cached = recentSavedResults.get(lockKey);
  if (
    parsed.clientRequestId &&
    cached &&
    cached.clientRequestId === parsed.clientRequestId &&
    cached.expiresAt > Date.now()
  ) {
    return cached.response;
  }

  const existingInFlight = inFlightSaves.get(lockKey);
  if (existingInFlight) {
    if (parsed.clientRequestId && existingInFlight.clientRequestId === parsed.clientRequestId) {
      return existingInFlight.promise;
    }
    throw new CoverLetterError(
      'A Gmail draft save is already in progress for this job. Please wait a moment.',
      409,
      'DRAFT_SAVE_IN_PROGRESS',
    );
  }

  const workPromise = executeSaveCoverLetterDraft(ownerId, jobSlug, parsed, options).then((res) => {
    if (parsed.clientRequestId) {
      recentSavedResults.set(lockKey, {
        clientRequestId: parsed.clientRequestId,
        response: res,
        expiresAt: Date.now() + 30_000,
      });
    }
    return res;
  });

  inFlightSaves.set(lockKey, {
    clientRequestId: parsed.clientRequestId ?? null,
    promise: workPromise,
  });

  try {
    return await workPromise;
  } finally {
    inFlightSaves.delete(lockKey);
  }
}

async function executeSaveCoverLetterDraft(
  ownerId: string,
  jobSlug: string,
  parsed: SaveCoverLetterDraftRequest,
  options?: DraftServiceOptions,
): Promise<SaveCoverLetterDraftResponse> {
  const db = await getDb(options?.db);
  const connection = await fetchActiveGmailConnection(ownerId, db);

  if (!connection || connection.status === 'disconnected') {
    throw new CoverLetterError(
      'Connect your Gmail account before saving a cover letter draft.',
      403,
      'GMAIL_NOT_CONNECTED',
    );
  }

  const scopes = Array.isArray(connection.granted_scopes) ? connection.granted_scopes : [];
  if (connection.status === 'reconnect_required' || !scopes.includes(GMAIL_COMPOSE_SCOPE)) {
    throw new CoverLetterError(
      'Reconnect Gmail to enable Drafts.',
      409,
      'GMAIL_RECONNECT_REQUIRED',
    );
  }

  const cfg = options?.readEmailConfig
    ? options.readEmailConfig()
    : (await import('../email-confirmations/config')).emailConfig();

  const truth = await assembleCandidateTruthContext(ownerId, db);
  const resumeRes = await resolveCandidateOriginalResume(ownerId, truth.candidateName, {
    db,
    includeBytes: true,
  });

  if (!resumeRes.attachment && !truth.hasProfileData) {
    throw new CoverLetterError(
      'Upload a resume or complete your candidate profile before saving a cover letter draft.',
      422,
      'NO_CANDIDATE_DATA',
    );
  }

  const warnings: string[] = [];
  if (!resumeRes.attachment) {
    warnings.push(
      resumeRes.warning ||
        'No original PDF or DOCX resume is attached. Upload your resume or attach it manually in Gmail before sending.',
    );
  }

  const built = buildGmailDraftRawMessage({
    fromEmail: connection.mailbox_email,
    recipientEmail: parsed.recipientEmail,
    recipientName: parsed.recipientName,
    subject: parsed.subject,
    bodyText: parsed.coverLetter,
    attachment: resumeRes.attachment,
  });

  let accessToken: string;
  try {
    const refreshToken = decryptToken(connection.refresh_token_encrypted, cfg.encryptionKey);
    accessToken = await refreshGmailAccessToken(
      {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        refreshToken,
      },
      options?.fetchFn,
    );
  } catch (error) {
    if (error instanceof GmailDraftApiError && error.insufficientScope) {
      await db
        .from('email_connections')
        .update({
          status: 'reconnect_required',
          last_error: 'Reconnect Gmail to enable Drafts.',
        })
        .eq('id', connection.id)
        .eq('owner_id', ownerId);
      throw new CoverLetterError(
        'Reconnect Gmail to enable Drafts.',
        409,
        'GMAIL_RECONNECT_REQUIRED',
      );
    }
    throw new CoverLetterError(
      error instanceof Error ? error.message : 'Unable to authenticate with Gmail.',
      502,
      'PROVIDER_ERROR',
    );
  }

  const { data: existingDraftRow } = await db
    .from('cover_letter_drafts')
    .select('*')
    .eq('owner_id', ownerId)
    .eq('job_slug', jobSlug)
    .maybeSingle();

  const existingDraft = existingDraftRow as CoverLetterDraftRow | null;
  let action: 'created' | 'updated' | 'recreated' = 'created';
  let gmailResponse;

  try {
    if (existingDraft?.gmail_draft_id) {
      try {
        gmailResponse = await updateGmailDraft(
          existingDraft.gmail_draft_id,
          accessToken,
          built.rawBase64Url,
          options?.fetchFn,
        );
        action = 'updated';
      } catch (err) {
        if (err instanceof GmailDraftApiError && err.notFound) {
          gmailResponse = await createGmailDraft(
            accessToken,
            built.rawBase64Url,
            options?.fetchFn,
          );
          action = 'recreated';
        } else {
          throw err;
        }
      }
    } else {
      gmailResponse = await createGmailDraft(accessToken, built.rawBase64Url, options?.fetchFn);
      action = 'created';
    }
  } catch (error) {
    if (error instanceof GmailDraftApiError && error.insufficientScope) {
      await db
        .from('email_connections')
        .update({
          status: 'reconnect_required',
          last_error: 'Reconnect Gmail to enable Drafts.',
        })
        .eq('id', connection.id)
        .eq('owner_id', ownerId);
      throw new CoverLetterError(
        'Reconnect Gmail to enable Drafts.',
        409,
        'GMAIL_RECONNECT_REQUIRED',
      );
    }
    throw new CoverLetterError(
      error instanceof Error ? error.message : 'Gmail could not save the draft.',
      error instanceof GmailDraftApiError ? error.status : 502,
      'PROVIDER_ERROR',
    );
  }

  const gmailMessageId = gmailResponse.message?.id ?? null;
  const gmailDraftUrl = buildGmailDraftWebUrl(gmailResponse.id, gmailMessageId);
  const nowIso = new Date().toISOString();

  await db
    .from('cover_letter_drafts')
    .upsert(
      {
        owner_id: ownerId,
        job_slug: jobSlug,
        job_title: parsed.jobTitle,
        company_name: parsed.companyName ?? null,
        gmail_connection_id: connection.id,
        mailbox_email: connection.mailbox_email,
        gmail_draft_id: gmailResponse.id,
        gmail_message_id: gmailMessageId,
        gmail_draft_url: gmailDraftUrl,
        subject: parsed.subject,
        recipient_email: parsed.recipientEmail ?? null,
        recipient_name: parsed.recipientName ?? null,
        has_attachment: Boolean(resumeRes.attachment),
        attachment_filename: built.attachmentFilename,
        last_client_request_id: parsed.clientRequestId ?? null,
        created_at: existingDraft?.created_at ?? nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'owner_id,job_slug' },
    );

  const recipientIncluded = Boolean(parsed.recipientEmail);
  const notes: string[] = [];
  if (!recipientIncluded) {
    notes.push('No recipient email was provided. Add the recipient address in Gmail before sending.');
  }

  return {
    ok: true,
    action,
    gmailDraftId: gmailResponse.id,
    gmailMessageId,
    gmailDraftUrl,
    mailboxEmail: connection.mailbox_email,
    hasAttachment: Boolean(resumeRes.attachment),
    attachmentFilename: built.attachmentFilename,
    recipientIncluded,
    notes,
    warnings,
  };
}
