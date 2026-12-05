import {
  receiptMatchesPosting,
  type ApplicationAnswer,
  type ApplicationPage,
  type ApplicationReceipt,
} from './applicationCapture';
import {
  answersToOffer,
  missingProfileAnswersToOffer,
  type AnswerOffer,
} from './answerOffer';
import { normalizeLabel } from './fieldKeys';
import type {
  CaptureAppliedJob,
  CaptureDiagnosticEvent,
  CaptureDiagnosticStage,
  CaptureLifecycleState,
  CaptureStatusSnapshot,
  FramedField,
} from './protocol';

export const CAPTURE_RETRY_ALARM = 'nextkinhr:capture-retry';
const STORAGE_PREFIX = 'captureState:v1:';
const RETRY_DELAYS_MS = [15_000, 60_000, 180_000, 600_000, 1_800_000];
const MAX_DIAGNOSTICS = 50;
const MAX_QUEUE_RECORDS = 40;
const COMMITTED_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface CaptureStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface CaptureServiceDeps {
  origin: string;
  storage: CaptureStorage;
  scheduleRetry: (delayMs: number) => Promise<void> | void;
  clearRetrySchedule?: () => Promise<void> | void;
  getToken: () => Promise<string | null>;
  fetchMe: (token: string) => Promise<{ id: string; email?: string } | null>;
  getSessionProfile: (
    token: string,
    signal?: AbortSignal
  ) => Promise<{ meta?: { candidateId?: string | null; profileRevision?: number | null } }>;
  saveReceipt: (
    receipt: ApplicationReceipt,
    token: string,
    signal?: AbortSignal
  ) => Promise<{ success?: boolean; duplicate?: boolean; error?: string }>;
  saveManualOffers?: (offers: AnswerOffer[], token: string) => Promise<void>;
  track?: (event: string, props?: Record<string, string | number | boolean>) => void;
  onStateChange?: (tabId?: number | null) => void;
  now?: () => number;
  uuid?: () => string;
}

export interface CaptureRecord {
  eventKey: string;
  tabId: number;
  frame: number;
  form: number;
  state: CaptureLifecycleState;
  posting: ApplicationPage;
  jobUrl: string;
  title: string;
  company: string;
  startedAt: number;
  updatedAt: number;
  started: boolean;
  submitObservedAt?: number;
  confirmation?: ApplicationPage;
  answers: ApplicationAnswer[];
  manualOffers: AnswerOffer[];
  payload?: ApplicationReceipt;
  retryCount: number;
  nextRetryAt?: number;
  lastError?: string;
  manualAttestation?: boolean;
  dismissed?: boolean;
  needsPrompt?: boolean;
}

interface PersistedCaptureStore {
  version: 1;
  accountId: string;
  origin: string;
  attempts: Record<string, CaptureRecord>;
  queue: Record<string, CaptureRecord>;
  postings: Record<string, ApplicationPage>;
  diagnostics: CaptureDiagnosticEvent[];
  notices: string[];
}

export interface ObservationInput {
  page: ApplicationPage;
  form: number;
  hasForm: boolean;
  hasApplicationForm: boolean;
  hasResumeUpload: boolean;
  easyApply: boolean;
  sent: boolean;
  leftFormEmpty?: boolean;
  answers: ApplicationAnswer[];
  manualFields?: FramedField[];
}

export interface SubmittingInput {
  form: number;
  page: ApplicationPage;
  answers: ApplicationAnswer[];
  manualFields?: FramedField[];
}

const sameOrigin = (left: string, right: string) =>
  URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin;

export function clearlyIdentifiesJob(url: string): boolean {
  try {
    const { pathname, search, hash } = new URL(url);
    return pathname.split('/').filter(Boolean).length >= 2 || !!search || !!hash;
  } catch {
    return false;
  }
}

export function continuesPosting(jobUrl: string, pageUrl: string): boolean {
  if (jobUrl === pageUrl) return true;
  if (!sameOrigin(jobUrl, pageUrl)) return false;
  try {
    const job = new URL(jobUrl);
    const current = new URL(pageUrl);
    return (
      !job.search &&
      !job.hash &&
      (current.pathname.startsWith(job.pathname + '/apply/') ||
        current.pathname.startsWith(job.pathname + '/application/'))
    );
  } catch {
    return false;
  }
}

function emptyStore(accountId: string, origin: string): PersistedCaptureStore {
  return {
    version: 1,
    accountId,
    origin,
    attempts: {},
    queue: {},
    postings: {},
    diagnostics: [],
    notices: [],
  };
}

