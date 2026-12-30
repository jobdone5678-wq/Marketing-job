import { decryptToken } from '../email-confirmations/crypto';
import { emailConfig } from '../email-confirmations/config';
import { refreshGmailAccessToken, sendGmailMessage } from '../email-confirmations/gmail';
import { buildGmailDraftRawMessage } from '../email-confirmations/mime';
import { GMAIL_SEND_SCOPE } from '../cover-letters/types';
import { isPushConfigured, sendPush } from '../push/web-push';

/** Shape returned by the `claim_due_rtr_follow_ups` RPC. */
export interface ClaimedFollowUp {
  rtr_id: string;
  candidate_id: string | null;
  owner_user_id: string | null;
  owner_email: string | null;
  candidate_name: string | null;
  company_name: string | null;
  job_title: string | null;
  vendor_name: string | null;
  follow_up_days: number | null;
  expiration_date: string | null;
}

export interface FollowUpDeliveryResult {
  rtrId: string;
  emailSent: boolean;
  pushSent: number;
  pushPruned: number;
  warnings: string[];
}

// Minimal structural type so this module does not depend on a specific Supabase
// client export; the webhook passes the service-role admin client.
interface DbClient {
  from(table: string): any;
}

function appOrigin(): string {
  const raw =
    process.env.APP_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '') ||
    '';
  return raw.replace(/\/+$/, '');
}

function buildFollowUpCopy(row: ClaimedFollowUp) {
  const company = row.company_name || row.vendor_name || 'your client';
  const roleSuffix = row.job_title ? ` — ${row.job_title}` : '';
  const dashboardUrl = `${appOrigin()}/dashboard/rtr`;

  const subject = `Follow up on your RTR with ${company}${roleSuffix}`;
  const pushTitle = `RTR follow-up: ${company}`;
  const pushBody = row.job_title
    ? `Time to follow up on ${row.job_title}${row.vendor_name ? ` via ${row.vendor_name}` : ''}.`
    : `Time to follow up on your agreement${row.vendor_name ? ` via ${row.vendor_name}` : ''}.`;

  const bodyLines = [
    'This is your scheduled reminder to follow up on a Right-to-Represent agreement.',
    '',
    `End client / company: ${row.company_name || '—'}`,
    `Role: ${row.job_title || '—'}`,
    `Vendor / agency: ${row.vendor_name || '—'}`,
    '',
    dashboardUrl ? `Open your RTR dashboard: ${dashboardUrl}` : '',
    '',
    row.follow_up_days
      ? `You set this reminder to repeat every ${row.follow_up_days} day${row.follow_up_days === 1 ? '' : 's'}.`
      : '',
  ].filter((line) => line !== null && line !== undefined);

  return { subject, bodyText: bodyLines.join('\n'), pushTitle, pushBody, dashboardUrl };
}

async function sendReminderEmail(
  db: DbClient,
  ownerId: string,
  recipientEmail: string | null,
  subject: string,
  bodyText: string,
): Promise<{ sent: boolean; warning?: string }> {
  const { data: conn } = await db
    .from('email_connections')
    .select('mailbox_email, refresh_token_encrypted, status, granted_scopes')
    .eq('owner_id', ownerId)
    .eq('provider', 'gmail')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!conn || conn.status === 'disconnected' || conn.status === 'reconnect_required') {
    return { sent: false, warning: 'gmail_not_connected' };
  }

  const scopes: string[] = Array.isArray(conn.granted_scopes) ? conn.granted_scopes : [];
  if (!scopes.includes(GMAIL_SEND_SCOPE)) {
    return { sent: false, warning: 'gmail_send_scope_missing' };
  }

  let cfg: ReturnType<typeof emailConfig>;
  try {
    cfg = emailConfig();
  } catch {
    return { sent: false, warning: 'gmail_not_configured' };
  }

  try {
    const refreshToken = decryptToken(conn.refresh_token_encrypted, cfg.encryptionKey);
    const accessToken = await refreshGmailAccessToken({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      refreshToken,
    });
    const built = buildGmailDraftRawMessage({
      fromEmail: conn.mailbox_email,
      recipientEmail: recipientEmail || conn.mailbox_email,
      recipientName: null,
      subject,
      bodyText,
    });
    await sendGmailMessage(accessToken, built.rawBase64Url);
    return { sent: true };
  } catch (err) {
    return { sent: false, warning: err instanceof Error ? err.message : 'email_send_failed' };
  }
}

async function fanOutPush(
  db: DbClient,
  ownerId: string,
  payload: Record<string, unknown>,
): Promise<{ sent: number; pruned: number; warning?: string }> {
  if (!isPushConfigured()) {
    return { sent: 0, pruned: 0, warning: 'push_not_configured' };
  }

  const { data: subs } = await db
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('user_id', ownerId);

  if (!Array.isArray(subs) || subs.length === 0) {
    return { sent: 0, pruned: 0, warning: 'no_push_subscriptions' };
  }

  let sent = 0;
  let pruned = 0;
  for (const sub of subs) {
    const res = await sendPush(
      { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
      payload,
    );
    if (res.gone) {
      await db.from('push_subscriptions').delete().eq('id', sub.id);
      pruned += 1;
    } else if (res.ok) {
      await db
        .from('push_subscriptions')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', sub.id);
      sent += 1;
    }
  }
  return { sent, pruned };
}

/**
 * Deliver one claimed follow-up over both channels. Never throws: per-channel
 * failures are collected as warnings so one bad channel cannot block the other
 * or the rest of the batch.
 */
export async function deliverFollowUp(
  db: DbClient,
  row: ClaimedFollowUp,
): Promise<FollowUpDeliveryResult> {
  const warnings: string[] = [];
  const result: FollowUpDeliveryResult = {
    rtrId: row.rtr_id,
    emailSent: false,
    pushSent: 0,
    pushPruned: 0,
    warnings,
  };

  if (!row.owner_user_id) {
    warnings.push('no_owner_user');
    return result;
  }

  const copy = buildFollowUpCopy(row);

  const [email, push] = await Promise.all([
    sendReminderEmail(db, row.owner_user_id, row.owner_email, copy.subject, copy.bodyText),
    fanOutPush(db, row.owner_user_id, {
      title: copy.pushTitle,
      body: copy.pushBody,
      url: '/dashboard/rtr',
      tag: `rtr-follow-up-${row.rtr_id}`,
    }),
  ]);

  result.emailSent = email.sent;
  if (email.warning) warnings.push(`email:${email.warning}`);
  result.pushSent = push.sent;
  result.pushPruned = push.pruned;
  if (push.warning) warnings.push(`push:${push.warning}`);

  return result;
}
