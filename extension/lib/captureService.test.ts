import { describe, expect, it, vi } from 'vitest';
import type { ApplicationReceipt } from './applicationCapture';
import type { AnswerOffer } from './answerOffer';
import {
  BackgroundCaptureService,
  type CaptureStorage,
} from './captureService';
import type { FramedField } from './protocol';

function createMemoryStorage(): CaptureStorage & { dump(): Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    async get(key: string) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        data[k] = structuredClone(v);
      }
    },
    dump() {
      return data;
    },
  };
}

function createHarness(options: {
  accountId?: string;
  token?: string | null;
  saveImpl?: (receipt: ApplicationReceipt, token: string) => Promise<{ success?: boolean; duplicate?: boolean }>;
  saveManualOffers?: (offers: AnswerOffer[], token: string) => Promise<void>;
  storage?: CaptureStorage;
  nowMs?: () => number;
} = {}) {
  const storage = options.storage ?? createMemoryStorage();
  let currentToken: string | null = options.token === undefined ? 'tok_test_1234567890abcdef' : options.token;
  let currentAccountId = options.accountId ?? 'user-1';
  let time = 1_700_000_000_000;
  let seq = 1;
  const scheduled: number[] = [];
  const sent: ApplicationReceipt[] = [];
  const learned: AnswerOffer[][] = [];
  const changes: Array<number | null | undefined> = [];

  const service = new BackgroundCaptureService({
    origin: 'https://www.nextkinhr.com',
    storage,
    scheduleRetry: (delayMs) => {
      scheduled.push(delayMs);
    },
    clearRetrySchedule: () => {},
    getToken: async () => currentToken,
    fetchMe: async (token) => (token ? { id: currentAccountId, email: `${currentAccountId}@example.test` } : null),
    getSessionProfile: async () => ({
      meta: { candidateId: '5d494d0a-4073-4259-b0ee-a7d730782660', profileRevision: 3 },
    }),
    saveReceipt: async (receipt, token) => {
      sent.push(structuredClone(receipt));
      if (options.saveImpl) return options.saveImpl(receipt, token);
      return { success: true, duplicate: false };
    },
    saveManualOffers: async (offers, token) => {
      learned.push(structuredClone(offers));
      await options.saveManualOffers?.(offers, token);
    },
    onStateChange: (tabId) => changes.push(tabId),
    now: options.nowMs ?? (() => time),
    uuid: () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
  });

  return {
    service,
    storage,
    sent,
    learned,
    scheduled,
    changes,
    setToken(next: string | null, accountId = currentAccountId) {
      currentToken = next;
      currentAccountId = accountId;
    },
    advance(ms: number) {
      time += ms;
    },
  };
}