function mergePostingMetadata(base: ApplicationPage, incoming: ApplicationPage): ApplicationPage {
  return {
    ...base,
    ...incoming,
    url: incoming.url || base.url,
    jobUrl: incoming.jobUrl || base.jobUrl,
    jobTitle: incoming.jobTitle || base.jobTitle,
    companyName: incoming.companyName || base.companyName,
    jobLocation: incoming.jobLocation || base.jobLocation,
    employmentType: incoming.employmentType || base.employmentType,
    department: incoming.department || base.department,
    portalSource: incoming.portalSource || base.portalSource,
    externalId: incoming.externalId || base.externalId,
    isJobPosting: Boolean(base.isJobPosting || incoming.isJobPosting),
  };
}

function toAppliedJob(record: CaptureRecord): CaptureAppliedJob {
  const needsMetadata = !(record.title.trim() && record.company.trim());
  const needsPrompt = Boolean(
    !record.dismissed &&
      (record.needsPrompt ||
        record.state === 'PENDING_CONFIRMATION' ||
        (record.state === 'REQUIRES_REVIEW' && needsMetadata))
  );
  return {
    eventKey: record.eventKey,
    tabId: record.tabId,
    jobUrl: record.jobUrl,
    title: record.title,
    company: record.company,
    portalSource: record.posting.portalSource,
    state: record.state,
    evidence: record.confirmation?.evidence,
    lastError: record.lastError,
    retryCount: record.retryCount,
    nextRetryAt: record.nextRetryAt,
    needsPrompt,
    needsMetadata,
    updatedAt: record.updatedAt,
  };
}

function isRetryableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/HTTP\s+(429|5\d\d)\b/i.test(message)) return true;
  if (/HTTP\s+4\d\d\b/i.test(message)) return false;
  if (/aborted|timed out|network|fetch|failed to fetch|load failed|unavailable/i.test(message)) {
    return true;
  }
  return error instanceof TypeError;
}

function isAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /HTTP\s+(401|403)\b|sign in|unauthorized|paired extension credential/i.test(message);
}

export class BackgroundCaptureService {
  #accountId: string | null = null;
  #store: PersistedCaptureStore | null = null;
  #storeMutation: Promise<void> = Promise.resolve();
  #inFlightKeys = new Set<string>();
  #flushing = false;

