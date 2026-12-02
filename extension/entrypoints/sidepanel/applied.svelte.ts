import { browser } from 'wxt/browser';
import {
  collectApplicationAnswers,
  type ApplicationPage,
} from '../../lib/applicationCapture';
import { isNextkinhrOrigin } from '../../lib/nextkinhr';
import type {
  CaptureAppliedJob,
  CaptureDiagnosticEvent,
  RuntimeMessage,
} from '../../lib/protocol';
import type { FormPlan } from './formPlan.svelte';

export interface CurrentTab {
  id: number | null;
  url: string;
}

export interface AppliedJob {
  jobUrl: string;
  title: string;
  company: string;
  eventKey: string;
}

/**
 * Thin UI bridge to the background capture service (`extension/lib/captureService.ts`).
 * The background service worker owns attempt state, metadata preservation, receipt retries,
 * and persistence across closed sidepanel / reloads; this class mirrors status into Svelte UI.
 */
export class AppliedTracker {
  candidate = $state<AppliedJob | null>(null);
  saving = $state(false);
  queue = $state<CaptureAppliedJob[]>([]);
  diagnostics = $state<CaptureDiagnosticEvent[]>([]);
  #syncSeq = 0;

  constructor(
    private readonly form: FormPlan,
    private readonly tab: () => CurrentTab,
    private readonly notify: (text: string) => void
  ) {}

  reset() {
    this.#syncSeq++;
    this.candidate = null;
    this.saving = false;
    this.queue = [];
    this.diagnostics = [];
  }

  asks(autofilling: boolean): boolean {
    return (
      this.candidate !== null &&
      (!this.form.plan?.items.length ||
        this.form.sent ||
        this.form.applicationPages.some((page) => Boolean(page.evidence))) &&
      !autofilling
    );
  }

  tabChanged(_tabId: number | null) {
    this.candidate = null;
    void this.sync();
  }

  async sync(): Promise<void> {
    const seq = ++this.#syncSeq;
    const tabId = this.tab().id;
    try {
      const reply = (await browser.runtime.sendMessage({
        kind: 'CAPTURE_GET_STATE',
        tabId,
      } satisfies RuntimeMessage)) as RuntimeMessage | undefined;
      if (seq !== this.#syncSeq || reply?.kind !== 'CAPTURE_STATE_SNAPSHOT') return;
      this.applySnapshot(reply.snapshot);
      if (reply.snapshot.notices.length) {
        for (const text of reply.snapshot.notices) this.notify(text);
        void browser.runtime.sendMessage({ kind: 'CAPTURE_CONSUME_NOTICES' } satisfies RuntimeMessage).catch(() => {});
      }
    } catch {
      // Extension background restarting or unavailable in isolated view.
    }
  }

  private applySnapshot(snapshot: Extract<RuntimeMessage, { kind: 'CAPTURE_STATE_SNAPSHOT' }>['snapshot']) {
    const pending = snapshot.pendingForTab;
    this.candidate = pending?.needsPrompt
      ? {
          jobUrl: pending.jobUrl,
          title: pending.title,
          company: pending.company,
          eventKey: pending.eventKey,
        }
      : null;
    this.saving = snapshot.saving;
    this.queue = snapshot.queue;
    this.diagnostics = snapshot.diagnostics;
  }

  note() {
    const tab = this.tab();
    if (tab.id === null || isNextkinhrOrigin(tab.url)) return;
    const pages: (ApplicationPage & { frame: number })[] = this.form.applicationPages;
    const top = pages.find((page) => page.frame === 0);
    const receipt = pages.find((page) => Boolean(page.evidence && page.url));
    const page = receipt ?? top ?? pages[0];
    if (page && !page.url.startsWith('chrome:')) {
      const firstUpload = this.form.uploads[0];
      const firstField =
        firstUpload ??
        this.form.formFields[0];
      const formIndex = firstField?.form ?? -1;
      const scoped =
        formIndex >= 0
          ? this.form.formFields.filter((f) => f.form === formIndex)
          : this.form.formFields;
      const manualFields = scoped.filter(
        (f) => !f.invalid && Boolean(f.value.trim()) && !this.form.autofilled.has(f.label.toLowerCase().trim())
      );
      void browser.runtime
        .sendMessage({
          kind: 'APPLICATION_OBSERVATION',
          page,
          form: formIndex,
          hasForm: this.form.formFields.length > 0 || this.form.uploads.length > 0,
          hasApplicationForm:
            this.form.uploads.length > 0 ||
            this.form.formFields.some((f) => f.applicationForm) ||
            this.form.easyApply ||
            this.form.formFilled,
          hasResumeUpload: this.form.uploads.some((u) => u.resume || u.hasFile),
          easyApply: this.form.easyApply,
          sent: this.form.sent,
          answers: collectApplicationAnswers(scoped, true),
          ...(manualFields.length ? { manualFields } : {}),
        } satisfies RuntimeMessage)
        .catch(() => {});
    }
    void this.sync();
  }

  dismiss() {
    const tabId = this.tab().id;
    const candidate = this.candidate;
    if (tabId === null || !candidate || this.saving) return;
    this.candidate = null;
    void browser.runtime
      .sendMessage({
        kind: 'CAPTURE_DISMISS',
        tabId,
        eventKey: candidate.eventKey,
      } satisfies RuntimeMessage)
      .then(() => this.sync())
      .catch(() => {});
  }

  confirm(title: string, company: string) {
    const tabId = this.tab().id;
    const candidate = this.candidate;
    if (tabId === null || !candidate) return;
    this.saving = true;
    void browser.runtime
      .sendMessage({
        kind: 'CAPTURE_CONFIRM',
        tabId,
        eventKey: candidate.eventKey,
        title,
        company,
      } satisfies RuntimeMessage)
      .then(() => this.sync())
      .catch(() => {
        this.saving = false;
      });
  }

  retry(eventKey: string) {
    void browser.runtime
      .sendMessage({ kind: 'CAPTURE_RETRY', eventKey } satisfies RuntimeMessage)
      .then(() => this.sync())
      .catch(() => {});
  }

  authChanged() {
    void browser.runtime
      .sendMessage({ kind: 'CAPTURE_AUTH_CHANGED' } satisfies RuntimeMessage)
      .then(() => this.sync())
      .catch(() => {});
  }
}