describe('BackgroundCaptureService', () => {
  it('does not resave an earlier confirmation after another job was saved in the tab', async () => {
    const h = createHarness();
    const confirmation = (id: string) => ({
      page: {
        url: `https://jobs.example.test/acme/jobs/${id}/confirmation`,
        jobUrl: `https://jobs.example.test/acme/jobs/${id}/confirmation`,
        jobTitle: 'Software Engineer',
        companyName: 'Acme',
        evidence: 'Thank you for applying',
      },
      form: -1,
      hasForm: false,
      hasApplicationForm: false,
      hasResumeUpload: false,
      easyApply: false,
      sent: false,
      answers: [],
    });
    await h.service.handleObservation(1, 0, confirmation('111'));
    await h.service.handleObservation(1, 0, confirmation('222'));
    await h.service.handleObservation(1, 0, confirmation('111'));
    expect(h.sent).toHaveLength(2);
  });

  it('saves a confirmation page once however often it reports itself', async () => {
    const h = createHarness();
    const observation = {
      page: {
        url: 'https://jobs.example.test/acme/jobs/12345/confirmation',
        jobUrl: 'https://jobs.example.test/acme/jobs/12345/confirmation',
        jobTitle: 'Software Engineer',
        companyName: 'Acme',
        evidence: 'Thank you for applying',
      },
      form: -1,
      hasForm: false,
      hasApplicationForm: false,
      hasResumeUpload: false,
      easyApply: false,
      sent: false,
      answers: [],
    };
    await h.service.handleObservation(1, 0, observation);
    await h.service.handleObservation(1, 0, observation);
    await h.service.handleObservation(1, 0, observation);
    expect(h.sent).toHaveLength(1);
  });

  it('captures manual non-autofill applications with closed sidepanel and preserves job metadata when thank-you page omits it', async () => {
    const h = createHarness();
    const jobUrl = 'https://careers.microsoft.com/jobs/12345';

    // 1. User opens job & fills manually (no autofill, sidepanel closed)
    await h.service.handleObservation(7, 0, {
      page: {
        url: jobUrl,
        jobUrl,
        jobTitle: 'Senior Software Engineer',
        companyName: 'Microsoft',
        jobLocation: 'Redmond, WA',
        employmentType: 'Full-time',
        portalSource: 'External',
        isJobPosting: true,
      },
      form: 0,
      hasForm: true,
      hasApplicationForm: true,
      hasResumeUpload: true,
      easyApply: false,
      sent: false,
      answers: [{ key: 'why_microsoft', label: 'Why Microsoft?', value: 'Scale systems' }],
      manualFields: [
        {
          frame: 0,
          form: 0,
          index: 0,
          tag: 'textarea',
          type: 'textarea',
          label: 'Why Microsoft?',
          name: 'why_microsoft',
          required: true,
          value: 'Scale systems',
          userEdited: true,
          combo: false,
        } satisfies FramedField,
      ],
    });

    // 2. Submit observed before redirect
    await h.service.handleSubmitting(7, 0, {
      form: 0,
      page: { url: jobUrl, jobUrl, portalSource: 'External' },
      answers: [{ key: 'why_microsoft', label: 'Why Microsoft?', value: 'Scale systems' }],
    });

    // 3. Confirmation page drops title and company completely!
    await h.service.handleObservation(7, 0, {
      page: {
        url: 'https://careers.microsoft.com/application/thank-you',
        jobUrl: 'https://careers.microsoft.com/',
        evidence: 'Thank you for applying',
        portalSource: 'External',
      },
      form: -1,
      hasForm: false,
      hasApplicationForm: false,
      hasResumeUpload: false,
      easyApply: false,
      sent: false,
      answers: [],
    });

    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      jobTitle: 'Senior Software Engineer',
      companyName: 'Microsoft',
      jobUrl,
      confirmationUrl: 'https://careers.microsoft.com/application/thank-you',
      manualAttestation: false,
      evidence: 'Thank you for applying',
    });

    // Manual answer learned automatically after DB commit
    expect(h.learned).toHaveLength(1);
    const firstOffer = h.learned[0]?.[0];
    expect(firstOffer).toMatchObject({
      question: 'Why Microsoft?',
      answer: 'Scale systems',
    });
    expect(firstOffer?.target).toBeUndefined();

    const snap = await h.service.getSnapshot(7);
    expect(snap.queue[0]?.state).toBe('DATABASE_COMMITTED');
    expect(snap.diagnostics.some((d) => d.stage === 'DATABASE_TRANSACTION_COMMITTED')).toBe(true);
    // Diagnostics never leak raw answer values or tokens
    expect(JSON.stringify(snap.diagnostics)).not.toContain('tok_test');
    expect(JSON.stringify(snap.diagnostics)).not.toContain('Scale systems');
  });

  it('persists receipt across transient 5xx failure and service worker restart, retrying with the same eventKey', async () => {
    let calls = 0;
    const storage = createMemoryStorage();
    let now = 1_700_000_000_000;
    const h1 = createHarness({
      storage,
      nowMs: () => now,
      saveImpl: async () => {
        calls++;
        if (calls === 1) throw new Error('HTTP 503');
        return { success: true, duplicate: false };
      },
    });

    const jobUrl = 'https://boards.greenhouse.io/stripe/jobs/999';
    await h1.service.handleObservation(12, 0, {
      page: {
        url: 'https://boards.greenhouse.io/stripe/confirmation',
        jobUrl,
        jobTitle: 'Staff Engineer',
        companyName: 'Stripe',
        evidence: 'Thank you for applying',
        isJobPosting: true,
      },
      form: -1,
      hasForm: false,
      hasApplicationForm: false,
      hasResumeUpload: false,
      easyApply: false,
      sent: false,
      answers: [],
    });

    expect(calls).toBe(1);
    expect(h1.scheduled[0]).toBe(15_000);
    const snapBeforeRestart = await h1.service.getSnapshot(12);
    expect(snapBeforeRestart.queue[0]?.state).toBe('RETRY_PENDING');
    const originalEventKey = snapBeforeRestart.queue[0]?.eventKey;
    expect(originalEventKey).toBeTruthy();

    // Simulate service worker termination & fresh startup from same persisted storage after backoff delay
    now += 20_000;
    const h2 = createHarness({
      storage,
      nowMs: () => now,
      saveImpl: async () => {
        calls++;
        return { success: true, duplicate: false };
      },
    });

    await h2.service.flushQueue(false);
    expect(h2.sent).toHaveLength(1);
    expect(h2.sent[0]?.eventKey).toBe(originalEventKey);
    expect(h2.sent[0]?.attempt).toBe(2);

    const snapAfter = await h2.service.getSnapshot(12);
    expect(snapAfter.queue[0]?.state).toBe('DATABASE_COMMITTED');
  });

  it('handles HTTP 422 by preserving original metadata and prompting manual attestation, and isolates accounts', async () => {
    const storage = createMemoryStorage();
    const saveMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('Could not match (HTTP 422)'))
      .mockResolvedValueOnce({ success: true, duplicate: false });

    const h = createHarness({
      storage,
      accountId: 'cand-a',
      saveImpl: saveMock,
    });

    await h.service.handleObservation(3, 0, {
      page: {
        url: 'https://jobs.ashbyhq.com/openai/abc/application',
        jobUrl: 'https://jobs.ashbyhq.com/openai/abc',
        jobTitle: 'Research Engineer',
        companyName: 'OpenAI',
        evidence: 'Application submitted',
        isJobPosting: true,
      },
      form: -1,
      hasForm: false,
      hasApplicationForm: false,
      hasResumeUpload: false,
      easyApply: false,
      sent: false,
      answers: [],
    });

    let snap = await h.service.getSnapshot(3);
    expect(snap.pendingForTab?.needsPrompt).toBe(true);
    expect(snap.pendingForTab?.title).toBe('Research Engineer');
    const eventKey = snap.pendingForTab?.eventKey ?? '';
    expect(eventKey).toBeTruthy();

    await h.service.confirmApplication(3, eventKey, 'Research Engineer', 'OpenAI');
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]?.manualAttestation).toBe(true);
    expect(h.sent[1]?.eventKey).toBe(eventKey);

    snap = await h.service.getSnapshot(3);
    expect(snap.queue[0]?.state).toBe('DATABASE_COMMITTED');

    // Switch authenticated user -> zero leakage from cand-a
    h.setToken('tok_other_user', 'cand-b');
    await h.service.handleAuthChanged();
    const otherSnap = await h.service.getSnapshot(3);
    expect(otherSnap.queue).toHaveLength(0);
    expect(otherSnap.diagnostics).toHaveLength(0);
  });
});
