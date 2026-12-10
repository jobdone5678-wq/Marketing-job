import assert from 'node:assert/strict';
import test from 'node:test';
import { simpleParser } from 'mailparser';
import {
  buildGmailDraftRawMessage,
  formatRecipientHeader,
  sanitizeAttachmentFilename,
  sanitizeHeaderValue,
} from '../src/lib/email-confirmations/mime.ts';
import { MAX_COVER_LETTER_ATTACHMENT_BYTES } from '../src/lib/cover-letters/types.ts';

test('builds RFC 2822 multipart/mixed draft with PDF attachment and empty To omitted', async () => {
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF', 'utf8');
  const built = buildGmailDraftRawMessage({
    fromEmail: 'candidate@gmail.com',
    recipientEmail: null,
    recipientName: null,
    subject: 'Application for Senior Engineer at Acme',
    bodyText: 'Dear Hiring Team,\n\nI am excited to apply for the Senior Engineer role.',
    attachment: {
      documentId: 'doc-1',
      rawFilename: 'my resume (final)!.pdf',
      attachmentFilename: sanitizeAttachmentFilename('Jane Doe', 'my resume (final)!.pdf'),
      mimeType: 'application/pdf',
      bytes: pdfBytes,
      sizeBytes: pdfBytes.length,
    },
  });

  assert.equal(built.attachmentFilename, 'Jane_Doe_Resume.pdf');
  const rawMime = Buffer.from(built.rawBase64Url, 'base64url');
  const parsed = await simpleParser(rawMime);

  assert.equal(parsed.subject, 'Application for Senior Engineer at Acme');
  assert.equal(parsed.to, undefined);
  assert.match(parsed.text || '', /Dear Hiring Team,/);
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].filename, 'Jane_Doe_Resume.pdf');
  assert.equal(parsed.attachments[0].contentType, 'application/pdf');
  assert.deepEqual(parsed.attachments[0].content, pdfBytes);
});

test('builds RFC 2822 draft with DOCX attachment and optional To recipient', async () => {
  const docxBytes = Buffer.from('504b030414000600', 'hex');
  const built = buildGmailDraftRawMessage({
    fromEmail: 'candidate@gmail.com',
    recipientEmail: 'recruiter@acme.com',
    recipientName: 'Alex Rivera',
    subject: 'Application for Staff Engineer — Acme',
    bodyText: 'Hello Alex,\n\nPlease find my resume attached.',
    attachment: {
      documentId: 'doc-2',
      rawFilename: '../../evil/path/cv.docx',
      attachmentFilename: sanitizeAttachmentFilename(null, '../../evil/path/cv.docx'),
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: docxBytes,
      sizeBytes: docxBytes.length,
    },
  });

  assert.equal(built.attachmentFilename, 'cv.docx');
  const parsed = await simpleParser(Buffer.from(built.rawBase64Url, 'base64url'));
  assert.equal(parsed.to?.value[0]?.address, 'recruiter@acme.com');
  assert.equal(parsed.to?.value[0]?.name, 'Alex Rivera');
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].filename, 'cv.docx');
  assert.deepEqual(parsed.attachments[0].content, docxBytes);
});

test('strips CR/LF header injection attempts and rejects oversized attachments > 18 MiB', () => {
  const cleaned = sanitizeHeaderValue('Subject\r\nBcc: attacker@evil.com');
  assert.equal(cleaned.includes('\r'), false);
  assert.equal(cleaned.includes('\n'), false);

  assert.throws(
    () => formatRecipientHeader('bad email@acme.com', 'Alex'),
    /valid recipient email/i,
  );

  const oversizedBytes = Buffer.alloc(MAX_COVER_LETTER_ATTACHMENT_BYTES + 1, 0x25);
  assert.throws(
    () =>
      buildGmailDraftRawMessage({
        subject: 'Application',
        bodyText: 'Body text for testing oversized attachment rejection.',
        attachment: {
          documentId: 'doc-big',
          rawFilename: 'big.pdf',
          attachmentFilename: 'big.pdf',
          mimeType: 'application/pdf',
          bytes: oversizedBytes,
          sizeBytes: oversizedBytes.length,
        },
      }),
    (err) => err?.code === 'RESUME_TOO_LARGE' && err?.status === 413,
  );
});