  constructor(private readonly deps: CaptureServiceDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private uuid(): string {
    return this.deps.uuid ? this.deps.uuid() : crypto.randomUUID();
  }

  private storageKey(accountId: string): string {
    return `${STORAGE_PREFIX}${this.deps.origin}:${accountId}`;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#storeMutation.then(fn, fn);
    this.#storeMutation = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async ensureStore(forceAuthCheck = false): Promise<PersistedCaptureStore | null> {
    const token = await this.deps.getToken();
    if (!token) {
      this.#accountId = null;
      this.#store = null;
      return null;
    }
    if (!this.#accountId || forceAuthCheck) {
      const account = await this.deps.fetchMe(token).catch(() => null);
      if (!account?.id) {
        if (forceAuthCheck) {
          this.#accountId = null;
          this.#store = null;
        }
        if (!this.#accountId) return null;
      } else if (this.#accountId !== account.id) {
        this.#accountId = account.id;
        this.#store = null;
      }
    }
    if (!this.#accountId) return null;
    if (!this.#store) {
      const key = this.storageKey(this.#accountId);
      const raw = await this.deps.storage.get(key);
      const saved = raw[key] as PersistedCaptureStore | undefined;
      if (
        saved &&
        saved.version === 1 &&
        saved.accountId === this.#accountId &&
        saved.origin === this.deps.origin
      ) {
        this.#store = saved;
      } else {
        this.#store = emptyStore(this.#accountId, this.deps.origin);
      }
    }
    return this.#store;
  }

  private async persist(store: PersistedCaptureStore): Promise<void> {
    this.pruneStore(store);
    await this.deps.storage.set({ [this.storageKey(store.accountId)]: store });
  }

  private pruneStore(store: PersistedCaptureStore): void {
    const cutoff = this.now() - COMMITTED_RETENTION_MS;
    const activeEntries = Object.entries(store.queue).filter(
      ([, rec]) => !(rec.state === 'DATABASE_COMMITTED' && rec.updatedAt < cutoff)
    );
    if (activeEntries.length <= MAX_QUEUE_RECORDS) {
      store.queue = Object.fromEntries(activeEntries);
      return;
    }
    const sorted = activeEntries.toSorted(([, a], [, b]) => b.updatedAt - a.updatedAt);
    const kept: Array<[string, CaptureRecord]> = [];
    for (const entry of sorted) {
      if (kept.length < MAX_QUEUE_RECORDS || entry[1].state !== 'DATABASE_COMMITTED') {
        kept.push(entry);
      }
    }
    store.queue = Object.fromEntries(kept);
  }

  private pushDiagnostic(
    store: PersistedCaptureStore,
    record: CaptureRecord,
    stage: CaptureDiagnosticStage,
    detail?: string
  ) {
    store.diagnostics = [
      ...store.diagnostics.slice(-(MAX_DIAGNOSTICS - 1)),
      {
        timestamp: new Date(this.now()).toISOString(),
        eventKey: record.eventKey,
        tabId: record.tabId,
        stage,
        state: record.state,
        jobTitle: record.title || undefined,
        companyName: record.company || undefined,
        portalSource: record.posting.portalSource,
        ...(detail ? { detail: detail.slice(0, 240) } : {}),
      },
    ];
  }

  private pushNotice(store: PersistedCaptureStore, text: string) {
    if (!store.notices.includes(text)) {
      store.notices = [...store.notices.slice(-9), text];
    }
  }

  private mergeAnswers(record: CaptureRecord, updates: ApplicationAnswer[]) {
    const byKey = new Map(record.answers.map((answer) => [answer.key, answer]));
    for (const answer of updates) {
      if (answer.value) byKey.set(answer.key, answer);
      else byKey.delete(answer.key);
    }
    record.answers = [...byKey.values()].slice(0, 100);
  }

  private mergeManualFields(record: CaptureRecord, fields?: FramedField[]) {
    if (!fields?.length) return;
    const emptySet = new Set<string>();
    const rawOffers = [
      ...missingProfileAnswersToOffer(fields, emptySet, emptySet),
      ...answersToOffer(fields, emptySet, emptySet),
    ].filter((offer) => !offer.prefilled && offer.target !== 'demographics');
    if (!rawOffers.length) return;
    const byKey = new Map(record.manualOffers.map((o) => [normalizeLabel(o.question), o]));
    for (const offer of rawOffers) {
      byKey.set(normalizeLabel(offer.question), offer);
    }
    record.manualOffers = [...byKey.values()].slice(0, 50);
  }

  private async scheduleNextAlarm(store: PersistedCaptureStore): Promise<void> {
    const nextTimes = Object.values(store.queue)
      .filter((r) => r.state === 'RETRY_PENDING' && typeof r.nextRetryAt === 'number')
      .map((r) => r.nextRetryAt as number);
    if (!nextTimes.length) {
      await this.deps.clearRetrySchedule?.();
      return;
    }
    const earliest = Math.min(...nextTimes);
    const delayMs = Math.max(5_000, earliest - this.now());
    await this.deps.scheduleRetry(delayMs);
  }

  private buildSnapshot(store: PersistedCaptureStore | null, tabId?: number | null): CaptureStatusSnapshot {
    if (!store) {
      return {
        pendingForTab: null,
        activeForTab: null,
        queue: [],
        diagnostics: [],
        saving: false,
        notices: [],
      };
    }
    const tabKey = typeof tabId === 'number' ? String(tabId) : null;
    const activeAttempt = tabKey ? store.attempts[tabKey] : undefined;
    const queueValues = Object.values(store.queue).toSorted((a, b) => b.updatedAt - a.updatedAt);
    const pendingCandidate = queueValues.find(
      (rec) =>
        rec.tabId === tabId &&
        !rec.dismissed &&
        rec.state !== 'DATABASE_COMMITTED' &&
        (rec.needsPrompt ||
          rec.state === 'PENDING_CONFIRMATION' ||
          (rec.state === 'REQUIRES_REVIEW' && !(rec.title && rec.company)))
    );
    return {
      pendingForTab: pendingCandidate ? toAppliedJob(pendingCandidate) : null,
      activeForTab: activeAttempt ? toAppliedJob(activeAttempt) : null,
      queue: queueValues
        .filter((r) => !r.dismissed)
        .slice(0, 20)
        .map(toAppliedJob),
      diagnostics: store.diagnostics.toReversed(),
      saving: this.#inFlightKeys.size > 0 || queueValues.some((r) => r.state === 'SENDING'),
      notices: [...store.notices],
    };
  }

  async getSnapshot(tabId?: number | null): Promise<CaptureStatusSnapshot> {
    return this.enqueue(async () => {
      const store = await this.ensureStore();
      return this.buildSnapshot(store, tabId);
    });
  }

  async consumeNotices(tabId?: number | null): Promise<CaptureStatusSnapshot> {
    return this.enqueue(async () => {
      const store = await this.ensureStore();
      const snapshot = this.buildSnapshot(store, tabId);
      if (store && store.notices.length) {
        store.notices = [];
        await this.persist(store);
      }
      return snapshot;
    });
  }

  async handleAuthChanged(): Promise<void> {
    await this.enqueue(async () => {
      const store = await this.ensureStore(true);
      if (!store) {
        this.deps.onStateChange?.(null);
        return;
      }
      let requeued = false;
      for (const rec of Object.values(store.queue)) {
        if (rec.state === 'REQUIRES_REVIEW' && /session expired|sign in/i.test(rec.lastError ?? '')) {
          rec.state = 'RECEIPT_QUEUED';
          rec.lastError = undefined;
          rec.nextRetryAt = undefined;
          rec.updatedAt = this.now();
          requeued = true;
        }
      }
      if (requeued) await this.persist(store);
      this.deps.onStateChange?.(null);
    });
    await this.flushQueue(true);
  }

  async handleSubmitting(tabId: number, frame: number, input: SubmittingInput): Promise<void> {
    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const tabKey = String(tabId);
      let attempt = store.attempts[tabKey];
      const pageUrl = input.page.jobUrl || input.page.url;
      if (!attempt && pageUrl) {
        const previousPosting = store.postings[tabKey];
        const mergedPosting =
          previousPosting && previousPosting.jobUrl && pageUrl && continuesPosting(previousPosting.jobUrl, pageUrl)
            ? mergePostingMetadata(previousPosting, input.page)
            : input.page;
        attempt = {
          eventKey: this.uuid(),
          tabId,
          frame,
          form: input.form,
          state: 'SUBMIT_ATTEMPTED',
          posting: mergedPosting,
          jobUrl: mergedPosting.jobUrl || pageUrl,
          title: mergedPosting.jobTitle ?? '',
          company: mergedPosting.companyName ?? '',
          startedAt: this.now(),
          updatedAt: this.now(),
          started: true,
          answers: [],
          manualOffers: [],
          retryCount: 0,
        };
        store.attempts[tabKey] = attempt;
      }
      if (!attempt || attempt.state === 'DATABASE_COMMITTED' || attempt.dismissed) return;
      if (input.page.jobUrl && !continuesPosting(attempt.jobUrl, input.page.jobUrl)) return;
      attempt.frame = frame;
      attempt.form = input.form;
      attempt.started = true;
      attempt.submitObservedAt = this.now();
      attempt.updatedAt = this.now();
      attempt.posting = mergePostingMetadata(attempt.posting, input.page);
      attempt.title ||= input.page.jobTitle ?? '';
      attempt.company ||= input.page.companyName ?? '';
      if (
        attempt.state === 'DISCOVERED' ||
        attempt.state === 'APPLICATION_STARTED' ||
        attempt.state === 'PENDING_CONFIRMATION'
      ) {
        attempt.state = 'SUBMIT_ATTEMPTED';
      }
      this.mergeAnswers(attempt, input.answers);
      this.mergeManualFields(attempt, input.manualFields);
      this.pushDiagnostic(store, attempt, 'SUBMIT_OBSERVED', `form=${input.form}`);
      await this.persist(store);
      this.deps.onStateChange?.(tabId);
    });
  }

  async handleObservation(tabId: number, frame: number, obs: ObservationInput): Promise<void> {
    let shouldFlush = false;
    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const tabKey = String(tabId);
      const previousPosting = store.postings[tabKey];
      const page = obs.page;
      if (page.isJobPosting && page.jobUrl && !page.evidence) {
        store.postings[tabKey] =
          previousPosting && previousPosting.jobUrl === page.jobUrl
            ? mergePostingMetadata(previousPosting, page)
            : page;
      }

      let attempt = store.attempts[tabKey];
      const existingReceipt = Boolean(page.evidence && page.url);
      if (existingReceipt) {
        // A confirmation page keeps reporting itself (re-renders, popstate, pagehide). One that
        // was already queued, saved or dismissed must not become a second application. A fresh
        // application started in this tab since then is not covered.
        const handled = new Set<CaptureLifecycleState>([
          'RECEIPT_QUEUED',
          'SENDING',
          'RETRY_PENDING',
          'DATABASE_COMMITTED',
        ]);
        const applying = Boolean(attempt?.started && !attempt.dismissed && !handled.has(attempt.state));
        const alreadyHandled = Object.values(store.queue).some(
          (rec) =>
            rec.tabId === tabId &&
            rec.confirmation?.url === page.url &&
            (rec.dismissed || handled.has(rec.state)) &&
            (!applying || attempt?.eventKey === rec.eventKey)
        );
        if (alreadyHandled) {
          await this.persist(store);
          return;
        }
        const matchedAttempt =
          attempt &&
          attempt.state !== 'DATABASE_COMMITTED' &&
          !attempt.dismissed &&
          (receiptMatchesPosting(page, attempt.jobUrl) ||
            (attempt.started && sameOrigin(page.url, attempt.jobUrl)))
            ? attempt
            : undefined;

        if (!matchedAttempt) {
          const jobUrl = page.jobUrl || page.url;
          if (!jobUrl || (!clearlyIdentifiesJob(jobUrl) && !obs.sent)) {
            await this.persist(store);
            return;
          }
          const known =
            previousPosting && previousPosting.jobUrl === jobUrl
              ? previousPosting
              : previousPosting && sameOrigin(previousPosting.url, page.url) && obs.sent
                ? previousPosting
                : undefined;
          const merged = known ? mergePostingMetadata(known, page) : page;
          attempt = {
            eventKey: this.uuid(),
            tabId,
            frame,
            form: obs.form,
            state: 'SUCCESS_OBSERVED',
            posting: merged,
            jobUrl: merged.jobUrl || jobUrl,
            title: merged.jobTitle ?? '',
            company: merged.companyName ?? '',
            startedAt: this.now(),
            updatedAt: this.now(),
            started: true,
            answers: [],
            manualOffers: [],
            retryCount: 0,
          };
          store.attempts[tabKey] = attempt;
        } else {
          attempt = matchedAttempt;
          attempt.posting = mergePostingMetadata(attempt.posting, {
            ...page,
            jobUrl: attempt.jobUrl,
          });
          attempt.title ||= page.jobTitle ?? '';
          attempt.company ||= page.companyName ?? '';
        }

        if (attempt.dismissed || attempt.state === 'DATABASE_COMMITTED') return;
        this.mergeAnswers(attempt, obs.answers);
        this.mergeManualFields(attempt, obs.manualFields);
        attempt.confirmation = page;
        attempt.updatedAt = this.now();
        attempt.state = 'SUCCESS_OBSERVED';
        this.pushDiagnostic(store, attempt, 'SUCCESS_DETECTED', page.evidence);
        this.pushDiagnostic(store, attempt, 'RECEIPT_MATCHED', page.url);

        if (attempt.title.trim() && attempt.company.trim() && page.url.startsWith('https:')) {
          attempt.state = 'RECEIPT_QUEUED';
          attempt.needsPrompt = false;
          attempt.lastError = undefined;
          attempt.nextRetryAt = undefined;
          store.queue[attempt.eventKey] = attempt;
          this.pushDiagnostic(store, attempt, 'RECEIPT_QUEUED', attempt.jobUrl);
          shouldFlush = true;
        } else {
          attempt.state = 'PENDING_CONFIRMATION';
          attempt.needsPrompt = true;
          store.queue[attempt.eventKey] = attempt;
        }
        await this.persist(store);
        this.deps.onStateChange?.(tabId);
        return;
      }

      // Active job/application form observation (autofilled or manual)
      const jobUrl = page.jobUrl || previousPosting?.jobUrl || page.url;
      const continuing = Boolean(
        attempt &&
          jobUrl &&
          !attempt.dismissed &&
          attempt.state !== 'DATABASE_COMMITTED' &&
          continuesPosting(attempt.jobUrl, jobUrl)
      );
      const canTrack = Boolean(
        jobUrl &&
          (obs.hasResumeUpload ||
            obs.hasApplicationForm ||
            obs.easyApply ||
            continuing ||
            (page.isJobPosting && page.jobTitle && page.companyName))
      );

      if (canTrack) {
        if (!continuing) {
          if (attempt?.started && attempt.state !== 'DATABASE_COMMITTED' && !attempt.dismissed) {
            attempt.state = 'PENDING_CONFIRMATION';
            attempt.needsPrompt = true;
            store.queue[attempt.eventKey] = attempt;
          }
          const known =
            previousPosting && previousPosting.jobUrl === jobUrl
              ? previousPosting
              : frame > 0 && previousPosting
                ? {
                    ...page,
                    jobTitle: page.jobTitle || previousPosting.jobTitle,
                    companyName: page.companyName || previousPosting.companyName,
                    jobLocation: page.jobLocation || previousPosting.jobLocation,
                    employmentType: page.employmentType || previousPosting.employmentType,
                    department: page.department || previousPosting.department,
                  }
                : undefined;
          const merged = known ? mergePostingMetadata(known, page) : page;
          attempt = {
            eventKey: this.uuid(),
            tabId,
            frame,
            form: obs.form,
            state: obs.hasApplicationForm || obs.answers.some((a) => Boolean(a.value))
              ? 'APPLICATION_STARTED'
              : 'DISCOVERED',
            posting: merged,
            jobUrl,
            title: merged.jobTitle ?? '',
            company: merged.companyName ?? '',
            startedAt: this.now(),
            updatedAt: this.now(),
            started: Boolean(obs.answers.some((a) => Boolean(a.value)) || obs.manualFields?.length),
            answers: [],
            manualOffers: [],
            retryCount: 0,
          };
          store.attempts[tabKey] = attempt;
          this.pushDiagnostic(store, attempt, 'POSTING_DETECTED', jobUrl);
          if (attempt.started) this.pushDiagnostic(store, attempt, 'APPLICATION_STARTED');
        } else if (attempt) {
          const wasStarted = attempt.started;
          attempt.posting = mergePostingMetadata(attempt.posting, page);
          attempt.title ||= page.jobTitle ?? '';
          attempt.company ||= page.companyName ?? '';
          attempt.frame = frame;
          attempt.form = obs.form;
          attempt.updatedAt = this.now();
          const hasActivity = Boolean(
            obs.answers.some((a) => Boolean(a.value)) || obs.manualFields?.length
          );
          attempt.started ||= hasActivity;
          if (attempt.started && !wasStarted) {
            if (attempt.state === 'DISCOVERED') attempt.state = 'APPLICATION_STARTED';
            this.pushDiagnostic(store, attempt, 'APPLICATION_STARTED');
          }
        }
        if (attempt && !attempt.dismissed && attempt.state !== 'DATABASE_COMMITTED') {
          this.mergeAnswers(attempt, obs.answers);
          this.mergeManualFields(attempt, obs.manualFields);
        }
        await this.persist(store);
        this.deps.onStateChange?.(tabId);
        return;
      }

      // Form disappeared without clear confirmation evidence -> prompt manual confirmation instead of guessing.
      if (
        attempt &&
        !obs.hasForm &&
        !obs.easyApply &&
        attempt.started &&
        !attempt.dismissed &&
        attempt.state !== 'DATABASE_COMMITTED' &&
        attempt.state !== 'RECEIPT_QUEUED' &&
        attempt.state !== 'SENDING'
      ) {
        attempt.state = 'PENDING_CONFIRMATION';
        attempt.needsPrompt = true;
        attempt.updatedAt = this.now();
        store.queue[attempt.eventKey] = attempt;
        await this.persist(store);
        this.deps.onStateChange?.(tabId);
      }
    });

    if (shouldFlush) {
      await this.flushQueue(false);
    }
  }

