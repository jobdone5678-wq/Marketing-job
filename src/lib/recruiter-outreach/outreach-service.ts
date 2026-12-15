import { createHash } from 'node:crypto';
import {
  saveCoverLetterDraft,
  sendCoverLetterEmail,
  type DraftServiceOptions,
} from '../cover-letters/draft-service';
import { decryptToken } from '../email-confirmations/crypto';
import { gmailJson, refreshGmailAccessToken, type GmailMessage } from '../email-confirmations/gmail';
import {
  assertCanAccessContact,
  OutreachAuthorizationError,
} from './access-policy';
import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import type { OutreachDbClient } from './contact-repository';
import type {
  SaveCoverLetterDraftResponse,
  SendCoverLetterEmailResponse,
} from '../cover-letters/types';
import type {
  DiscoverySource,
  LicensePolicy,
  OutreachAccessContext,
  OutreachMessageStatus,
} from './types';

export class OutreachServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'OutreachServiceError';
    this.status = status;
    this.code = code;
  }
}

async function getDb(injectedDb?: OutreachDbClient): Promise<OutreachDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as OutreachDbClient;
}

async function verifyRecipientLicenseAndSuppression(
  ctx: OutreachAccessContext,
  input: {
    recruiterContactId?: string | null;
    recipientEmail?: string | null;
  },
  db: OutreachDbClient,
): Promise<void> {
  if (input.recruiterContactId) {
    const { data: contact } = await db
      .from('recruiter_contacts')
      .select('id, workspace_owner_id, license_policy, discovery_source, email')
      .eq('id', input.recruiterContactId)
      .eq('workspace_owner_id', ctx.userId)
      .maybeSingle();

    if (!contact) {
      throw new OutreachServiceError('Selected recruiter contact was not found.', 404, 'CONTACT_NOT_FOUND');
    }

    assertCanAccessContact(ctx, {
      licensePolicy: contact.license_policy as LicensePolicy | null | undefined,
      discoverySource: contact.discovery_source as DiscoverySource | null | undefined,
    });
  }

  const normalizedEmail = input.recipientEmail?.trim().toLowerCase();
  if (normalizedEmail) {
    // Prevent bypassing Prospeo restrictions by pasting a restricted email manually
    if (!ctx.canAccessProspeo) {
      const { data: restrictedRows } = await db
        .from('recruiter_contacts')
        .select('id, license_policy, discovery_source')
        .eq('workspace_owner_id', ctx.userId)
        .ilike('email', normalizedEmail)
        .limit(5);

      if (Array.isArray(restrictedRows)) {
        for (const r of restrictedRows) {
          assertCanAccessContact(ctx, {
            licensePolicy: r.license_policy as LicensePolicy | null | undefined,
            discoverySource: r.discovery_source as DiscoverySource | null | undefined,
          });
        }
      }
    }

    const { data: suppressed } = await db
      .from('contact_suppression_list')
      .select('id, reason')
      .eq('owner_id', ctx.userId)
      .ilike('email', normalizedEmail)
      .maybeSingle();

    if (suppressed) {
      throw new OutreachServiceError(
        `Recipient ${normalizedEmail} is on your suppression list (${String(suppressed.reason)}).`,
        409,
        'RECIPIENT_SUPPRESSED',
      );
    }
  }
}

