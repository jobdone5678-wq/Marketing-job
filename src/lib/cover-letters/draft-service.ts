import { decryptToken, encryptToken } from '../email-confirmations/crypto';
import {
  buildGmailDraftWebUrl,
  buildGmailSentWebUrl,
  createGmailDraft,
  GmailDraftApiError,
  refreshGmailAccessToken,
  sendGmailMessage,
  updateGmailDraft,
} from '../email-confirmations/gmail';
import { buildGmailDraftRawMessage, sanitizeAttachmentFilename } from '../email-confirmations/mime';
import {
  cached as cachedValue,
  cacheGet,
  cacheSet,
  CACHE_KEYS,
  invalidateCacheKey,
} from '../db/cache';
import {
  assembleCandidateTruthContext,
  resolveCandidateOriginalResume,
} from './candidate-context';
import {
  CoverLetterError,
  GMAIL_COMPOSE_SCOPE,
  hasGmailSendScope,
  MAX_COVER_LETTER_ATTACHMENT_BYTES,
  SaveCoverLetterDraftRequestSchema,
  SendCoverLetterEmailRequestSchema,
  type CoverLetterDbClient,
  type CoverLetterDraftReadinessResponse,
  type CoverLetterErrorCode,
  type GmailReadinessStatus,
  type SaveCoverLetterDraftRequest,
  type SaveCoverLetterDraftResponse,
  type SavedCoverLetterDraftSummary,
  type SendCoverLetterEmailRequest,
  type SendCoverLetterEmailResponse,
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

/**
 * Readiness is a status snapshot (Gmail scopes, resume presence, saved draft),
 * not candidate truth. A short TTL keeps the modal instant without letting a
 * reconnect or a fresh upload look stale for long.
 */
const READINESS_CACHE_TTL_SECONDS = 20;
const GMAIL_ACCESS_TOKEN_TTL_SECONDS = 45 * 60;
const SAVE_IDEMPOTENCY_TTL_SECONDS = 60;

const inFlightSaves = new Map<
  string,
  { clientRequestId: string | null; promise: Promise<SaveCoverLetterDraftResponse> }
>();

const recentSavedResults = new Map<
  string,
  { clientRequestId: string; response: SaveCoverLetterDraftResponse; expiresAt: number }
>();

const inFlightSends = new Map<
  string,
  { clientRequestId: string | null; promise: Promise<SendCoverLetterEmailResponse> }
>();

const recentSentResults = new Map<
  string,
  { clientRequestId: string; response: SendCoverLetterEmailResponse; expiresAt: number }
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
      hasSendPermission: false,
      lastError: null,
    };
  }

  const scopes = Array.isArray(connection.granted_scopes) ? connection.granted_scopes : [];
  const hasComposeScope = scopes.includes(GMAIL_COMPOSE_SCOPE);
  const hasSendPermission = hasGmailSendScope(scopes);

  if (connection.status === 'reconnect_required') {
    return {
      state: 'reconnect_required',
      configured,
      mailboxEmail: connection.mailbox_email,
      hasDraftPermission: false,
      hasSendPermission: false,
      lastError: connection.last_error,
    };
  }

  if (!hasSendPermission) {
    return {
      state: 'connected_readonly',
      configured,
      mailboxEmail: connection.mailbox_email,
      hasDraftPermission: false,
      hasSendPermission: false,
      lastError: connection.last_error,
    };
  }

  return {
    state: 'connected_drafts',
    configured,
    mailboxEmail: connection.mailbox_email,
    hasDraftPermission: hasComposeScope || hasSendPermission,
    hasSendPermission,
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
  // The modal calls this on every open. It fans out to four reads plus a
  // Storage metadata lookup, so cache it briefly. Injected db (tests) bypasses.
  const cacheKey = CACHE_KEYS.coverLetterReadiness(ownerId, jobSlug);
  return cachedValue(
    cacheKey,
    () => buildCoverLetterDraftReadiness(ownerId, jobSlug, options),
    { ttlSeconds: READINESS_CACHE_TTL_SECONDS, db: options?.db },
  );
}