  async confirmApplication(
    tabId: number,
    eventKey: string,
    title: string,
    company: string
  ): Promise<void> {
    const cleanTitle = title.trim().slice(0, 200);
    const cleanCompany = company.trim().slice(0, 200);
    if (!cleanTitle || !cleanCompany) return;

    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const attempt =
        store.queue[eventKey] ??
        (store.attempts[String(tabId)]?.eventKey === eventKey
          ? store.attempts[String(tabId)]
          : undefined);
      if (!attempt || attempt.state === 'DATABASE_COMMITTED') return;
      attempt.title = cleanTitle;
      attempt.company = cleanCompany;
      attempt.manualAttestation = true;
      attempt.dismissed = false;
      attempt.needsPrompt = false;
      attempt.lastError = undefined;
      attempt.nextRetryAt = undefined;
      attempt.state = 'RECEIPT_QUEUED';
      attempt.updatedAt = this.now();
      store.queue[attempt.eventKey] = attempt;
      this.pushDiagnostic(store, attempt, 'RECEIPT_QUEUED', 'manual_attestation');
      await this.persist(store);
      this.deps.onStateChange?.(tabId);
    });
    await this.flushQueue(true);
  }

  async dismissApplication(tabId: number, eventKey: string): Promise<void> {
    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const record =
        store.queue[eventKey] ??
        (store.attempts[String(tabId)]?.eventKey === eventKey
          ? store.attempts[String(tabId)]
          : undefined);
      if (!record) return;
      record.dismissed = true;
      record.needsPrompt = false;
      record.updatedAt = this.now();
      await this.persist(store);
      this.deps.onStateChange?.(tabId);
    });
  }

  async retryReceipt(eventKey: string): Promise<void> {
    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const record = store.queue[eventKey];
      if (!record || record.state === 'DATABASE_COMMITTED') return;
      record.state = 'RECEIPT_QUEUED';
      record.lastError = undefined;
      record.nextRetryAt = undefined;
      record.needsPrompt = false;
      record.updatedAt = this.now();
      this.pushDiagnostic(store, record, 'RECEIPT_QUEUED', 'manual_retry');
      await this.persist(store);
      this.deps.onStateChange?.(record.tabId);
    });
    await this.flushQueue(true);
  }

  async handleTabUpdated(tabId: number, info: { status?: string; url?: string }): Promise<void> {
    const nextUrl = info.url;
    if (!nextUrl) return;
    await this.enqueue(async () => {
      const store = await this.ensureStore();
      if (!store) return;
      const attempt = store.attempts[String(tabId)];
      if (
        !attempt ||
        !attempt.started ||
        attempt.dismissed ||
        attempt.state === 'DATABASE_COMMITTED' ||
        attempt.state === 'RECEIPT_QUEUED' ||
        attempt.state === 'SENDING'
      ) {
        return;
      }
      if (!sameOrigin(nextUrl, attempt.jobUrl)) {
        attempt.state = 'PENDING_CONFIRMATION';
        attempt.needsPrompt = true;
        attempt.updatedAt = this.now();
        store.queue[attempt.eventKey] = attempt;
        await this.persist(store);
        this.deps.onStateChange?.(tabId);
      }
    });
  }

  async flushQueue(forceRetryPending = false): Promise<void> {
    if (this.#flushing) return;
    this.#flushing = true;
    const triedThisPass = new Set<string>();
    try {
      for (;;) {
        const nextEventKey = await this.enqueue(async () => {
          const store = await this.ensureStore();
          if (!store) return null;
          const now = this.now();
          const candidate = Object.values(store.queue).find((rec) => {
            if (rec.dismissed || triedThisPass.has(rec.eventKey) || this.#inFlightKeys.has(rec.eventKey)) {
              return false;
            }
            if (rec.state === 'RECEIPT_QUEUED') return true;
            if (
              rec.state === 'RETRY_PENDING' &&
              (forceRetryPending || !rec.nextRetryAt || rec.nextRetryAt <= now)
            ) {
              return true;
            }
            return false;
          });
          if (!candidate) {
            await this.scheduleNextAlarm(store);
            return null;
          }
          triedThisPass.add(candidate.eventKey);
          candidate.state = 'SENDING';
          candidate.updatedAt = now;
          this.#inFlightKeys.add(candidate.eventKey);
          await this.persist(store);
          this.deps.onStateChange?.(candidate.tabId);
          return candidate.eventKey;
        });

        if (!nextEventKey) break;
        await this.deliverSingle(nextEventKey);
      }
    } finally {
      this.#flushing = false;
    }
  }

  private async deliverSingle(eventKey: string): Promise<void> {
    let token: string | null = null;
    let payload: ApplicationReceipt | null = null;
    let tabId = -1;
    let manualOffersToLearn: AnswerOffer[];

    try {
      const prepared = await this.enqueue(async () => {
        const store = await this.ensureStore();
        if (!store) return null;
        const record = store.queue[eventKey];
        if (!record) return null;
        tabId = record.tabId;
        token = await this.deps.getToken();
        if (!token) {
          record.state = 'REQUIRES_REVIEW';
          record.lastError = 'Session expired — sign in to NextKinHR and retry.';
          record.updatedAt = this.now();
          this.pushDiagnostic(store, record, 'DATABASE_TRANSACTION_FAILED', record.lastError);
          await this.persist(store);
          this.deps.onStateChange?.(record.tabId);
          return null;
        }
        if (!record.payload) {
          const { meta } = await this.deps.getSessionProfile(token);
          if (!meta?.candidateId) {
            throw new Error('Save a confirmed candidate profile in the portal first.');
          }
          const confirmationUrl = record.confirmation?.url ?? record.jobUrl;
          const manual = Boolean(record.manualAttestation);
          record.payload = {
            candidateId: meta.candidateId,
            ...(typeof meta.profileRevision === 'number'
              ? { profileVersion: meta.profileRevision }
              : {}),
            eventKey: record.eventKey,
            attempt: record.retryCount + 1,
            companyName: record.company.trim().slice(0, 200),
            jobTitle: record.title.trim().slice(0, 200),
            jobUrl: record.jobUrl,
            jobLocation: record.confirmation?.jobLocation ?? record.posting.jobLocation,
            employmentType: record.confirmation?.employmentType ?? record.posting.employmentType,
            department: record.confirmation?.department ?? record.posting.department,
            portalSource: record.confirmation?.portalSource ?? record.posting.portalSource,
            externalId: record.confirmation?.externalId ?? record.posting.externalId,
            confirmationUrl: confirmationUrl.startsWith('https:') ? confirmationUrl : undefined,
            answers: record.answers,
            manualAttestation: manual,
            evidence: manual
              ? 'Candidate confirmed submission in the NextKinHR side panel.'
              : (record.confirmation?.evidence ?? ''),
          };
          await this.persist(store);
        } else {
          record.payload.attempt = record.retryCount + 1;
        }
        this.pushDiagnostic(store, record, 'WEBHOOK_REQUEST_SENT', `attempt=${record.payload.attempt}`);
        await this.persist(store);
        return {
          payload: record.payload,
          manualOffers: [...record.manualOffers],
        };
      });

      if (!prepared || !token) return;
      payload = prepared.payload;
      manualOffersToLearn = prepared.manualOffers;

      const result = await this.deps.saveReceipt(payload, token);

      await this.enqueue(async () => {
        const store = await this.ensureStore();
        if (!store) return;
        const record = store.queue[eventKey];
        if (!record) return;
        record.state = 'DATABASE_COMMITTED';
        record.lastError = undefined;
        record.nextRetryAt = undefined;
        record.needsPrompt = false;
        record.updatedAt = this.now();
        record.manualOffers = [];
        const attempt = store.attempts[String(record.tabId)];
        if (attempt?.eventKey === eventKey) {
          attempt.state = 'DATABASE_COMMITTED';
          attempt.manualOffers = [];
        }
        this.pushDiagnostic(
          store,
          record,
          'WEBHOOK_RESPONSE_RECEIVED',
          result.duplicate ? 'duplicate=true' : 'duplicate=false'
        );
        this.pushDiagnostic(store, record, 'DATABASE_TRANSACTION_COMMITTED');
        const submittedTitle = payload?.jobTitle || record.title;
        const notice = result.duplicate
          ? `Already marked as applied — ${submittedTitle}.`
          : `✓ Marked as applied — ${submittedTitle} is in your Applied list.`;
        this.pushNotice(store, notice);
        await this.persist(store);
        this.deps.onStateChange?.(record.tabId);
      });

      this.deps.track?.('mark_applied', {
        source: payload.manualAttestation ? 'left_form' : 'ats_confirmation',
      });

      if (manualOffersToLearn.length && this.deps.saveManualOffers && token) {
        await this.deps.saveManualOffers(manualOffersToLearn, token).catch(() => {});
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save this application.';
      await this.enqueue(async () => {
        const store = await this.ensureStore();
        if (!store) return;
        const record = store.queue[eventKey];
        if (!record) return;
        record.updatedAt = this.now();
        record.lastError = message;

        if (isAuthError(error)) {
          record.state = 'REQUIRES_REVIEW';
          record.lastError = 'Session expired — sign in to NextKinHR and retry.';
        } else if (
          record.payload &&
          !record.payload.manualAttestation &&
          /\(HTTP 422\)|not observed|could not be matched/i.test(message)
        ) {
          record.payload = undefined;
          record.state = 'PENDING_CONFIRMATION';
          record.needsPrompt = true;
        } else if (record.payload && /409/.test(message) && record.retryCount === 0) {
          record.payload = undefined;
          record.retryCount += 1;
          record.state = 'RETRY_PENDING';
          record.nextRetryAt = this.now() + 5_000;
        } else if (isRetryableError(error) && record.retryCount < RETRY_DELAYS_MS.length) {
          const delay = RETRY_DELAYS_MS[record.retryCount] ?? 1_800_000;
          record.retryCount += 1;
          record.state = 'RETRY_PENDING';
          record.nextRetryAt = this.now() + delay;
        } else {
          record.state = 'FAILED';
          this.pushNotice(store, `Could not mark as applied: ${message}`);
        }

        this.pushDiagnostic(store, record, 'DATABASE_TRANSACTION_FAILED', message);
        await this.persist(store);
        await this.scheduleNextAlarm(store);
        this.deps.onStateChange?.(record.tabId ?? tabId);
      });
    } finally {
      this.#inFlightKeys.delete(eventKey);
    }
  }
}