export async function saveOutreachDraft(
  ctx: OutreachAccessContext,
  input: {
    jobSlug: string;
    jobTitle: string;
    companyName?: string | null;
    recruiterContactId?: string | null;
    recipientEmail?: string | null;
    recipientName?: string | null;
    subject: string;
    bodyText: string;
    clientRequestId?: string;
  },
  options?: {
    db?: OutreachDbClient;
    draftOptions?: DraftServiceOptions;
    config?: RecruiterOutreachConfig;
  },
): Promise<{
  messageId: string;
  status: OutreachMessageStatus;
  gmailDraft: SaveCoverLetterDraftResponse;
}> {
  const cfg = options?.config ?? getRecruiterOutreachConfig();
  if (!cfg.outreachEnabled) {
    throw new OutreachServiceError('Recruiter outreach is disabled.', 503, 'OUTREACH_DISABLED');
  }

  const db = await getDb(options?.db);
  await verifyRecipientLicenseAndSuppression(
    ctx,
    { recruiterContactId: input.recruiterContactId, recipientEmail: input.recipientEmail },
    db,
  );

  const gmailDraft = await saveCoverLetterDraft(
    ctx.userId,
    input.jobSlug,
    {
      subject: input.subject,
      coverLetter: input.bodyText,
      jobTitle: input.jobTitle,
      companyName: input.companyName ?? null,
      recipientEmail: input.recipientEmail ?? null,
      recipientName: input.recipientName ?? null,
      clientRequestId: input.clientRequestId,
    },
    options?.draftOptions ??
      (options?.db ? { db: options.db as unknown as DraftServiceOptions['db'] } : undefined),
  );

  const { data: jobRow } = await db
    .from('outreach_jobs')
    .select('id')
    .eq('workspace_owner_id', ctx.userId)
    .eq('job_slug', input.jobSlug)
    .maybeSingle();

  const normalizedEmail = input.recipientEmail?.trim().toLowerCase() || null;
  const nowIso = new Date().toISOString();

  // Check if an editable DRAFT row already exists for this owner + job + recipient
  let existingQuery = db
    .from('recruiter_outreach_messages')
    .select('id, status')
    .eq('owner_id', ctx.userId)
    .eq('job_slug', input.jobSlug)
    .in('status', ['NOT_CONTACTED', 'DRAFT', 'READY_TO_SEND', 'FAILED']);

  if (input.recruiterContactId) {
    existingQuery = existingQuery.eq('recruiter_contact_id', input.recruiterContactId);
  } else if (normalizedEmail) {
    existingQuery = existingQuery.ilike('recipient_email', normalizedEmail);
  }

  const { data: existingRows } = await existingQuery.limit(1);
  const existing = Array.isArray(existingRows) ? existingRows[0] : null;

  const nextStatus: OutreachMessageStatus = normalizedEmail ? 'READY_TO_SEND' : 'DRAFT';

  if (existing?.id) {
    await db
      .from('recruiter_outreach_messages')
      .update({
        outreach_job_id: jobRow?.id ?? null,
        recruiter_contact_id: input.recruiterContactId ?? null,
        recipient_email: normalizedEmail,
        recipient_name: input.recipientName ?? null,
        mailbox_email: gmailDraft.mailboxEmail,
        gmail_draft_id: gmailDraft.gmailDraftId,
        gmail_message_id: gmailDraft.gmailMessageId,
        subject: input.subject,
        body_text: input.bodyText,
        has_attachment: gmailDraft.hasAttachment,
        attachment_filename: gmailDraft.attachmentFilename,
        status: nextStatus,
        last_error: null,
        updated_at: nowIso,
      })
      .eq('id', existing.id)
      .eq('owner_id', ctx.userId);

    return { messageId: String(existing.id), status: nextStatus, gmailDraft };
  }

  const { data: inserted, error } = await db
    .from('recruiter_outreach_messages')
    .insert({
      owner_id: ctx.userId,
      outreach_job_id: jobRow?.id ?? null,
      job_slug: input.jobSlug,
      job_title: input.jobTitle,
      company_name: input.companyName ?? null,
      recruiter_contact_id: input.recruiterContactId ?? null,
      recipient_email: normalizedEmail,
      recipient_name: input.recipientName ?? null,
      mailbox_email: gmailDraft.mailboxEmail,
      gmail_draft_id: gmailDraft.gmailDraftId,
      gmail_message_id: gmailDraft.gmailMessageId,
      subject: input.subject,
      body_text: input.bodyText,
      has_attachment: gmailDraft.hasAttachment,
      attachment_filename: gmailDraft.attachmentFilename,
      status: nextStatus,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select('id')
    .single();

  if (error || !inserted) {
    throw new OutreachServiceError('Saved Gmail draft, but could not persist outreach record.', 500, 'DB_ERROR');
  }

  return { messageId: String(inserted.id), status: nextStatus, gmailDraft };
}

export async function sendOutreachEmail(
  ctx: OutreachAccessContext,
  input: {
    jobSlug: string;
    jobTitle: string;
    companyName?: string | null;
    recruiterContactId?: string | null;
    recipientEmail: string;
    recipientName?: string | null;
    subject: string;
    bodyText: string;
    confirmedByUser: boolean;
    idempotencyKey?: string;
  },
  options?: {
    db?: OutreachDbClient;
    draftOptions?: DraftServiceOptions;
    config?: RecruiterOutreachConfig;
  },
): Promise<{
  messageId: string;
  status: OutreachMessageStatus;
  gmailSend: SendCoverLetterEmailResponse;
}> {
  const cfg = options?.config ?? getRecruiterOutreachConfig();
  if (!cfg.outreachEnabled) {
    throw new OutreachServiceError('Recruiter outreach is disabled.', 503, 'OUTREACH_DISABLED');
  }
  if (!input.confirmedByUser) {
    throw new OutreachServiceError(
      'Explicit user review and confirmation are required before sending.',
      400,
      'CONFIRMATION_REQUIRED',
    );
  }

  const db = await getDb(options?.db);
  const normalizedEmail = input.recipientEmail.trim().toLowerCase();

  await verifyRecipientLicenseAndSuppression(
    ctx,
    { recruiterContactId: input.recruiterContactId, recipientEmail: normalizedEmail },
    db,
  );

  const idemKey =
    input.idempotencyKey ||
    createHash('sha256')
      .update(`${ctx.userId}:${input.jobSlug}:${normalizedEmail}:${input.subject}`)
      .digest('hex');

  // 1. Check idempotent replay or already-sent duplicate for same (owner, job, recipient)
  const [{ data: idemMatch }, { data: duplicateSend }] = await Promise.all([
    db
      .from('recruiter_outreach_messages')
      .select('*')
      .eq('owner_id', ctx.userId)
      .eq('idempotency_key', idemKey)
      .maybeSingle(),
    db
      .from('recruiter_outreach_messages')
      .select('id, status, gmail_message_id')
      .eq('owner_id', ctx.userId)
      .eq('job_slug', input.jobSlug)
      .ilike('recipient_email', normalizedEmail)
      .in('status', ['SENDING', 'SENT', 'REPLIED'])
      .limit(1),
  ]);

  if (idemMatch) {
    if (idemMatch.status === 'SENT' || idemMatch.status === 'REPLIED') {
      return {
        messageId: String(idemMatch.id),
        status: String(idemMatch.status) as OutreachMessageStatus,
        gmailSend: {
          ok: true,
          gmailMessageId: String(idemMatch.gmail_message_id || ''),
          gmailThreadId: idemMatch.gmail_thread_id ? String(idemMatch.gmail_thread_id) : null,
          gmailSentUrl: `https://mail.google.com/mail/u/0/#sent/${encodeURIComponent(String(idemMatch.gmail_message_id || ''))}`,
          mailboxEmail: String(idemMatch.mailbox_email || ''),
          recipientEmail: normalizedEmail,
          hasAttachment: Boolean(idemMatch.has_attachment),
          attachmentFilename: idemMatch.attachment_filename ? String(idemMatch.attachment_filename) : null,
          warnings: [],
        },
      };
    }
    if (idemMatch.status === 'SENDING') {
      throw new OutreachServiceError(
        'This outreach email is already being sent.',
        409,
        'EMAIL_SEND_IN_PROGRESS',
      );
    }
  }

  if (Array.isArray(duplicateSend) && duplicateSend.length > 0) {
    const existingSent = duplicateSend[0] as Record<string, unknown>;
    if (existingSent.status === 'SENDING') {
      throw new OutreachServiceError(
        'An email send is already in progress for this contact.',
        409,
        'EMAIL_SEND_IN_PROGRESS',
      );
    }
    throw new OutreachServiceError(
      `An email has already been sent to ${normalizedEmail} for this job.`,
      409,
      'DUPLICATE_OUTREACH_BLOCKED',
    );
  }

  const { data: jobRow } = await db
    .from('outreach_jobs')
    .select('id')
    .eq('workspace_owner_id', ctx.userId)
    .eq('job_slug', input.jobSlug)
    .maybeSingle();

  const nowIso = new Date().toISOString();
  let messageId: string;

  if (idemMatch?.id) {
    messageId = String(idemMatch.id);
    await db
      .from('recruiter_outreach_messages')
      .update({
        status: 'SENDING',
        last_error: null,
        subject: input.subject,
        body_text: input.bodyText,
        updated_at: nowIso,
      })
      .eq('id', messageId)
      .eq('owner_id', ctx.userId);
  } else {
    const { data: lockedRow, error: insertErr } = await db
      .from('recruiter_outreach_messages')
      .insert({
        owner_id: ctx.userId,
        outreach_job_id: jobRow?.id ?? null,
        job_slug: input.jobSlug,
        job_title: input.jobTitle,
        company_name: input.companyName ?? null,
        recruiter_contact_id: input.recruiterContactId ?? null,
        recipient_email: normalizedEmail,
        recipient_name: input.recipientName ?? null,
        subject: input.subject,
        body_text: input.bodyText,
        status: 'SENDING',
        idempotency_key: idemKey,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('id')
      .single();

    if (insertErr || !lockedRow) {
      throw new OutreachServiceError(
        'Could not acquire send lock for this email.',
        409,
        'EMAIL_SEND_IN_PROGRESS',
      );
    }
    messageId = String(lockedRow.id);
  }

  try {
    const gmailSend = await sendCoverLetterEmail(
      ctx.userId,
      input.jobSlug,
      {
        subject: input.subject,
        coverLetter: input.bodyText,
        jobTitle: input.jobTitle,
        companyName: input.companyName ?? null,
        recipientEmail: normalizedEmail,
        recipientName: input.recipientName ?? null,
      },
      options?.draftOptions ??
      (options?.db ? { db: options.db as unknown as DraftServiceOptions['db'] } : undefined),
    );

    const sentAt = new Date().toISOString();
    await db
      .from('recruiter_outreach_messages')
      .update({
        mailbox_email: gmailSend.mailboxEmail,
        gmail_message_id: gmailSend.gmailMessageId,
        gmail_thread_id: gmailSend.gmailThreadId,
        has_attachment: gmailSend.hasAttachment,
        attachment_filename: gmailSend.attachmentFilename,
        status: 'SENT',
        last_error: null,
        sent_at: sentAt,
        updated_at: sentAt,
      })
      .eq('id', messageId)
      .eq('owner_id', ctx.userId);

    return { messageId, status: 'SENT', gmailSend };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to send email via Gmail.';
    await db
      .from('recruiter_outreach_messages')
      .update({
        status: 'FAILED',
        last_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq('id', messageId)
      .eq('owner_id', ctx.userId);

    if (error instanceof OutreachAuthorizationError || error instanceof OutreachServiceError) {
      throw error;
    }
    throw error;
  }
}

export async function addToSuppressionList(
  ownerId: string,
  input: {
    email: string;
    reason: 'unsubscribed' | 'bounced' | 'blocked' | 'manual_opt_out' | 'spam_complaint';
    notes?: string | null;
  },
  injectedDb?: OutreachDbClient,
): Promise<void> {
  const db = await getDb(injectedDb);
  const normalizedEmail = input.email.trim().toLowerCase();
  await db.from('contact_suppression_list').upsert(
    {
      owner_id: ownerId,
      email: normalizedEmail,
      reason: input.reason,
      notes: input.notes ?? null,
    },
    { onConflict: 'owner_id,email' },
  );

  await db
    .from('recruiter_outreach_messages')
    .update({
      status: 'SUPPRESSED',
      last_error: `Suppressed (${input.reason})`,
      updated_at: new Date().toISOString(),
    })
    .eq('owner_id', ownerId)
    .ilike('recipient_email', normalizedEmail)
    .in('status', ['NOT_CONTACTED', 'DRAFT', 'READY_TO_SEND', 'FAILED']);
}

interface GmailThreadResponse {
  id?: string;
  messages?: Array<
    GmailMessage & {
      snippet?: string;
      threadId?: string;
    }
  >;
}

/**
 * Checks Gmail threads for SENT outreach messages to detect replies and bounce notices.
 */
export async function syncOutreachReplies(
  ctx: OutreachAccessContext,
  options?: {
    db?: OutreachDbClient;
    fetchFn?: typeof fetch;
    readEmailConfig?: () => { clientId: string; clientSecret: string; encryptionKey: string };
  },
): Promise<{ checked: number; repliesDetected: number; bouncesDetected: number }> {
  const db = await getDb(options?.db);

  const [{ data: connection }, { data: sentRows }] = await Promise.all([
    db
      .from('email_connections')
      .select('*')
      .eq('owner_id', ctx.userId)
      .eq('provider', 'gmail')
      .eq('status', 'connected')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from('recruiter_outreach_messages')
      .select('id, recipient_email, mailbox_email, gmail_message_id, gmail_thread_id, status')
      .eq('owner_id', ctx.userId)
      .eq('status', 'SENT')
      .not('gmail_thread_id', 'is', null)
      .order('sent_at', { ascending: false })
      .limit(25),
  ]);

  if (!connection || !Array.isArray(sentRows) || sentRows.length === 0) {
    return { checked: 0, repliesDetected: 0, bouncesDetected: 0 };
  }

  const cfg = options?.readEmailConfig
    ? options.readEmailConfig()
    : (await import('../email-confirmations/config')).emailConfig();
  const refreshToken = decryptToken(String(connection.refresh_token_encrypted), cfg.encryptionKey);
  const accessToken = await refreshGmailAccessToken(
    {
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      refreshToken,
    },
    options?.fetchFn,
  );

  const fetchImpl = options?.fetchFn ?? fetch;
  const mailboxLower = String(connection.mailbox_email || '').trim().toLowerCase();
  let repliesDetected = 0;
  let bouncesDetected = 0;

  for (const row of sentRows as Array<Record<string, unknown>>) {
    const threadId = String(row.gmail_thread_id || '');
    if (!threadId) continue;

    let thread: GmailThreadResponse;
    if (options?.fetchFn) {
      const resp = await fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=metadata`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(10_000),
          cache: 'no-store',
        },
      );
      if (!resp.ok) continue;
      thread = (await resp.json()) as GmailThreadResponse;
    } else {
      thread = await gmailJson<GmailThreadResponse>(
        `threads/${encodeURIComponent(threadId)}?format=metadata`,
        accessToken,
      );
    }

    const threadMessages = thread.messages || [];
    for (const msg of threadMessages) {
      if (msg.id === row.gmail_message_id) continue;
      const isSentLabel = Array.isArray(msg.labelIds) && msg.labelIds.includes('SENT');
      if (isSentLabel) continue;

      const headers = msg.payload?.headers || [];
      const fromHeader =
        headers.find((h) => h.name.toLowerCase() === 'from')?.value || '';
      if (mailboxLower && fromHeader.toLowerCase().includes(mailboxLower)) {
        continue;
      }

      const subjectHeader =
        headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '';
      const isBounce =
        /mailer-daemon|postmaster/i.test(fromHeader) ||
        /delivery status notification|undeliverable|address not found/i.test(subjectHeader);

      if (isBounce && row.recipient_email) {
        await addToSuppressionList(
          ctx.userId,
          {
            email: String(row.recipient_email),
            reason: 'bounced',
            notes: `Detected bounce on thread ${threadId}`,
          },
          db,
        );
        await db
          .from('recruiter_outreach_messages')
          .update({
            status: 'SUPPRESSED',
            last_error: 'Recipient address bounced.',
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id)
          .eq('owner_id', ctx.userId);
        bouncesDetected++;
        break;
      }

      const repliedAtMs = Number(msg.internalDate);
      const repliedAtIso =
        Number.isFinite(repliedAtMs) && repliedAtMs > 0
          ? new Date(repliedAtMs).toISOString()
          : new Date().toISOString();

      await db
        .from('recruiter_outreach_messages')
        .update({
          status: 'REPLIED',
          replied_at: repliedAtIso,
          reply_message_id: msg.id,
          reply_snippet: (msg.snippet || subjectHeader || 'Reply received').slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id)
        .eq('owner_id', ctx.userId);
      repliesDetected++;
      break;
    }
  }

  return { checked: sentRows.length, repliesDetected, bouncesDetected };
}