async function buildCoverLetterDraftReadiness(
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

  const [connection, truth, savedDraftRes, rawResumeRes] = await Promise.all([
    fetchActiveGmailConnection(ownerId, db),
    assembleCandidateTruthContext(ownerId, options?.db),
    db
      .from('cover_letter_drafts')
      .select('*')
      .eq('owner_id', ownerId)
      .eq('job_slug', jobSlug)
      .maybeSingle(),
    resolveCandidateOriginalResume(ownerId, null, {
      db: options?.db,
      includeBytes: false,
    }),
  ]);

  const resumeFilename =
    rawResumeRes.hasOriginalFile && rawResumeRes.rawFilename
      ? sanitizeAttachmentFilename(truth.candidateName, rawResumeRes.rawFilename)
      : rawResumeRes.filename;

  const gmail = deriveGmailReadiness(connection, configured);
  const canGenerate = Boolean(truth.hasProfileData || (rawResumeRes.hasOriginalFile && !rawResumeRes.oversized));

  let resumeWarning = rawResumeRes.warning;
  if (!rawResumeRes.hasOriginalFile && truth.hasProfileData && !resumeWarning) {
    resumeWarning =
      'No original PDF or DOCX resume file is uploaded. You can still generate and save a text-only draft, then attach your resume in Gmail before sending.';
  }

  return {
    jobSlug,
    gmail,
    resume: {
      hasOriginalFile: rawResumeRes.hasOriginalFile,
      documentId: rawResumeRes.documentId,
      filename: resumeFilename,
      sizeBytes: rawResumeRes.sizeBytes,
      oversized: rawResumeRes.oversized,
      maxBytes: MAX_COVER_LETTER_ATTACHMENT_BYTES,
      hasProfileData: truth.hasProfileData,
      canGenerate,
      warning: resumeWarning,
    },
    savedDraft: mapSavedRow(savedDraftRes?.data as CoverLetterDraftRow | null),
  };
}

async function runWithIdempotency<T>(params: {
  lockKey: string;
  clientRequestId?: string;
  idemCacheKey: string | null;
  inFlightMap: Map<string, { clientRequestId: string | null; promise: Promise<T> }>;
  recentMap: Map<string, { clientRequestId: string; response: T; expiresAt: number }>;
  inProgressMessage: string;
  inProgressCode: CoverLetterErrorCode;
  execute: () => Promise<T>;
}): Promise<T> {
  const {
    lockKey,
    clientRequestId,
    idemCacheKey,
    inFlightMap,
    recentMap,
    inProgressMessage,
    inProgressCode,
    execute,
  } = params;

  const cached = recentMap.get(lockKey);
  if (
    clientRequestId &&
    cached &&
    cached.clientRequestId === clientRequestId &&
    cached.expiresAt > Date.now()
  ) {
    return cached.response;
  }

  if (clientRequestId && idemCacheKey) {
    const sharedIdem = await cacheGet<T>(idemCacheKey);
    if (sharedIdem) {
      recentMap.set(lockKey, {
        clientRequestId,
        response: sharedIdem,
        expiresAt: Date.now() + 30_000,
      });
      return sharedIdem;
    }
  }

  const existingInFlight = inFlightMap.get(lockKey);
  if (existingInFlight) {
    if (clientRequestId && existingInFlight.clientRequestId === clientRequestId) {
      return existingInFlight.promise;
    }
    throw new CoverLetterError(inProgressMessage, 409, inProgressCode);
  }

  const workPromise = execute().then((res) => {
    if (clientRequestId) {
      recentMap.set(lockKey, {
        clientRequestId,
        response: res,
        expiresAt: Date.now() + 30_000,
      });
    }
    return res;
  });

  inFlightMap.set(lockKey, {
    clientRequestId: clientRequestId ?? null,
    promise: workPromise,
  });

  try {
    return await workPromise;
  } finally {
    inFlightMap.delete(lockKey);
  }
}

interface PreparedGmailExecution {
  db: CoverLetterDbClient;
  connection: EmailConnectionRow;
  built: ReturnType<typeof buildGmailDraftRawMessage>;
  hasAttachment: boolean;
  warnings: string[];
  existingDraft: CoverLetterDraftRow | null;
  executeWithToken: <T>(
    operation: (accessToken: string) => Promise<T>,
    failureFallbackMessage: string,
  ) => Promise<T>;
}

