import { createHash, randomBytes } from 'node:crypto';
import { simpleParser } from 'mailparser';
import {
  CoverLetterError,
  MAX_COVER_LETTER_ATTACHMENT_BYTES,
  MAX_GMAIL_ENCODED_MESSAGE_BYTES,
  type OriginalResumeAttachment,
} from '../cover-letters/types';
import type { ReceivedEmail } from './types';

const MAX_IMPORTED_EML_BYTES = 2 * 1024 * 1024;

export async function parseImportedReceipt(raw: Buffer): Promise<ReceivedEmail> {
  if (!raw.length || raw.length > MAX_IMPORTED_EML_BYTES) {
    throw new Error('EML receipt must be smaller than 2 MiB.');
  }
  const parsed = await simpleParser(raw);
  const from = parsed.from?.text?.trim() || '';
  const toValues = (Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : []).flatMap(
    (entry) => entry.value.map((addr) => addr.address).filter((a): a is string => Boolean(a)),
  );
  const subject = (parsed.subject || '').trim();
  const plain = (parsed.text || '').trim();
  const htmlFallback =
    !plain && typeof parsed.html === 'string'
      ? parsed.html
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
          .replace(/<(?:br|\/p|\/div)\b[^>]*>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  const text = (plain || htmlFallback).slice(0, 50_000);
  if (!from && !subject && !text) {
    throw new Error('Unreadable .eml message.');
  }
  const messageId =
    (parsed.messageId || '').trim() || createHash('sha256').update(raw).digest('hex');
  const receivedAt =
    parsed.date && Number.isFinite(parsed.date.getTime())
      ? parsed.date.toISOString()
      : new Date().toISOString();

  return {
    messageId,
    from,
    to: toValues,
    subject,
    text,
    receivedAt,
    source: 'manual_import',
    direction: 'received',
    senderAuthenticated: false,
    senderAllowed: false,
  };
}

export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function encodeRfc2047Word(value: string): string {
  const clean = sanitizeHeaderValue(value);
  if (!clean) return '';
  if (/^[\x20-\x7e]+$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function formatRecipientHeader(
  recipientEmail?: string | null,
  recipientName?: string | null,
): string | null {
  const email = sanitizeHeaderValue(recipientEmail || '');
  if (!email) return null;
  if (/[\s<>]/.test(email) || !email.includes('@')) {
    throw new CoverLetterError('Enter a valid recipient email address.', 400, 'PROVIDER_ERROR');
  }
  const name = sanitizeHeaderValue(recipientName || '').replace(/["\\]/g, '');
  if (!name) return email;
  const encodedName = /^[\x20-\x7e]+$/.test(name) ? `"${name}"` : encodeRfc2047Word(name);
  return `${encodedName} <${email}>`;
}

export function sanitizeAttachmentFilename(
  candidateName: string | null | undefined,
  rawFilename: string,
): string {
  const extMatch = rawFilename.trim().match(/\.(pdf|docx)$/i);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.pdf';

  if (candidateName) {
    const cleanName = sanitizeHeaderValue(candidateName)
      .replace(/[^a-zA-Z0-9._ -]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 64);
    if (cleanName) {
      return `${cleanName}_Resume${ext}`;
    }
  }

  const base = sanitizeHeaderValue(rawFilename)
    .replace(/^.*[/\\]/, '')
    .replace(/\.(pdf|docx)$/i, '')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);

  return `${base || 'Candidate_Resume'}${ext}`;
}

export function wrapBase64(bytes: Buffer): string {
  const b64 = bytes.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export interface BuildGmailDraftMessageInput {
  fromEmail?: string | null;
  recipientEmail?: string | null;
  recipientName?: string | null;
  subject: string;
  bodyText: string;
  attachment?: OriginalResumeAttachment | null;
}

export interface BuiltGmailDraftMessage {
  rawBase64Url: string;
  rawByteLength: number;
  encodedByteLength: number;
  attachmentFilename: string | null;
}

export function buildGmailDraftRawMessage(
  input: BuildGmailDraftMessageInput,
): BuiltGmailDraftMessage {
  const subject = sanitizeHeaderValue(input.subject);
  if (!subject) {
    throw new CoverLetterError('Subject line is required.', 400, 'PROVIDER_ERROR');
  }

  const bodyText = input.bodyText.replace(/\r?\n/g, '\r\n');
  const toHeader = formatRecipientHeader(input.recipientEmail, input.recipientName);
  const fromEmail = sanitizeHeaderValue(input.fromEmail || '');

  const headers: string[] = ['MIME-Version: 1.0'];
  if (fromEmail && fromEmail.includes('@') && !/[\s<>]/.test(fromEmail)) {
    headers.push(`From: ${fromEmail}`);
  }
  if (toHeader) {
    headers.push(`To: ${toHeader}`);
  }
  headers.push(`Subject: ${encodeRfc2047Word(subject)}`);

  let mimeDocument: string;
  let attachmentFilename: string | null = null;

  if (input.attachment) {
    if (input.attachment.bytes.length > MAX_COVER_LETTER_ATTACHMENT_BYTES) {
      throw new CoverLetterError(
        'Your resume file exceeds the 18 MB attachment limit for Gmail drafts. Upload a smaller PDF or DOCX under 18 MB.',
        413,
        'RESUME_TOO_LARGE',
      );
    }

    attachmentFilename = sanitizeHeaderValue(input.attachment.attachmentFilename).replace(
      /["\\;]/g,
      '_',
    );
    const boundary = `nextkinhr_${randomBytes(12).toString('hex')}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);

    const textPart = [
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(bodyText, 'utf8')),
    ].join('\r\n');

    const attachmentPart = [
      `--${boundary}`,
      `Content-Type: ${input.attachment.mimeType}; name="${attachmentFilename}"`,
      `Content-Disposition: attachment; filename="${attachmentFilename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(input.attachment.bytes),
    ].join('\r\n');

    mimeDocument = `${headers.join('\r\n')}\r\n\r\n${textPart}\r\n${attachmentPart}\r\n--${boundary}--\r\n`;
  } else {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: base64');
    mimeDocument = `${headers.join('\r\n')}\r\n\r\n${wrapBase64(Buffer.from(bodyText, 'utf8'))}\r\n`;
  }

  const rawBuffer = Buffer.from(mimeDocument, 'utf8');
  const rawBase64Url = rawBuffer.toString('base64url');
  const encodedByteLength = Buffer.byteLength(rawBase64Url, 'utf8');

  if (rawBuffer.length > MAX_GMAIL_ENCODED_MESSAGE_BYTES) {
    throw new CoverLetterError(
      'The complete email with attachment exceeds Gmail’s 25 MB message limit. Upload a smaller resume file.',
      413,
      'RESUME_TOO_LARGE',
    );
  }

  return {
    rawBase64Url,
    rawByteLength: rawBuffer.length,
    encodedByteLength,
    attachmentFilename,
  };
}
