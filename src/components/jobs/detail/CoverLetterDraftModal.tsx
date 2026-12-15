'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  Mail,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  ContactDiscoveryResult,
  CoverLetterDraftReadinessResponse,
  DiscoveredContact,
  SendCoverLetterEmailResponse,
} from '@/lib/cover-letters/types';

interface CoverLetterDraftModalProps {
  isOpen: boolean;
  jobSlug: string;
  jobTitle: string;
  companyName: string;
  companySlug?: string;
  jobUrl?: string;
  applyUrl?: string;
  jobDescription?: string;
  isFreeHireJob?: boolean;
  oauthReturnStatus?: 'connected' | 'connected_readonly' | 'connection_failed' | 'reconnect' | null;
  onClose: () => void;
}

interface PersistedDraftSessionState {
  subject: string;
  coverLetter: string;
  recipientEmail: string;
  recipientName: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function storageKey(jobSlug: string): string {
  return `nextkinhr:cover-letter-draft:${jobSlug}`;
}

function readSessionDraft(jobSlug: string): PersistedDraftSessionState {
  if (typeof window === 'undefined') {
    return { subject: '', coverLetter: '', recipientEmail: '', recipientName: '' };
  }
  try {
    const raw = window.sessionStorage.getItem(storageKey(jobSlug));
    if (!raw) {
      return { subject: '', coverLetter: '', recipientEmail: '', recipientName: '' };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedDraftSessionState>;
    return {
      subject: typeof parsed.subject === 'string' ? parsed.subject : '',
      coverLetter: typeof parsed.coverLetter === 'string' ? parsed.coverLetter : '',
      recipientEmail: typeof parsed.recipientEmail === 'string' ? parsed.recipientEmail : '',
      recipientName: typeof parsed.recipientName === 'string' ? parsed.recipientName : '',
    };
  } catch {
    return { subject: '', coverLetter: '', recipientEmail: '', recipientName: '' };
  }
}

export function CoverLetterDraftModal({
  isOpen,
  jobSlug,
  jobTitle,
  companyName,
  companySlug,
  jobUrl,
  applyUrl,
  jobDescription,
  isFreeHireJob = true,
  oauthReturnStatus,
  onClose,
}: CoverLetterDraftModalProps) {
  const [readiness, setReadiness] = React.useState<CoverLetterDraftReadinessResponse | null>(null);
  const [loadingReadiness, setLoadingReadiness] = React.useState(false);
  const [contactDiscovery, setContactDiscovery] = React.useState<ContactDiscoveryResult | null>(
    null,
  );
  const [loadingContacts, setLoadingContacts] = React.useState(false);
  const [selectedContactEmail, setSelectedContactEmail] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [generationStatus, setGenerationStatus] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [connectingGmail, setConnectingGmail] = React.useState(false);

  const [subject, setSubject] = React.useState(() => readSessionDraft(jobSlug).subject);
  const [coverLetter, setCoverLetter] = React.useState(() => readSessionDraft(jobSlug).coverLetter);
  const [recipientEmail, setRecipientEmail] = React.useState(
    () => readSessionDraft(jobSlug).recipientEmail,
  );
  const [recipientName, setRecipientName] = React.useState(
    () => readSessionDraft(jobSlug).recipientName,
  );

  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [errorCode, setErrorCode] = React.useState<string | null>(null);
  const [providerMode, setProviderMode] = React.useState<string | null>(null);
  const [sentResult, setSentResult] = React.useState<SendCoverLetterEmailResponse | null>(null);

  const sendInFlightRef = React.useRef(false);
  const generateAbortRef = React.useRef<AbortController | null>(null);
  const sentBannerRef = React.useRef<HTMLDivElement>(null);
  const recipientTouchedRef = React.useRef(false);
  const autoAppliedForJobRef = React.useRef<string | null>(null);

  const persistSessionDraft = React.useCallback(
    (next: PersistedDraftSessionState) => {
      try {
        if (!next.subject && !next.coverLetter && !next.recipientEmail && !next.recipientName) {
          window.sessionStorage.removeItem(storageKey(jobSlug));
          return;
        }
        window.sessionStorage.setItem(storageKey(jobSlug), JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
    },
    [jobSlug],
  );

  React.useEffect(() => {
    if (!isOpen) return;
    persistSessionDraft({ subject, coverLetter, recipientEmail, recipientName });
  }, [isOpen, subject, coverLetter, recipientEmail, recipientName, persistSessionDraft]);

  const loadReadiness = React.useCallback(async (): Promise<CoverLetterDraftReadinessResponse | null> => {
    setLoadingReadiness(true);
    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(jobSlug)}/cover-letter-draft`,
        { cache: 'no-store' },
      );
      const data = await response.json();
      if (!response.ok) {
        setErrorMsg(data.error || 'Could not load Gmail and resume status.');
        setErrorCode(data.code || null);
        return null;
      }
      const typed = data as CoverLetterDraftReadinessResponse;
      setReadiness(typed);
      if (typed.savedDraft) {
        setSubject((prev) => prev || typed.savedDraft!.subject || '');
        if (!recipientTouchedRef.current) {
          setRecipientEmail((prev) => prev || typed.savedDraft!.recipientEmail || '');
          setRecipientName((prev) => prev || typed.savedDraft!.recipientName || '');
          if (typed.savedDraft.recipientEmail) {
            setSelectedContactEmail(typed.savedDraft.recipientEmail);
          }
        }
      }
      return typed;
    } catch {
      setErrorMsg('Could not check Gmail and resume readiness. Please retry.');
      return null;
    } finally {
      setLoadingReadiness(false);
    }
  }, [jobSlug]);

  React.useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    let active = true;

    const loadContacts = async (): Promise<ContactDiscoveryResult | null> => {
      setLoadingContacts(true);
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobSlug)}/recruiter-contacts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobTitle,
            companyName: companyName || null,
            companySlug: companySlug || null,
            jobUrl: jobUrl || null,
            applyUrl: applyUrl || null,
            jobDescription: jobDescription || null,
            isFreeHireJob,
          }),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const result = (await res.json()) as ContactDiscoveryResult;
        if (active) {
          setContactDiscovery(result);
        }
        return result;
      } catch {
        // Non-blocking fallback: manual entry remains available
        return null;
      } finally {
        if (active) setLoadingContacts(false);
      }
    };

    void Promise.resolve().then(async () => {
      const [readinessResult, contactsResult] = await Promise.all([
        loadReadiness(),
        loadContacts(),
      ]);
      if (!active) return;

      const savedEmail = readinessResult?.savedDraft?.recipientEmail ?? '';
      const sessionEmail = readSessionDraft(jobSlug).recipientEmail;
      const autoContact = contactsResult?.autoSelectedContact;

      if (
        autoContact &&
        autoAppliedForJobRef.current !== jobSlug &&
        !recipientTouchedRef.current &&
        !savedEmail &&
        !sessionEmail.trim()
      ) {
        autoAppliedForJobRef.current = jobSlug;
        setRecipientEmail((prev) => (prev.trim() ? prev : autoContact.email));
        setRecipientName((prev) => (prev.trim() ? prev : autoContact.name ?? ''));
        setSelectedContactEmail(autoContact.email);
      }
    });

    return () => {
      active = false;
      controller.abort();
      generateAbortRef.current?.abort();
      generateAbortRef.current = null;
    };
  }, [
    isOpen,
    jobSlug,
    jobTitle,
    companyName,
    companySlug,
    jobUrl,
    applyUrl,
    jobDescription,
    isFreeHireJob,
    loadReadiness,
  ]);

  if (!isOpen) return null;

  const trimmedRecipientEmail = recipientEmail.trim();
  const recipientEmailInvalid =
    trimmedRecipientEmail.length > 0 && !EMAIL_PATTERN.test(trimmedRecipientEmail);
  const recipientMissing = trimmedRecipientEmail.length === 0;

  const needsGmailConnect = readiness?.gmail.state === 'disconnected';
  const needsGmailReconnect =
    errorCode === 'GMAIL_RECONNECT_REQUIRED' ||
    readiness?.gmail.state === 'connected_readonly' ||
    readiness?.gmail.state === 'reconnect_required';
  const gmailReady =
    readiness?.gmail.state === 'connected_drafts' && errorCode !== 'GMAIL_RECONNECT_REQUIRED';

  const resumeOversized = Boolean(readiness?.resume.oversized);
  const canGenerate = readiness ? readiness.resume.canGenerate : true;

  const handleConnectGmail = async () => {
    setConnectingGmail(true);
    setErrorMsg(null);
    persistSessionDraft({ subject, coverLetter, recipientEmail, recipientName });
    try {
      const returnTo = `/dashboard/jobs/${encodeURIComponent(jobSlug)}`;
      const response = await fetch('/api/email-connections/gmail/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnTo }),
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

  const handleGenerate = async (regenerate = false) => {
    if (generating) return;
    generateAbortRef.current?.abort();
    const controller = new AbortController();
    generateAbortRef.current = controller;

    setGenerating(true);
    setGenerationStatus('Loading verified profile...');
    setErrorMsg(null);
    setErrorCode(null);
    setSentResult(null);
    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(jobSlug)}/cover-letter-draft/generate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({
            jobTitle,
            companyName: companyName || undefined,
            jobDescription: jobDescription || undefined,
            recipientName: recipientName.trim() || null,
            regenerate,
          }),
          signal: controller.signal,
        },
      );

      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
        const data = await response.json();
        if (!response.ok) {
          setErrorMsg(data.error || 'Failed to generate cover letter.');
          setErrorCode(data.code || null);
          return;
        }
        setSubject(data.subject || '');
        setCoverLetter(data.coverLetter || '');
        setProviderMode(data.providerMode || null);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let receivedTerminal = false;

      const processBlock = (rawBlock: string) => {
        const lines = rawBlock.split(/\r?\n/);
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) return;
        const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        if (eventName === 'status') {
          if (typeof parsed.message === 'string') {
            setGenerationStatus(parsed.message);
          }
        } else if (eventName === 'result') {
          receivedTerminal = true;
          setSubject(typeof parsed.subject === 'string' ? parsed.subject : '');
          setCoverLetter(typeof parsed.coverLetter === 'string' ? parsed.coverLetter : '');
          setProviderMode(typeof parsed.providerMode === 'string' ? parsed.providerMode : null);
        } else if (eventName === 'error') {
          receivedTerminal = true;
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
        for (const block of blocks) {
          processBlock(block);
        }
      }
      if (buffer.trim()) {
        processBlock(buffer);
      }
      if (!receivedTerminal && !controller.signal.aborted) {
        setErrorMsg('Cover letter stream ended unexpectedly. Please try again.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMsg('Network error while generating cover letter. Please try again.');
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
      }
      setGenerating(false);
      setGenerationStatus(null);
    }
  };

  const handleSendEmail = async () => {
    if (sendInFlightRef.current || sending) return;
    if (!subject.trim()) {
      setErrorMsg('Enter an email subject line before sending.');
      return;
    }
    if (coverLetter.trim().length < 20) {
      setErrorMsg('Cover letter text must be at least 20 characters.');
      return;
    }
    if (!trimmedRecipientEmail) {
      setErrorMsg('Enter a recipient email address before sending.');
      return;
    }
    if (recipientEmailInvalid) {
      setErrorMsg('Enter a valid recipient email address.');
      return;
    }

    sendInFlightRef.current = true;
    setSending(true);
    setErrorMsg(null);
    setErrorCode(null);
    const clientRequestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : undefined;

    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(jobSlug)}/cover-letter-draft/send`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subject: subject.trim(),
            coverLetter: coverLetter.trim(),
            jobTitle,
            companyName: companyName || null,
            recipientEmail: trimmedRecipientEmail,
            recipientName: recipientName.trim() || null,
            clientRequestId,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setErrorMsg(data.error || 'Could not send email via Gmail.');
        setErrorCode(data.code || null);
        if (data.code === 'GMAIL_RECONNECT_REQUIRED') {
          void loadReadiness();
        }
        return;
      }
      const typed = data as SendCoverLetterEmailResponse;
      setSentResult(typed);
      void loadReadiness();
      window.setTimeout(() => {
        sentBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 50);
    } catch {
      setErrorMsg('Network error while sending email via Gmail. Please retry.');
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  };

  const handleSelectDiscoveredContact = (contact: DiscoveredContact) => {
    recipientTouchedRef.current = true;
    setRecipientEmail(contact.email);
    setRecipientName(contact.name ?? '');
    setSelectedContactEmail(contact.email);
  };

  const handleClearRecipient = () => {
    recipientTouchedRef.current = true;
    setRecipientEmail('');
    setRecipientName('');
    setSelectedContactEmail(null);
  };

  const handleRecipientEmailChange = (value: string) => {
    recipientTouchedRef.current = true;
    setRecipientEmail(value);
    const normalized = value.trim().toLowerCase();
    const matched = contactDiscovery?.contacts.find(
      (contact) => contact.email.toLowerCase() === normalized,
    );
    setSelectedContactEmail(matched ? matched.email : null);
  };

  const handleRecipientNameChange = (value: string) => {
    recipientTouchedRef.current = true;
    setRecipientName(value);
  };

  const discoveredContacts = contactDiscovery?.contacts ?? [];
  const hasAutoSelectedMatch = Boolean(
    contactDiscovery?.autoSelectedContact &&
      selectedContactEmail &&
      contactDiscovery.autoSelectedContact.email.toLowerCase() ===
        selectedContactEmail.toLowerCase(),
  );

  const isProviderSettingsError =
    errorCode === 'AUTH_FAILED' ||
    errorCode === 'DIRECT_PROVIDER_MODE' ||
    errorCode === 'AI_NOT_CONFIGURED';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cover-letter-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div>
            <h2
              id="cover-letter-modal-title"
              className="flex items-center gap-2 text-base font-bold text-neutral-900 dark:text-neutral-100"
            >
              <Mail className="size-4" />
              <span>Send Cover Letter via Gmail</span>
            </h2>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              {jobTitle}
              {companyName ? ` · ${companyName}` : ''} — Review your cover letter and send it directly from your connected Gmail.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cover letter dialog"
            className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {/* OAuth Redirect Return Banner */}
          {oauthReturnStatus === 'connected' && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>Gmail connected with Send permissions. You can now send your cover letter.</span>
            </div>
          )}
          {oauthReturnStatus === 'connected_readonly' && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" />
                <span>
                  Gmail connected with read-only access. Grant Send permission when reconnecting to send emails.
                </span>
              </div>
              <button
                type="button"
                onClick={handleConnectGmail}
                disabled={connectingGmail}
                className="shrink-0 rounded-lg bg-amber-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
              >
                Reconnect Gmail to enable Sending
              </button>
            </div>
          )}
          {oauthReturnStatus === 'connection_failed' && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
              <AlertCircle className="size-4 shrink-0" />
              <span>Gmail connection did not complete. Re-try connecting Gmail below.</span>
            </div>
          )}

          {/* Readiness Status Cards */}
          {loadingReadiness && !readiness ? (
            <div className="flex items-center gap-2 rounded-xl border border-neutral-200 px-4 py-3 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-300">
              <Loader2 className="size-4 animate-spin" />
              <span>Checking Gmail connection and resume file...</span>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {/* Gmail Status */}
              <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3 text-xs dark:border-neutral-800 dark:bg-neutral-800/40">
                <div className="font-semibold text-neutral-800 dark:text-neutral-200">
                  Gmail Connection
                </div>
                {gmailReady && (
                  <p className="mt-1 flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="size-3.5 shrink-0" />
                    <span className="truncate">
                      Ready ({readiness?.gmail.mailboxEmail || 'Connected'})
                    </span>
                  </p>
                )}
                {needsGmailConnect && (
                  <div className="mt-1.5 space-y-2">
                    <p className="text-neutral-600 dark:text-neutral-400">
                      Gmail is not connected yet. Connect Gmail before sending a cover letter.
                    </p>
                    <button
                      type="button"
                      onClick={handleConnectGmail}
                      disabled={connectingGmail}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-black px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-black"
                    >
                      {connectingGmail && <Loader2 className="size-3 animate-spin" />}
                      <span>Connect Gmail</span>
                    </button>
                  </div>
                )}
                {needsGmailReconnect && (
                  <div className="mt-1.5 space-y-2">
                    <p className="text-amber-800 dark:text-amber-300">
                      {readiness?.gmail.mailboxEmail
                        ? `${readiness.gmail.mailboxEmail} has read-only or expired access.`
                        : 'Your Gmail permission needs an upgrade to send emails.'}
                    </p>
                    <button
                      type="button"
                      onClick={handleConnectGmail}
                      disabled={connectingGmail}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      {connectingGmail && <Loader2 className="size-3 animate-spin" />}
                      <span>Reconnect Gmail to enable Sending</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Resume Attachment Status */}
              <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3 text-xs dark:border-neutral-800 dark:bg-neutral-800/40">
                <div className="font-semibold text-neutral-800 dark:text-neutral-200">
                  Resume Attachment
                </div>
                {readiness?.resume.hasOriginalFile && !resumeOversized && (
                  <p className="mt-1 flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <FileText className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {readiness.resume.filename}
                      {readiness.resume.sizeBytes
                        ? ` (${formatBytes(readiness.resume.sizeBytes)})`
                        : ''}
                    </span>
                  </p>
                )}
                {resumeOversized && (
                  <div className="mt-1.5 space-y-1.5 text-red-700 dark:text-red-300">
                    <p>
                      {readiness?.resume.warning ||
                        'Resume exceeds the 18 MB attachment cap (25 MB Gmail ceiling).'}
                    </p>
                    <Link
                      href="/dashboard/candidates"
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      <Upload className="size-3" />
                      <span>Upload smaller resume</span>
                    </Link>
                  </div>
                )}
                {!readiness?.resume.hasOriginalFile && readiness?.resume.hasProfileData && (
                  <div className="mt-1.5 space-y-1.5 text-amber-800 dark:text-amber-300">
                    <p>
                      No original PDF/DOCX file found. Email will send without an attachment.
                    </p>
                    <Link
                      href="/dashboard/candidates"
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      <Upload className="size-3" />
                      <span>Upload PDF or DOCX resume</span>
                    </Link>
                  </div>
                )}
                {readiness && !canGenerate && !resumeOversized && (
                  <div className="mt-1.5 space-y-1.5 text-red-700 dark:text-red-300">
                    <p>
                      No resume or verified profile data found. Upload a resume or complete your profile first.
                    </p>
                    <Link
                      href="/dashboard/candidates"
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      <Upload className="size-3" />
                      <span>Complete profile or upload resume</span>
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Persisted Draft on Revisit */}
          {readiness?.savedDraft && !sentResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs dark:border-neutral-800 dark:bg-neutral-800/60">
              <div className="text-neutral-700 dark:text-neutral-300">
                <span className="font-semibold">Previous Gmail Draft found</span> (
                {new Date(readiness.savedDraft.updatedAt).toLocaleString()}). Sending here sends a direct email via Gmail.
              </div>
              <a
                href={readiness.savedDraft.gmailDraftUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-neutral-900 underline dark:text-white"
              >
                <span>View Draft</span>
                <ExternalLink className="size-3" />
              </a>
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <div className="space-y-1.5">
                  <p>{errorMsg}</p>
                  {errorCode === 'GMAIL_RECONNECT_REQUIRED' && (
                    <button
                      type="button"
                      onClick={handleConnectGmail}
                      disabled={connectingGmail}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700"
                    >
                      <span>Reconnect Gmail to enable Sending</span>
                    </button>
                  )}
                  {isProviderSettingsError && (
                    <Link
                      href="/dashboard/candidates"
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      <span>Open AI Provider Settings</span>
                    </Link>
                  )}
                  {errorCode === 'NO_CANDIDATE_DATA' && (
                    <Link
                      href="/dashboard/candidates"
                      className="inline-flex items-center gap-1 font-semibold underline"
                    >
                      <span>Upload Resume or Complete Profile</span>
                    </Link>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Generation Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleGenerate(Boolean(coverLetter.trim()))}
                disabled={generating || !canGenerate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-black px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-black dark:hover:bg-neutral-200"
              >
                {generating ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : coverLetter.trim() ? (
                  <RefreshCw className="size-3.5" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                <span>
                  {generating
                    ? generationStatus || 'Generating...'
                    : coverLetter.trim()
                      ? 'Regenerate Cover Letter'
                      : 'Generate Cover Letter'}
                </span>
              </button>
              {providerMode && (
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  AI mode: {providerMode}
                </span>
              )}
            </div>
          </div>

          {/* Editable Subject & Cover Letter */}
          <div className="space-y-3">
            <div>
              <label
                htmlFor="cover-letter-subject"
                className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
              >
                Email Subject
              </label>
              <input
                id="cover-letter-subject"
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={200}
                placeholder={`Application for ${jobTitle}${companyName ? ` at ${companyName}` : ''}`}
                className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
              />
            </div>

            <div>
              <label
                htmlFor="cover-letter-body"
                className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
              >
                Cover Letter Body
              </label>
              <textarea
                id="cover-letter-body"
                rows={10}
                value={coverLetter}
                onChange={(e) => setCoverLetter(e.target.value)}
                placeholder="Click 'Generate Cover Letter' to draft a grounded cover letter from your verified resume and profile, or write/edit your text here."
                className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm leading-relaxed text-neutral-900 focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
              />
            </div>

            {/* Discovered Recruiter Contacts & Recipient Fields */}
            <div className="rounded-xl border border-dashed border-neutral-200 p-3 dark:border-neutral-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                  Recipient Details
                </span>
                <div className="flex items-center gap-2">
                  {(recipientEmail.trim() || recipientName.trim() || selectedContactEmail) && (
                    <button
                      type="button"
                      onClick={handleClearRecipient}
                      className="text-[11px] font-medium text-neutral-600 underline hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
                    >
                      Clear recipient
                    </button>
                  )}
                  <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    Required to send via Gmail
                  </span>
                </div>
              </div>

              {/* Contact Discovery Status & Suggestions */}
              {loadingContacts && (
                <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-[11px] text-neutral-600 dark:bg-neutral-800/70 dark:text-neutral-300">
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>Looking up verified recruiter contacts...</span>
                </div>
              )}

              {!loadingContacts && discoveredContacts.length > 0 && (
                <div className="mt-2.5 space-y-2">
                  <p className="text-[11px] text-neutral-600 dark:text-neutral-400">
                    {hasAutoSelectedMatch
                      ? 'Verified contact pre-selected. You can edit or clear it below.'
                      : discoveredContacts.length === 1
                        ? '1 contact found — click to populate recipient fields:'
                        : `${discoveredContacts.length} contacts found — select one to populate recipient fields:`}
                  </p>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {discoveredContacts.map((contact) => {
                      const isSelected =
                        selectedContactEmail?.toLowerCase() === contact.email.toLowerCase() ||
                        recipientEmail.trim().toLowerCase() === contact.email.toLowerCase();
                      return (
                        <button
                          key={contact.email.toLowerCase()}
                          type="button"
                          onClick={() => handleSelectDiscoveredContact(contact)}
                          aria-pressed={isSelected}
                          className={`flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition ${
                            isSelected
                              ? 'border-emerald-500 bg-emerald-50/80 dark:border-emerald-600 dark:bg-emerald-950/40'
                              : 'border-neutral-200 bg-white hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:hover:border-neutral-600'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1.5">
                            <span className="flex min-w-0 items-center gap-1 truncate text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                              {!contact.name && isSelected && (
                                <UserCheck className="size-3 shrink-0 text-emerald-600" />
                              )}
                              <span className="truncate">{contact.name || contact.email}</span>
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
                                {contact.sourceLabel}
                              </span>
                              {contact.verified && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                                  <BadgeCheck className="size-3" />
                                  <span>Verified</span>
                                </span>
                              )}
                            </div>
                          </div>
                          {contact.role && (
                            <span className="mt-0.5 truncate text-[11px] text-neutral-600 dark:text-neutral-400">
                              {contact.role}
                            </span>
                          )}
                          {contact.name && (
                            <span className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-neutral-700 dark:text-neutral-300">
                              {isSelected && (
                                <UserCheck className="size-3 shrink-0 text-emerald-600" />
                              )}
                              <span className="truncate">{contact.email}</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!loadingContacts && contactDiscovery && discoveredContacts.length === 0 && (
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  No recruiter email found automatically. Enter the recipient email below before
                  sending.
                </p>
              )}

              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="cover-letter-recipient-name"
                    className="block text-[11px] text-neutral-500 dark:text-neutral-400"
                  >
                    Recipient Name (optional greeting)
                  </label>
                  <input
                    id="cover-letter-recipient-name"
                    type="text"
                    value={recipientName}
                    onChange={(e) => handleRecipientNameChange(e.target.value)}
                    maxLength={120}
                    placeholder="e.g. Hiring Manager"
                    className="mt-0.5 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900 focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cover-letter-recipient-email"
                    className="block text-[11px] text-neutral-500 dark:text-neutral-400"
                  >
                    Recipient Email *
                  </label>
                  <input
                    id="cover-letter-recipient-email"
                    type="email"
                    required
                    value={recipientEmail}
                    onChange={(e) => handleRecipientEmailChange(e.target.value)}
                    maxLength={320}
                    placeholder="e.g. hiring@company.com"
                    className="mt-0.5 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs text-neutral-900 focus:border-neutral-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
                  />
                  {recipientEmailInvalid && (
                    <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                      Enter a valid email address.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Sent Email Confirmation */}
          {sentResult && (
            <div
              ref={sentBannerRef}
              className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-100"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    Email sent from {sentResult.mailboxEmail} to {sentResult.recipientEmail}
                  </span>
                </div>
                <a
                  href={sentResult.gmailSentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <span>Open in Gmail Sent</span>
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
              <p className="text-[11px] opacity-85">
                Message ID: <code>{sentResult.gmailMessageId}</code>
                {sentResult.hasAttachment && sentResult.attachmentFilename
                  ? ` · Attached: ${sentResult.attachmentFilename}`
                  : ' · No resume file attached'}
              </p>
              {sentResult.warnings.map((warning, idx) => (
                <p
                  key={idx}
                  className="flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>{warning}</span>
                </p>
              ))}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 px-6 py-3.5 dark:border-neutral-800">
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
            Sends directly from your connected Gmail account to the recipient above.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-neutral-200 px-3.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSendEmail}
              disabled={
                sending ||
                !gmailReady ||
                resumeOversized ||
                !subject.trim() ||
                coverLetter.trim().length < 20 ||
                recipientMissing ||
                recipientEmailInvalid
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-black px-4 py-2 text-xs font-semibold text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-black dark:hover:bg-neutral-200"
            >
              {sending ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
              <span>{sending ? 'Sending Email...' : 'Send Cover Letter'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