async function prepareGmailExecution(params: {
  ownerId: string;
  jobSlug: string;
  subject: string;
  bodyText: string;
  recipientEmail?: string | null;
  recipientName?: string | null;
  requireScope: (scopes: readonly string[]) => boolean;
  notConnectedMessage: string;
  reconnectMessage: string;
  noCandidateMessage: string;
  missingResumeWarning: string;
  loadExistingDraft: boolean;
  options?: DraftServiceOptions;
}): Promise<PreparedGmailExecution> {
  const {
    ownerId,
    jobSlug,
    subject,
    bodyText,
    recipientEmail,
    recipientName,
    requireScope,
    notConnectedMessage,
    reconnectMessage,
    noCandidateMessage,
    missingResumeWarning,
    loadExistingDraft,
    options,
  } = params;

  const db = await getDb(options?.db);
  const canCacheTokens = !options?.db && !options?.fetchFn;

  const [connection, truth, rawResumeRes, existingDraftRes] = await Promise.all([
    fetchActiveGmailConnection(ownerId, db),
    assembleCandidateTruthContext(ownerId, options?.db),
    resolveCandidateOriginalResume(ownerId, null, {
      db: options?.db,
      includeBytes: true,
    }),
    loadExistingDraft
      ? db
          .from('cover_letter_drafts')
          .select('*')
          .eq('owner_id', ownerId)
          .eq('job_slug', jobSlug)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  if (!connection || connection.status === 'disconnected') {
    throw new CoverLetterError(notConnectedMessage, 403, 'GMAIL_NOT_CONNECTED');
  }

  const scopes = Array.isArray(connection.granted_scopes) ? connection.granted_scopes : [];
  if (connection.status === 'reconnect_required' || !requireScope(scopes)) {
    throw new CoverLetterError(reconnectMessage, 409, 'GMAIL_RECONNECT_REQUIRED');
  }

  const cfg = options?.readEmailConfig
    ? options.readEmailConfig()
    : (await import('../email-confirmations/config')).emailConfig();

  const attachment = rawResumeRes.attachment
    ? {
        ...rawResumeRes.attachment,
        attachmentFilename: sanitizeAttachmentFilename(
          truth.candidateName,
          rawResumeRes.attachment.rawFilename,
        ),
      }
    : null;

  if (!attachment && !truth.hasProfileData) {
    throw new CoverLetterError(noCandidateMessage, 422, 'NO_CANDIDATE_DATA');
  }

  const warnings: string[] = [];
  if (!attachment) {
    warnings.push(rawResumeRes.warning || missingResumeWarning);
  }

  const built = buildGmailDraftRawMessage({
    fromEmail: connection.mailbox_email,
    recipientEmail,
    recipientName,
    subject,
    bodyText,
    attachment,
  });

  const tokenCacheKey = CACHE_KEYS.gmailAccessToken(connection.id);
  const mintFreshAccessToken = async (): Promise<string> => {
    const refreshToken = decryptToken(connection.refresh_token_encrypted, cfg.encryptionKey);
    const fresh = await refreshGmailAccessToken(
      {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        refreshToken,
      },
      options?.fetchFn,
    );
    if (canCacheTokens) {
      cacheSet(
        tokenCacheKey,
        encryptToken(fresh, cfg.encryptionKey),
        GMAIL_ACCESS_TOKEN_TTL_SECONDS,
      );
    }
    return fresh;
  };

  const markReconnectRequired = async (): Promise<never> => {
    await db
      .from('email_connections')
      .update({
        status: 'reconnect_required',
        last_error: reconnectMessage,
      })
      .eq('id', connection.id)
      .eq('owner_id', ownerId);
    await invalidateCacheKey(CACHE_KEYS.coverLetterReadiness(ownerId, jobSlug), options?.db);
    throw new CoverLetterError(reconnectMessage, 409, 'GMAIL_RECONNECT_REQUIRED');
  };

  let accessToken: string | null = null;
  let usedCachedToken = false;
  if (canCacheTokens) {
    const cachedEncToken = await cacheGet<string>(tokenCacheKey);
    if (cachedEncToken) {
      try {
        accessToken = decryptToken(cachedEncToken, cfg.encryptionKey);
        usedCachedToken = true;
      } catch {
        accessToken = null;
      }
    }
  }

  if (!accessToken) {
    try {
      accessToken = await mintFreshAccessToken();
    } catch (error) {
      if (error instanceof GmailDraftApiError && error.insufficientScope) {
        return markReconnectRequired();
      }
      throw new CoverLetterError(
        error instanceof Error ? error.message : 'Unable to authenticate with Gmail.',
        502,
        'PROVIDER_ERROR',
      );
    }
  }

  const executeWithToken = async <T>(
    operation: (token: string) => Promise<T>,
    failureFallbackMessage: string,
  ): Promise<T> => {
    try {
      return await operation(accessToken!);
    } catch (error) {
      if (usedCachedToken && error instanceof GmailDraftApiError && error.status === 401) {
        try {
          await invalidateCacheKey(tokenCacheKey);
          accessToken = await mintFreshAccessToken();
          return await operation(accessToken);
        } catch (retryError) {
          if (retryError instanceof GmailDraftApiError && retryError.insufficientScope) {
            return markReconnectRequired();
          }
          throw new CoverLetterError(
            retryError instanceof Error ? retryError.message : failureFallbackMessage,
            retryError instanceof GmailDraftApiError ? retryError.status : 502,
            'PROVIDER_ERROR',
          );
        }
      }
      if (error instanceof GmailDraftApiError && error.insufficientScope) {
        return markReconnectRequired();
      }
      throw new CoverLetterError(
        error instanceof Error ? error.message : failureFallbackMessage,
        error instanceof GmailDraftApiError ? error.status : 502,
        'PROVIDER_ERROR',
      );
    }
  };

  return {
    db,
    connection,
    built,
    hasAttachment: Boolean(attachment),
    warnings,
    existingDraft: (existingDraftRes?.data as CoverLetterDraftRow | null) ?? null,
    executeWithToken,
  };
}

export async function saveCoverLetterDraft(
  ownerId: string,
  jobSlug: string,
  rawInput: SaveCoverLetterDraftRequest,
  options?: DraftServiceOptions,
): Promise<SaveCoverLetterDraftResponse> {
  const parsed = SaveCoverLetterDraftRequestSchema.parse(rawInput);
  return runWithIdempotency({
    lockKey: `${ownerId}::${jobSlug}`,
    clientRequestId: parsed.clientRequestId,
    idemCacheKey:
      parsed.clientRequestId && !options?.db
        ? CACHE_KEYS.coverLetterSaveIdem(ownerId, jobSlug, parsed.clientRequestId)
        : null,
    inFlightMap: inFlightSaves,
    recentMap: recentSavedResults,
    inProgressMessage: 'A Gmail draft save is already in progress for this job. Please wait a moment.',
    inProgressCode: 'DRAFT_SAVE_IN_PROGRESS',
    execute: () => executeSaveCoverLetterDraft(ownerId, jobSlug, parsed, options),
  });
}

async function executeSaveCoverLetterDraft(
  ownerId: string,
  jobSlug: string,
  parsed: SaveCoverLetterDraftRequest,
  options?: DraftServiceOptions,
): Promise<SaveCoverLetterDraftResponse> {
  const prepared = await prepareGmailExecution({
    ownerId,
    jobSlug,
    subject: parsed.subject,
    bodyText: parsed.coverLetter,
    recipientEmail: parsed.recipientEmail,
    recipientName: parsed.recipientName,
    requireScope: (scopes) => scopes.includes(GMAIL_COMPOSE_SCOPE),
    notConnectedMessage: 'Connect your Gmail account before saving a cover letter draft.',
    reconnectMessage: 'Reconnect Gmail to enable Drafts.',
    noCandidateMessage:
      'Upload a resume or complete your candidate profile before saving a cover letter draft.',
    missingResumeWarning:
      'No original PDF or DOCX resume is attached. Upload your resume or attach it manually in Gmail before sending.',
    loadExistingDraft: true,
    options,
  });

  const { db, connection, built, hasAttachment, warnings, existingDraft, executeWithToken } =
    prepared;

  const { gmailResponse, action } = await executeWithToken(async (token) => {
    if (existingDraft?.gmail_draft_id) {
      try {
        const res = await updateGmailDraft(
          existingDraft.gmail_draft_id,
          token,
          built.rawBase64Url,
          options?.fetchFn,
        );
        return { gmailResponse: res, action: 'updated' as const };
      } catch (err) {
        if (err instanceof GmailDraftApiError && err.notFound) {
          const res = await createGmailDraft(token, built.rawBase64Url, options?.fetchFn);
          return { gmailResponse: res, action: 'recreated' as const };
        }
        throw err;
      }
    }
    const res = await createGmailDraft(token, built.rawBase64Url, options?.fetchFn);
    return { gmailResponse: res, action: 'created' as const };
  }, 'Gmail could not save the draft.');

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
        has_attachment: hasAttachment,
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

  const result: SaveCoverLetterDraftResponse = {
    ok: true,
    action,
    gmailDraftId: gmailResponse.id,
    gmailMessageId,
    gmailDraftUrl,
    mailboxEmail: connection.mailbox_email,
    hasAttachment,
    attachmentFilename: built.attachmentFilename,
    recipientIncluded,
    notes,
    warnings,
  };

  // A saved draft changes what the readiness endpoint reports; also persist distributed idempotency.
  await invalidateCacheKey(CACHE_KEYS.coverLetterReadiness(ownerId, jobSlug), options?.db);
  if (parsed.clientRequestId && !options?.db) {
    cacheSet(
      CACHE_KEYS.coverLetterSaveIdem(ownerId, jobSlug, parsed.clientRequestId),
      result,
      SAVE_IDEMPOTENCY_TTL_SECONDS,
    );
  }

  return result;
}

/**
 * Send the cover letter (and optional resume attachment) directly via Gmail messages.send.
 */
export async function sendCoverLetterEmail(
  ownerId: string,
  jobSlug: string,
  rawInput: SendCoverLetterEmailRequest,
  options?: DraftServiceOptions,
): Promise<SendCoverLetterEmailResponse> {
  const parsed = SendCoverLetterEmailRequestSchema.parse(rawInput);
  return runWithIdempotency({
    lockKey: `${ownerId}::${jobSlug}`,
    clientRequestId: parsed.clientRequestId,
    idemCacheKey:
      parsed.clientRequestId && !options?.db
        ? CACHE_KEYS.coverLetterSendIdem(ownerId, jobSlug, parsed.clientRequestId)
        : null,
    inFlightMap: inFlightSends,
    recentMap: recentSentResults,
    inProgressMessage: 'A Gmail email send is already in progress for this job. Please wait a moment.',
    inProgressCode: 'EMAIL_SEND_IN_PROGRESS',
    execute: () => executeSendCoverLetterEmail(ownerId, jobSlug, parsed, options),
  });
}

async function executeSendCoverLetterEmail(
  ownerId: string,
  jobSlug: string,
  parsed: SendCoverLetterEmailRequest,
  options?: DraftServiceOptions,
): Promise<SendCoverLetterEmailResponse> {
  const prepared = await prepareGmailExecution({
    ownerId,
    jobSlug,
    subject: parsed.subject,
    bodyText: parsed.coverLetter,
    recipientEmail: parsed.recipientEmail,
    recipientName: parsed.recipientName,
    requireScope: hasGmailSendScope,
    notConnectedMessage: 'Connect your Gmail account before sending a cover letter.',
    reconnectMessage: 'Reconnect Gmail to enable sending emails.',
    noCandidateMessage:
      'Upload a resume or complete your candidate profile before sending a cover letter.',
    missingResumeWarning:
      'No original PDF or DOCX resume file was found, so the email was sent without a resume attachment.',
    loadExistingDraft: false,
    options,
  });

  const { connection, built, hasAttachment, warnings, executeWithToken } = prepared;
  const gmailResponse = await executeWithToken(
    (token) => sendGmailMessage(token, built.rawBase64Url, options?.fetchFn),
    'Gmail could not send the email.',
  );

  const result: SendCoverLetterEmailResponse = {
    ok: true,
    gmailMessageId: gmailResponse.id,
    gmailThreadId: gmailResponse.threadId ?? null,
    gmailSentUrl: buildGmailSentWebUrl(gmailResponse.id),
    mailboxEmail: connection.mailbox_email,
    recipientEmail: parsed.recipientEmail,
    hasAttachment,
    attachmentFilename: built.attachmentFilename,
    warnings,
  };

  if (parsed.clientRequestId && !options?.db) {
    cacheSet(
      CACHE_KEYS.coverLetterSendIdem(ownerId, jobSlug, parsed.clientRequestId),
      result,
      SAVE_IDEMPOTENCY_TTL_SECONDS,
    );
  }

  return result;
}
