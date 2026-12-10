import type { ReceivedEmail } from './types';

export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
}
export interface GmailMessage {
  id: string;
  internalDate: string;
  labelIds?: string[];
  payload?: GmailPart;
}
export class MailboxRequestError extends Error {
  status: number;
  constructor(status: number) {
    super(
      status === 401 || status === 403
        ? 'Mailbox access must be reconnected.'
        : 'Mailbox provider could not complete the request.'
    );
    this.status = status;
  }
}

export interface GmailDraftResponse {
  id: string;
  message?: {
    id?: string;
    threadId?: string;
    labelIds?: string[];
  };
}

export class GmailDraftApiError extends Error {
  status: number;
  insufficientScope: boolean;
  notFound: boolean;

  constructor(
    message: string,
    status: number,
    options?: { insufficientScope?: boolean; notFound?: boolean },
  ) {
    super(message);
    this.name = 'GmailDraftApiError';
    this.status = status;
    this.insufficientScope = Boolean(options?.insufficientScope);
    this.notFound = Boolean(options?.notFound);
  }
}

export const GMAIL_DRAFT_REQUEST_TIMEOUT_MS = 10_000;

export async function refreshGmailAccessToken(
  params: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const tokenResponse = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
    }),
    signal: AbortSignal.timeout(GMAIL_DRAFT_REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });

  if (!tokenResponse.ok) {
    const bodyText = await tokenResponse.text().catch(() => '');
    const isAuthFailure =
      tokenResponse.status === 400 ||
      tokenResponse.status === 401 ||
      tokenResponse.status === 403 ||
      /invalid_grant|unauthorized|insufficient/i.test(bodyText);
    throw new GmailDraftApiError(
      isAuthFailure
        ? 'Gmail access expired or lacks Draft permissions. Reconnect Gmail to enable Drafts.'
        : 'Gmail authentication service could not complete the request.',
      isAuthFailure ? 401 : 502,
      { insufficientScope: isAuthFailure },
    );
  }

  const token = (await tokenResponse.json()) as { access_token?: string };
  if (!token.access_token) {
    throw new GmailDraftApiError('Gmail token response did not include an access token.', 502);
  }
  return token.access_token;
}

function isGmailScopeOrAuthError(status: number, bodyText: string): boolean {
  if (status === 401) return true;
  if (status !== 403) return false;
  return (
    /insufficient|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions|forbidden/i.test(bodyText) ||
    !bodyText.trim()
  );
}

async function sendGmailDraftRequest(
  method: 'POST' | 'PUT',
  path: string,
  accessToken: string,
  rawBase64Url: string,
  fetchFn: typeof fetch = fetch,
): Promise<GmailDraftResponse> {
  const response = await fetchFn(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        raw: rawBase64Url,
      },
    }),
    signal: AbortSignal.timeout(GMAIL_DRAFT_REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    if (response.status === 404) {
      throw new GmailDraftApiError('Gmail draft was not found.', 404, { notFound: true });
    }
    if (isGmailScopeOrAuthError(response.status, bodyText)) {
      throw new GmailDraftApiError(
        'Reconnect Gmail to enable Drafts.',
        response.status,
        { insufficientScope: true },
      );
    }
    throw new GmailDraftApiError(
      'Gmail could not save the draft right now. Please retry.',
      response.status >= 500 ? 502 : response.status,
    );
  }

  const payload = (await response.json()) as GmailDraftResponse;
  if (!payload?.id) {
    throw new GmailDraftApiError('Gmail did not return a draft identifier.', 502);
  }
  return payload;
}

export async function createGmailDraft(
  accessToken: string,
  rawBase64Url: string,
  fetchFn: typeof fetch = fetch,
): Promise<GmailDraftResponse> {
  return sendGmailDraftRequest('POST', 'drafts', accessToken, rawBase64Url, fetchFn);
}

export async function updateGmailDraft(
  draftId: string,
  accessToken: string,
  rawBase64Url: string,
  fetchFn: typeof fetch = fetch,
): Promise<GmailDraftResponse> {
  return sendGmailDraftRequest(
    'PUT',
    `drafts/${encodeURIComponent(draftId)}`,
    accessToken,
    rawBase64Url,
    fetchFn,
  );
}

export function buildGmailDraftWebUrl(draftId: string, messageId?: string | null): string {
  const target = (messageId || '').trim();
  if (target) {
    return `https://mail.google.com/mail/u/0/#drafts?compose=${encodeURIComponent(target)}`;
  }
  return `https://mail.google.com/mail/u/0/#drafts/${encodeURIComponent(draftId)}`;
}

export async function gmailJson<T>(path: string, accessToken: string): Promise<T> {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
  });
  if (!response.ok) throw new MailboxRequestError(response.status);
  return (await response.json()) as T;
}

function messageText(part: GmailPart): string {
  if (part.filename) return ''; // Never decode attachments or resumes as receipt evidence.
  if (part.mimeType === 'text/plain' && part.body?.data)
    return Buffer.from(part.body.data, 'base64url').toString('utf8');
  if (part.parts?.length) {
    const plain = part.parts
      .filter((child) => child.mimeType === 'text/plain')
      .map(messageText)
      .join('\n');
    return plain || part.parts.map(messageText).join('\n');
  }
  if (part.mimeType === 'text/html' && part.body?.data) {
    return Buffer.from(part.body.data, 'base64url')
      .toString('utf8')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi, '')
      .replace(/<(?:br|\/p|\/div)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }
  return '';
}

export function gmailMessageToEmail(
  message: GmailMessage,
  allowedDomains: string[]
): ReceivedEmail {
  const headers = message.payload?.headers || [];
  const header = (name: string) =>
    headers.find((value) => value.name.toLowerCase() === name.toLowerCase())?.value || '';
  const from = header('From');
  const sender = from.match(/@([a-z0-9.-]+)>?\s*$/i)?.[1]?.toLowerCase() || '';
  // Use Gmail's own authentication result, not a sender-supplied lower Authentication-Results header.
  const authentication =
    headers
      .filter((value) => value.name.toLowerCase() === 'authentication-results')
      .find((value) => /^mx\.google\.com\s*;/i.test(value.value))?.value || '';
  const authenticated = authentication.split(';').some((value) => {
    if (!/\bdkim=pass\b/i.test(value)) return false;
    const signingIdentity = value.match(/\bheader\.(?:i|d)=([^\s;]+)/i)?.[1]?.toLowerCase();
    const signingDomain = signingIdentity?.split('@').pop();
    return !!sender && signingDomain === sender;
  });
  const date = Number(message.internalDate);
  if (!Number.isFinite(date) || date <= 0) throw new MailboxRequestError(502);
  const to = [header('To'), header('Delivered-To')].flatMap(
    (value) => value.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []
  );
  return {
    messageId: message.id,
    from,
    to,
    subject: header('Subject'),
    text: messageText(message.payload || {}).slice(0, 50000),
    receivedAt: new Date(date).toISOString(),
    source: 'connected_mailbox',
    direction: message.labelIds?.includes('SENT') ? 'sent' : 'received',
    senderAuthenticated: !!sender && authenticated,
    senderAllowed: allowedDomains.some((domain) => sender === domain.toLowerCase()),
  };
}
