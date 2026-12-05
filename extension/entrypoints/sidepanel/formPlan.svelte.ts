import { SvelteSet } from 'svelte/reactivity';
import { browser } from 'wxt/browser';
import { buildPlan, markAnswered, showsApplicationForm, type ApplyPlan } from '../../lib/applyPlan';
import { normalizeLabel } from '../../lib/fieldKeys';
import { scopeToApplication } from '../../lib/fillPlan';
import type { AutofillRunMetrics, FieldLifecycleRecord } from '../../../src/lib/ai/autofill-api-types';
import type { AutofillTarget, FramedField, FramedUpload, RuntimeMessage } from '../../lib/protocol';
import type { ApplicationPage } from '../../lib/applicationCapture';
import type { PageAction } from '../../lib/pageAction';

/**
 * The application-form plan: the panel's standing account of the form in front of the
 * user — what it asks and which required and optional questions are answered. It
 * exists before any fill and outlives every one, which is the difference from the
 * notices — those describe one action and are gone by the next.
 */
export class FormPlan {
  plan = $state<ApplyPlan | null>(null);
  /** The question a walk is filling right now, by label. */
  fillingLabel = $state<string | null>(null);
  /** How many labelled questions the last read found, whether or not they added
   *  up to an application. It is what the panel says when it shows no checklist,
   *  so "nothing appeared" can be told from "nothing was found". */
  questionsSeen = $state(0);
  /** Why the last read produced nothing, when it failed outright. */
  planError = $state('');
  /** True once a walk has written into this page's form. It outranks every guess
   *  about whether the page is showing an application: it accepted values. Reset
   *  by a page change, with the plan. */
  formFilled = $state(false);
  /** The questions on this page whose answers NextKinHR already holds, by normalised
   *  label: the ones this panel wrote (from the profile or the bank) and the ones just
   *  saved. Neither is offered for saving again. Reset by a page change, with
   *  `formFilled`. */
  readonly autofilled = new SvelteSet<string>();
  /** Questions that already held a value the first time this page showed them, by normalised
   *  label: LinkedIn's own prefill, not the candidate's typing. Reset with `autofilled`. */
  readonly prefilled = new SvelteSet<string>();
  readonly #seen = new SvelteSet<string>();
  /** The snapshot id of the most recent form read. */
  snapshotId = $state<string | null>(null);
  /** Questions the user manually edited in the current page session. */
  readonly userEdited = new SvelteSet<string>();
  /** The last read's questions, scoped as the plan is — with their values, which the
   *  plan does not carry. What the "save my answers" offer is computed from. */
  formFields = $state<FramedField[]>([]);
  /** The upload fields the last read found, across every frame — MatchCard's "Attach
   *  tailored CV" action is gated on at least one being in the TOP frame specifically
   *  (see `pickAttachableUpload`), not merely on this list being non-empty: an upload
   *  that exists only inside an embedded iframe is one this action can never reach. */
  uploads = $state<FramedUpload[]>([]);
  /** The page's Next or Submit button, when one was recognised. */
  pageAction = $state<(PageAction & { frame: number }) | null>(null);
  /** A LinkedIn Easy Apply dialog is open: its resume step takes a file through its own picker. */
  easyApply = $state(false);
  /** ... and it is on the step with the resume upload, the one step "Attach" can act on. */
  resumeStep = $state(false);
  /** LinkedIn shows "Your application was sent". */
  sent = $state(false);
  applicationPages: (ApplicationPage & { frame: number })[] = [];
  /** The page is a LinkedIn job that no longer takes applications. */
  closed = $state(false);
  /** This page's form has been read: until then `closed` is the last page's, and unknown here. */
  read = $state(false);
  /** Authoritative 14-state lifecycle records from the latest autofill run. */
  lifecycleFields = $state<FieldLifecycleRecord[]>([]);
  /** Independent execution & planning metrics from the latest autofill run. */
  lastRunMetrics = $state<AutofillRunMetrics | null>(null);

  // Reads of the form are serialised rather than raced. A request id (the
  // `matchRequestId` pattern) was the first attempt and it deadlocked on a real
  // ATS page: the page announces changes continuously, so every read found its id
  // already superseded by the next one and returned before assigning anything —
  // the checklist never appeared at all. One read at a time, with a re-read queued
  // if anything arrived meanwhile, cannot starve and cannot land stale.
  #reading = false;
  #stale = false;
  /** Advances on each page reset, so a read begun before it cannot land afterwards. */
  #generation = 0;
  #target: AutofillTarget | undefined;
  readonly #afterRead: () => void;

  /** `afterRead` runs after every read that landed, to follow the application. */
  constructor(afterRead: () => void) {
    this.#afterRead = afterRead;
  }

