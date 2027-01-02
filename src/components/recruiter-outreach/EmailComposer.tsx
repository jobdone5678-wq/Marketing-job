'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileEdit,
  FileText,
  Loader2,
  Mail,
  Send,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CoverLetterDraftReadinessResponse } from '@/lib/cover-letters/types';
import type { OutreachDashboardContactItem } from '@/lib/recruiter-outreach/types';

interface EmailComposerProps {
  isOpen: boolean;
  contact: OutreachDashboardContactItem | null;
  initialAction?: 'compose' | 'generate' | 'draft' | 'send';
  onClose: () => void;
  onSuccess: () => void;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EmailComposer({
  isOpen,
  contact,
  initialAction = 'compose',
  onClose,
  onSuccess,
}: EmailComposerProps) {
  if (!isOpen) return null;
  const instanceKey = contact ? `${contact.associationId}:${initialAction}` : `custom:${initialAction}`;
  return (
    <EmailComposerInner
      key={instanceKey}
      contact={contact}
      initialAction={initialAction}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

function EmailComposerInner({
  contact,
  initialAction = 'compose',
  onClose,
  onSuccess,
}: {
  contact: OutreachDashboardContactItem | null;
  initialAction?: 'compose' | 'generate' | 'draft' | 'send';
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [readiness, setReadiness] = React.useState<CoverLetterDraftReadinessResponse | null>(null);
  const [loadingReadiness, setLoadingReadiness] = React.useState(false);

  const [fallbackJobSlug] = React.useState(() => `outreach-${crypto.randomUUID().slice(0, 8)}`);
  const effectiveJobSlug = contact?.jobSlug || fallbackJobSlug;
  const recruiterContactId =
    contact && !contact.associationId.startsWith('msg:') ? contact.contactId : null;

  const initialRole =
    contact?.jobTitle && contact.jobTitle !== 'Recruiter & Talent Acquisition'
      ? contact.jobTitle
      : 'General Application';
  const [targetRole, setTargetRole] = React.useState(initialRole);
  const [companyName, setCompanyName] = React.useState(() => contact?.companyName || '');

  const [subject, setSubject] = React.useState(
    () =>
      contact?.subject ||
      `Application for ${initialRole}${contact?.companyName ? ` at ${contact.companyName}` : ''}`,
  );
  const [bodyText, setBodyText] = React.useState(() => contact?.bodyText || '');
  const [recipientEmail, setRecipientEmail] = React.useState(() => contact?.email || '');
  const [recipientName, setRecipientName] = React.useState(() => contact?.recruiterName || '');

  const [attachmentConfirmed, setAttachmentConfirmed] = React.useState(true);
  const [sendConfirmed, setSendConfirmed] = React.useState(false);

  const [generating, setGenerating] = React.useState(false);
  const [generationStatus, setGenerationStatus] = React.useState<string | null>(null);
  const [savingDraft, setSavingDraft] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [connectingGmail, setConnectingGmail] = React.useState(false);

  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [errorCode, setErrorCode] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);
  const [sentUrl, setSentUrl] = React.useState<string | null>(null);
  const [draftUrl, setDraftUrl] = React.useState<string | null>(null);

  const autoTriggeredRef = React.useRef<string | null>(null);

  const loadReadiness = React.useCallback(async (jobSlug: string) => {
    setLoadingReadiness(true);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobSlug)}/cover-letter-draft`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (res.ok) {
        setReadiness(data as CoverLetterDraftReadinessResponse);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingReadiness(false);
    }
  }, []);

  const handleGenerateCoverLetter = React.useCallback(async () => {
    if (generating) return;
    setGenerating(true);
    setGenerationStatus('Loading verified profile...');
    setErrorMsg(null);
    setErrorCode(null);

    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(effectiveJobSlug)}/cover-letter-draft/generate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({
            jobTitle: targetRole.trim() || 'General Application',
            companyName: companyName.trim() || undefined,
            recipientName: recipientName.trim() || contact?.recruiterName || null,
            regenerate: Boolean(bodyText.trim()),
          }),
        },
      );

      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
        const data = await response.json();
        if (!response.ok) {
          setErrorMsg(data.error || 'Failed to generate cover letter.');
          setErrorCode(typeof data.code === 'string' ? data.code : null);
          return;
        }
        setSubject(data.subject || '');
        setBodyText(data.coverLetter || '');
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const processBlock = (rawBlock: string) => {
        const lines = rawBlock.split(/\r?\n/);
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) return;
        const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        if (eventName === 'status' && typeof parsed.message === 'string') {
          setGenerationStatus(parsed.message);
        } else if (eventName === 'result') {
          if (typeof parsed.subject === 'string') setSubject(parsed.subject);
          if (typeof parsed.coverLetter === 'string') setBodyText(parsed.coverLetter);
        } else if (eventName === 'error') {
          setErrorMsg(
            typeof parsed.error === 'string' ? parsed.error : 'Failed to generate cover letter.',
          );
          setErrorCode(typeof parsed.code === 'string' ? parsed.code : null);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const block of blocks) processBlock(block);
      }
      if (buffer.trim()) processBlock(buffer);
    } catch {
      setErrorMsg('Network error while generating cover letter.');
    } finally {
      setGenerating(false);
      setGenerationStatus(null);
    }
  }, [effectiveJobSlug, targetRole, companyName, contact, generating, recipientName, bodyText]);

  React.useEffect(() => {
    void Promise.resolve().then(() => loadReadiness(effectiveJobSlug));
  }, [effectiveJobSlug, loadReadiness]);

  React.useEffect(() => {
    if (initialAction !== 'generate' || contact?.bodyText) return;
    const key = `${contact?.associationId ?? 'custom'}:${initialAction}`;
    if (autoTriggeredRef.current === key) return;
    autoTriggeredRef.current = key;
    void Promise.resolve().then(() => handleGenerateCoverLetter());
  }, [contact, initialAction, handleGenerateCoverLetter]);

  const gmailReady = readiness?.gmail.state === 'connected_drafts';
  const needsGmailConnect = readiness?.gmail.state === 'disconnected';
  const needsGmailReconnect =
    readiness?.gmail.state === 'connected_readonly' ||
    readiness?.gmail.state === 'reconnect_required';
  const resumeOversized = Boolean(readiness?.resume.oversized);

  const handleConnectGmail = async () => {
    setConnectingGmail(true);
    setErrorMsg(null);
    try {
      const response = await fetch('/api/email-connections/gmail/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnTo: '/dashboard/recruiter-outreach' }),
      });
      const data = await response.json();
      if (!response.ok || !data.url) {
        throw new Error(data.error || 'Could not start Gmail authorization.');
      }
      window.location.href = data.url;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not start Gmail authorization.');
      setConnectingGmail(false);
    }
  };

  const handleSaveDraft = async () => {
    if (savingDraft) return;
    setSavingDraft(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const response = await fetch('/api/recruiter-outreach/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobSlug: effectiveJobSlug,
          jobTitle: targetRole.trim() || 'General Application',
          companyName: companyName.trim() || null,
          recruiterContactId,
          recipientEmail: recipientEmail.trim() || null,
          recipientName: recipientName.trim() || null,
          subject: subject.trim(),
          bodyText: bodyText.trim(),
          clientRequestId: crypto.randomUUID(),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMsg(data.error || 'Failed to save Gmail draft.');
        return;
      }
      setDraftUrl(data.gmailDraft?.gmailDraftUrl || null);
      setSuccessMsg('Gmail draft saved with your resume status.');
      onSuccess();
    } catch {
      setErrorMsg('Network error while saving Gmail draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSend = async () => {
    if (sending || !sendConfirmed) return;
    setSending(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const response = await fetch('/api/recruiter-outreach/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobSlug: effectiveJobSlug,
          jobTitle: targetRole.trim() || 'General Application',
          companyName: companyName.trim() || null,
          recruiterContactId,
          recipientEmail: recipientEmail.trim(),
          recipientName: recipientName.trim() || null,
          subject: subject.trim(),
          bodyText: bodyText.trim(),
          confirmedByUser: true,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMsg(data.error || 'Failed to send email via Gmail.');
        return;
      }
      setSentUrl(data.gmailSend?.gmailSentUrl || null);
      setSuccessMsg(`Email sent from ${data.gmailSend?.mailboxEmail} to ${recipientEmail.trim()}.`);
      onSuccess();
    } catch {
      setErrorMsg('Network error while sending email.');
    } finally {
      setSending(false);
    }
  };

  const canSendNow =
    !sending &&
    gmailReady &&
    !resumeOversized &&
    (!readiness?.resume.hasOriginalFile || attachmentConfirmed) &&
    sendConfirmed &&
    subject.trim().length > 0 &&
    bodyText.trim().length >= 20 &&
    recipientEmail.trim().includes('@');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="outreach-composer-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="border-border bg-card flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-[18px] border shadow-2xl">
        <div className="border-border/70 flex items-start justify-between border-b px-6 py-4">
          <div>
            <h2 id="outreach-composer-title" className="text-foreground flex items-center gap-2 text-[16px] font-semibold">
              <Mail className="size-4" />
              <span>Draft &amp; Send Cover Letter via Gmail</span>
            </h2>
            <p className="text-muted-foreground mt-0.5 text-[12px]">
              {targetRole || 'General Application'}
              {companyName ? ` · ${companyName}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close email composer"
            className="text-muted-foreground hover:bg-accent rounded-md p-1"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {/* Gmail & Resume Readiness */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="border-border/70 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
              <div className="font-medium text-foreground">Connected Gmail Account</div>
              {loadingReadiness && !readiness && (
                <p className="text-muted-foreground mt-1 flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin" /> Checking Gmail...
                </p>
              )}
              {gmailReady && (
                <p className="mt-1 flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="size-3.5 shrink-0" />
                  <span className="truncate">{readiness?.gmail.mailboxEmail}</span>
                </p>
              )}
              {(needsGmailConnect || needsGmailReconnect) && (
                <div className="mt-1.5 space-y-2">
                  <p className="text-amber-700 dark:text-amber-300">
                    {needsGmailConnect
                      ? 'Connect your Gmail account to save drafts and send.'
                      : 'Gmail send permission is required.'}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={connectingGmail}
                    onClick={handleConnectGmail}
                    className="h-7 rounded-[8px] px-2.5 text-[11px]"
                  >
                    {connectingGmail ? 'Redirecting...' : needsGmailConnect ? 'Connect Gmail' : 'Reconnect Gmail'}
                  </Button>
                </div>
              )}
            </div>

            <div className="border-border/70 bg-muted/20 rounded-[12px] border p-3 text-[12px]">
              <div className="font-medium text-foreground">Resume Attachment</div>
              {readiness?.resume.hasOriginalFile && !resumeOversized ? (
                <div className="mt-1 space-y-1.5">
                  <p className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <FileText className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {readiness.resume.filename}
                      {readiness.resume.sizeBytes ? ` (${formatBytes(readiness.resume.sizeBytes)})` : ''}
                    </span>
                  </p>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={attachmentConfirmed}
                      onChange={(e) => setAttachmentConfirmed(e.target.checked)}
                    />
                    <span>Confirm attaching this resume file</span>
                  </label>
                </div>
              ) : (
                <div className="mt-1 space-y-1 text-amber-700 dark:text-amber-300">
                  <p>{readiness?.resume.warning || 'No PDF/DOCX resume uploaded.'}</p>
                  <Link href="/dashboard/candidates" className="inline-flex items-center gap-1 underline">
                    <Upload className="size-3" />
                    <span>Upload Resume</span>
                  </Link>
                </div>
              )}
            </div>
          </div>

          {errorMsg && (
            <div role="alert" className="border-destructive/30 bg-destructive/10 text-destructive flex items-start gap-2 rounded-[12px] border p-3 text-[12px]">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <div className="flex flex-col gap-1.5">
                <span>{errorMsg}</span>
                {errorCode &&
                  [
                    'MODEL_NOT_FOUND',
                    'PAYMENT_REQUIRED',
                    'AUTH_FAILED',
                    'DIRECT_PROVIDER_MODE',
                    'AI_CONFIG_MISMATCH',
                    'AI_NOT_CONFIGURED',
                  ].includes(errorCode) && (
                    <Link
                      href="/dashboard/profile?tab=ai"
                      className="inline-flex w-fit items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
                    >
                      Open AI Provider Settings
                      <ExternalLink className="size-3" />
                    </Link>
                  )}
              </div>
            </div>
          )}

          {successMsg && (
            <div className="border-emerald-500/30 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border p-3 text-[12px] text-emerald-800 dark:text-emerald-200">
              <span>{successMsg}</span>
              <div className="flex items-center gap-2">
                {draftUrl && (
                  <a href={draftUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold underline">
                    Open Draft <ExternalLink className="size-3" />
                  </a>
                )}
                {sentUrl && (
                  <a href={sentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold underline">
                    View Sent Email <ExternalLink className="size-3" />
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Recipient & Target Role Fields */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="composer-recipient-name" className="text-muted-foreground block text-[11px] font-medium">
                Recipient Name
              </label>
              <input
                id="composer-recipient-name"
                type="text"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="e.g. Hiring Manager"
                className="border-input bg-background mt-1 h-9 w-full rounded-[10px] border px-3 text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="composer-recipient-email" className="text-muted-foreground block text-[11px] font-medium">
                Recipient Email *
              </label>
              <input
                id="composer-recipient-email"
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="e.g. recruiter@company.com"
                className="border-input bg-background mt-1 h-9 w-full rounded-[10px] border px-3 font-mono text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="composer-target-role" className="text-muted-foreground block text-[11px] font-medium">
                Target Role / Position
              </label>
              <input
                id="composer-target-role"
                type="text"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                placeholder="e.g. Software Engineer or General Application"
                className="border-input bg-background mt-1 h-9 w-full rounded-[10px] border px-3 text-[13px]"
              />
            </div>
            <div>
              <label htmlFor="composer-company-name" className="text-muted-foreground block text-[11px] font-medium">
                Company Name
              </label>
              <input
                id="composer-company-name"
                type="text"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="e.g. Acme Corp"
                className="border-input bg-background mt-1 h-9 w-full rounded-[10px] border px-3 text-[13px]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={generating || readiness?.resume.canGenerate === false}
              onClick={handleGenerateCoverLetter}
              className="h-8 rounded-[10px] px-3 text-[12px]"
            >
              {generating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}
              <span>
                {generating ? generationStatus || 'Generating...' : bodyText.trim() ? 'Regenerate AI Cover Letter' : 'Generate AI Cover Letter'}
              </span>
            </Button>
          </div>

          <div>
            <label htmlFor="composer-subject" className="text-muted-foreground block text-[11px] font-medium">
              Email Subject *
            </label>
            <input
              id="composer-subject"
              type="text"
              maxLength={200}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="border-input bg-background mt-1 h-9 w-full rounded-[10px] border px-3 text-[13px]"
            />
          </div>

          <div>
            <label htmlFor="composer-body" className="text-muted-foreground block text-[11px] font-medium">
              Email Body (Cover Letter) *
            </label>
            <textarea
              id="composer-body"
              rows={9}
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              placeholder="Generate a grounded AI cover letter or compose your personalized application message..."
              className="border-input bg-background mt-1 w-full rounded-[10px] border p-3 text-[13px] leading-relaxed"
            />
          </div>

          <label className="border-border/70 bg-muted/20 flex items-start gap-2.5 rounded-[12px] border p-3 text-[12px]">
            <input
              type="checkbox"
              checked={sendConfirmed}
              onChange={(e) => setSendConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-foreground">
              I have reviewed the recipient address, email content, and resume attachment and confirm sending this individual email from my connected Gmail account.
            </span>
          </label>
        </div>

        <div className="border-border/70 flex flex-wrap items-center justify-between gap-2 border-t px-6 py-3.5">
          <Button type="button" variant="outline" onClick={onClose} className="h-9 rounded-[10px] px-4 text-[13px]">
            Close
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={savingDraft || !gmailReady || !subject.trim() || bodyText.trim().length < 20}
              onClick={handleSaveDraft}
              className="h-9 rounded-[10px] px-4 text-[13px]"
            >
              {savingDraft ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <FileEdit className="mr-1.5 size-3.5" />}
              Save Gmail Draft
            </Button>
            <Button
              type="button"
              disabled={!canSendNow}
              onClick={handleSend}
              className="h-9 rounded-[10px] px-4 text-[13px]"
            >
              {sending ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Send className="mr-1.5 size-3.5" />}
              {sending ? 'Sending...' : 'Send Cover Letter'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