  /** Reads the page's form and rebuilds the plan, or clears it for a page that
   *  is not showing an application. */
  async refresh(target: AutofillTarget) {
    if (this.#target?.tabId !== target.tabId || this.#target?.url !== target.url) {
      this.#target = target;
    }
    if (this.#reading) {
      this.#stale = true;
      return;
    }
    this.#reading = true;
    try {
      do {
        this.#stale = false;
        const generation = this.#generation;
        const readTarget: AutofillTarget | undefined = this.#target;
        if (!readTarget) return;
        let reply: RuntimeMessage | undefined;
        try {
          reply = (await browser.runtime.sendMessage({
            kind: 'GET_FRAMED_FORM',
            target: readTarget,
          } satisfies RuntimeMessage)) as RuntimeMessage | undefined;
        } catch (error) {
          if (generation === this.#generation && readTarget === this.#target) throw error;
        }
        // The page changed while this read was in flight: its reply describes the old page.
        if (generation !== this.#generation || readTarget !== this.#target) {
          this.#stale = true;
          continue;
        }
        this.#applyRead(reply);
        this.#afterRead();
      } while (this.#stale);
    } catch (err) {
      // A read that could not happen is not a page without a form: say so rather
      // than clearing a checklist the user is looking at.
      this.planError = err instanceof Error ? err.message : 'could not read the form';
    } finally {
      this.#reading = false;
    }
  }

  /** Turns one form read into the plan, or into the reason there is none. */
  #applyRead(reply: RuntimeMessage | undefined) {
    this.planError = '';
    this.read = true;
    this.applicationPages = reply?.kind === 'FRAMED_FORM' ? reply.applicationPages ?? [] : [];
    if (reply?.kind !== 'FRAMED_FORM') {
      this.snapshotId = null;
      this.questionsSeen = 0;
      this.plan = null;
      this.uploads = [];
      this.pageAction = null;
      this.easyApply = false;
      this.resumeStep = false;
      this.sent = false;
      this.closed = false;
      this.formFields = [];
      return;
    }
    this.snapshotId = reply.snapshotId ?? reply.fields[0]?.snapshotId ?? null;
    for (const f of reply.fields) {
      if (f.userEdited) {
        this.userEdited.add(f.fieldId ?? normalizeLabel(f.label));
      }
    }
    this.uploads = reply.uploads;
    this.pageAction = reply.pageAction ?? null;
    this.easyApply = reply.easyApply === true;
    this.resumeStep = reply.resumeStep === true;
    this.sent = reply.sent === true;
    this.closed = reply.closed === true;
    if (reply.easyApply) {
      for (const f of reply.fields) {
        const label = normalizeLabel(f.label);
        if (!label || this.#seen.has(label)) continue;
        this.#seen.add(label);
        if (f.value.trim() && !this.autofilled.has(label)) this.prefilled.add(label);
      }
    }
    this.questionsSeen = reply.fields.filter((f) => f.label.trim() !== '').length;
    if (!showsApplicationForm(reply.fields, reply.uploads, { filled: this.formFilled, easyApply: reply.easyApply })) {
      this.plan = null;
      this.formFields = [];
      return;
    }
    // Use the same scope as the writer so unrelated signup fields do not affect progress.
    this.formFields = scopeToApplication(reply.fields, reply.uploads);
    this.plan = buildPlan(this.formFields);
  }

  /** Forgets what was learned about the previous page's questions. */
  resetPage() {
    this.#generation++;
    this.#target = undefined;
    this.#applyRead(undefined);
    this.read = false;
    this.formFilled = false;
    this.autofilled.clear();
    this.prefilled.clear();
    this.userEdited.clear();
    this.snapshotId = null;
    this.#seen.clear();
    this.lifecycleFields = [];
    this.lastRunMetrics = null;
  }

  /** Stores field lifecycle statuses and independent run metrics from `runAutofill`. */
  setLifecycleReport(report: { fields: FieldLifecycleRecord[]; metrics: AutofillRunMetrics }) {
    this.lifecycleFields = report.fields;
    this.lastRunMetrics = report.metrics;
  }

  /** Ticks one question off the plan, narrowed by whatever address the caller
   *  has: a fill knows its frame and form, the agent's report knows the label
   *  alone. An address that matches nothing leaves the plan as it was. */
  tickOff(label: string, frame?: number, form?: number, fieldId?: string) {
    this.autofilled.add(normalizeLabel(label));
    if (!this.plan) return;
    const item =
      fieldId
        ? this.plan.items.find((i) => i.fieldId === fieldId && (frame === undefined || i.frame === frame))
        : this.plan.items.find(
        (i) => i.label === label && (frame === undefined || i.frame === frame) && (form === undefined || i.form === form),
      );
    if (item) this.plan = markAnswered(this.plan, item.key);
  }
}
