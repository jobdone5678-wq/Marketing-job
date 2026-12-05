import { startErrorTelemetry } from '../lib/telemetry';
import { extractSnapshot, hasJobPostingMarkup } from '../lib/scraper';
import { attachSavedResumeVerified, collectFillableWithStats, extractForm, extractUploads, fillByLabel, markUserEdited } from '../lib/form';
import { findPageAction } from '../lib/pageAction';
import { clickAddSectionRow, detectRepeatableSections, hasWizardNextButton } from '../lib/portalAdapters';
import { revealField } from '../lib/revealField';
import { EDITOR } from '../lib/formLabel';
import { formRoots, pageForms } from '../lib/formDom';
import { easyApplyDialog, easyApplyOnResumeStep, easyApplySent, linkedInPostingClosed } from '../lib/easyApply';
import { isNextkinhrOrigin } from '../lib/nextkinhr';
import { runStep } from '../lib/combobox';
import { debounce } from '../lib/debounce';
import { applicationReceiptEvidence, capturePosting, collectApplicationAnswers, observeApplicationPage } from '../lib/applicationCapture';
import type { RuntimeMessage } from '../lib/protocol';

/** How long the page waits for typing to stop before telling the panel its form
 *  changed. One re-read when the user pauses, not one per keystroke. */
const FORM_CHANGE_QUIET_MS = 400;

// Answers the user types themselves must move the panel's counter, or it
// reports a form as less finished than it is. One delegated listener rather
// than one per control: an ATS form re-renders constantly, and per-control
// listeners would have to be re-attached on every render (and leak the ones
// they replaced). The panel is told only that something changed — it re-reads
// the form, which is the one account that cannot drift.
const notifyPanel = () => {
  void browser.runtime.sendMessage({ kind: 'FORM_CHANGED' } satisfies RuntimeMessage).catch(() => {
    // No panel listening (it is closed, or this frame outlived it). Nothing
    // to do: the next open re-reads the form anyway.
  });
};

/** Whether a node is, or contains, something the panel would ask about. Keeps the
 *  observer below from waking the panel for every unrelated re-render — an ATS
 *  page swaps nodes constantly. */
const stepControls = `input, select, textarea, ${EDITOR}, [role="combobox"], [role="checkbox"], [role="radio"], button`;
function holdsControl(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(stepControls) || node.querySelector(stepControls) !== null;
}

const stepSignature = () =>
  JSON.stringify([
    extractForm(document).map((f) => [
      f.fieldId,
      f.label,
      f.type,
      f.widgetType,
      f.required,
      f.applicationForm,
      f.options,
    ]),
    extractUploads(document),
  ]);

/**
 * Injected into every page, and into every frame of it — apply forms are
 * routinely served from an ATS iframe, so a top-document-only script would see
 * an empty page. The extension's eyes + hands: it reads the page (snapshot,
 * form) and writes fills back. Owns no state; the background relay addresses
 * each frame individually and tags what comes back.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  main() {
    startErrorTelemetry('content');
    const onLinkedIn = /(^|\.)linkedin\.com$/.test(location.hostname);
    const documentKey = crypto.getRandomValues(new Uint32Array(4)).join('-');
    browser.runtime.onMessage.addListener((message: RuntimeMessage) => {
      switch (message.kind) {
        case 'GET_POSTING_TO_SAVE':
          return Promise.resolve<RuntimeMessage>({ kind: 'POSTING_TO_SAVE', posting:
            location.href === message.target.url ? capturePosting(document) : undefined });
        case 'GET_PAGE_SNAPSHOT':
          return Promise.resolve<RuntimeMessage>({
            kind: 'PAGE_SNAPSHOT',
            snapshot: extractSnapshot(document),
          });
        case 'GET_JOB_POSTING_MARKUP':
          return Promise.resolve<RuntimeMessage>({
            kind: 'JOB_POSTING_MARKUP',
            present: hasJobPostingMarkup(document),
          });
        case 'GET_FRAMED_FORM': {
          // NextKinHR's own pages (profile, tailor) are not an application to read.
          if (isNextkinhrOrigin(location.origin)) {
            return Promise.resolve<RuntimeMessage>({ kind: 'FORM', fields: [], uploads: [] });
          }
          // The frame tag is stamped by the background relay, which is the only
          // side that knows this frame's id. The document key binds résumé
          // attachment to the same document that exposed the upload.
          observeFormRoots(document);
          const { stats: domStats } = collectFillableWithStats(document);
          const fields = extractForm(document);
          const action = findPageAction(document);
          return Promise.resolve<RuntimeMessage>({
            kind: 'FORM',
            ...(action ? { pageAction: { kind: action.kind, label: action.label } } : {}),
            snapshotId: fields[0]?.snapshotId,
            fields,
            uploads: extractUploads(document).map((upload) =>
              upload.resume ? Object.assign({}, upload, { documentKey }) : upload,
            ),
            easyApply: easyApplyDialog(document) !== null,
            resumeStep: easyApplyOnResumeStep(document),
            sent: easyApplySent(document),
            applicationPage: observeApplicationPage(document),
            domStats,
            hasNextStep: hasWizardNextButton(document),
            repeatableSections: detectRepeatableSections(document),
            // Rides the form read: it already runs on every page change, and the panel
            // must know before it offers to tailor a CV for this job.
            closed: onLinkedIn && linkedInPostingClosed(document),
          });
        }
        case 'EXPAND_REPEATABLE_SECTION':
          return clickAddSectionRow(document, message.sectionKind).then(
            (added): RuntimeMessage => ({ kind: 'EXPAND_REPEATABLE_SECTION_RESULT', added }),
          );
        case 'FILL_BY_LABEL':
          // A revealed fill scrolls to each question and outlines it as the value
          // lands — the panel's walk, watched. The reveal runs first so the user
          // is looking at the control before it changes.
          if (message.reveal) {
            for (const fill of message.fills) {
              revealField(document, { fieldId: fill.fieldId, label: fill.label, form: fill.form });
            }
          }
          return Promise.resolve<RuntimeMessage>({
            kind: 'FILL_OUTCOMES',
            outcomes: fillByLabel(document, message.fills),
          });
        case 'REVEAL_FIELD':
          return Promise.resolve<RuntimeMessage>({
            kind: 'REVEAL_RESULT',
            found: revealField(document, message.request),
          });
        case 'PAGE_ACTION': {
          // Re-found at the moment of use: the step may have changed since it was read.
          const action = findPageAction(document);
          const found =
            !isNextkinhrOrigin(location.origin) &&
            action?.kind === message.action.kind &&
            action.label === message.action.label;
          if (action && found) {
            action.element.scrollIntoView({ block: 'center', behavior: 'smooth' });
            if (action.kind === 'next') {
              action.element.click();
            } else {
              action.element.focus({ preventScroll: true });
              const previous = action.element.style.outline;
              action.element.style.outline = '3px solid #4f46e5';
              setTimeout(() => (action.element.style.outline = previous), 2500);
            }
          }
          return Promise.resolve<RuntimeMessage>({ kind: 'PAGE_ACTION_RESULT', found });
        }
        case 'COMBOBOX_STEP':
          // The only asynchronous handler here: a widget re-renders when its
          // framework decides to, so the step awaits the result.
          return runStep(document, message.step).then((reply): RuntimeMessage => ({ kind: 'COMBOBOX_REPLY', reply }));
        case 'ATTACH_SAVED_RESUME': {
          if (
            message.documentKey !== documentKey ||
            isNextkinhrOrigin(location.origin) ||
            (window === window.top && location.href !== message.target.url)
          ) {
            return Promise.resolve<RuntimeMessage>({
              kind: 'ATTACH_SAVED_RESUME_RESULT',
              status: 'unavailable',
              reasonCode: 'missing_file_input',
              reason: 'Target document changed before resume attachment.',
            });
          }
          return attachSavedResumeVerified(document, message.form, message.resume).then(
            (detail): RuntimeMessage => ({
              kind: 'ATTACH_SAVED_RESUME_RESULT',
              status: detail.status,
              ...(detail.reasonCode ? { reasonCode: detail.reasonCode } : {}),
              ...(detail.reason ? { reason: detail.reason } : {}),
            }),
          );
        }
        default:
          return undefined;
      }
    });

    const announce = debounce(notifyPanel, FORM_CHANGE_QUIET_MS);
    const onUserControlEvent = (event: Event) => {
      const el = event.composedPath()[0];
      if (event.isTrusted && el instanceof Element) {
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          markUserEdited(el);
        } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
          // Preserve both manual edits AND deliberate clears (`""`) so later autofill passes do not overwrite them.
          markUserEdited(el);
        } else {
          markUserEdited(el);
        }
      }
      scheduleObservation();
      announce();
    };
    document.addEventListener('input', onUserControlEvent, true);
    document.addEventListener('change', onUserControlEvent, true);
    const emitObservation = (triggerReceiptImmediate = false) => {
      if (isNextkinhrOrigin(location.origin)) return;
      const extracted = extractForm(document);
      const uploads = extractUploads(document);
      const page = observeApplicationPage(document);
      const firstForm =
        uploads[0]?.form ??
        extracted.find((f) => f.applicationForm)?.form ??
        extracted[0]?.form ??
        -1;
      const scoped = firstForm >= 0 ? extracted.filter((f) => f.form === firstForm) : extracted;
      const hasApplicationForm =
        uploads.length > 0 ||
        extracted.some((f) => f.applicationForm) ||
        easyApplyDialog(document) !== null;
      const manualFields = scoped
        .filter((f) => f.userEdited && !f.invalid && f.value.trim())
        .map((f) => Object.assign({}, f, { frame: 0 }));
      void browser.runtime
        .sendMessage({
          kind: 'APPLICATION_OBSERVATION',
          page,
          form: firstForm,
          hasForm: extracted.length > 0 || uploads.length > 0,
          hasApplicationForm,
          hasResumeUpload: uploads.some((u) => u.resume || u.hasFile),
          easyApply: easyApplyDialog(document) !== null,
          sent: easyApplySent(document),
          leftFormEmpty: extracted.some((f) => f.required && !f.value.trim()),
          answers: collectApplicationAnswers(scoped, true),
          ...(manualFields.length ? { manualFields } : {}),
        } satisfies RuntimeMessage)
        .catch(() => {});
      if (triggerReceiptImmediate) {
        notifyPanel();
      }
    };
    const scheduleObservation = debounce(() => emitObservation(false), 180);

    let lastSubmitCaptureAt = 0;
    const emitSubmitting = (formEl: HTMLFormElement | null) => {
      if (isNextkinhrOrigin(location.origin)) return;
      const now = Date.now();
      if (now - lastSubmitCaptureAt < 800) return;
      const form = formEl ? pageForms(document).indexOf(formEl) : -1;
      if (formEl && form < 0) return;
      const extracted = extractForm(document);
      const scoped = form >= 0 ? extracted.filter((field) => field.form === form) : extracted;
      if (!scoped.length && form < 0) return;
      lastSubmitCaptureAt = now;
      const answers = collectApplicationAnswers(scoped, true);
      const manualFields = scoped
        .filter((f) => f.userEdited && !f.invalid && f.value.trim())
        .map((f) => Object.assign({}, f, { frame: 0 }));
      void browser.runtime.sendMessage({
        kind: 'APPLICATION_SUBMITTING',
        form,
        answers,
        page: observeApplicationPage(document),
        ...(manualFields.length ? { manualFields } : {}),
      } satisfies RuntimeMessage).catch(() => {});
      setTimeout(() => checkReceiptNow(), 250);
      setTimeout(() => checkReceiptNow(), 900);
      setTimeout(() => checkReceiptNow(), 1800);
    };
    const onFormSubmit = (event: Event) => {
      if (!(event.target instanceof HTMLFormElement) || event.target.getRootNode() !== event.currentTarget) return;
      emitSubmitting(event.target);
    };
    const onSubmitButtonClick = (event: Event) => {
      if (!event.isTrusted || isNextkinhrOrigin(location.origin)) return;
      const el = event.composedPath()[0];
      if (!(el instanceof Element)) return;
      const btn = el.closest('button, input[type="submit"]');
      if (!btn) return;
      const text = (btn instanceof HTMLInputElement ? btn.value : btn.textContent ?? '').replace(/\s+/g, ' ').trim();
      const isSubmitControl =
        btn.matches('input[type="submit"], button[type="submit"]') ||
        /^(?:submit(?:\s+application)?|apply(?:\s+now)?|send\s+application|finish(?:\s+&\s+submit)?)$/i.test(text);
      if (!isSubmitControl) return;
      emitSubmitting(btn.closest('form'));
    };
    document.addEventListener('click', onSubmitButtonClick, true);

    // A form the page renders later — the next step of an ATS application, an
    // "Apply" button expanding one in place — arrives with no page load and no
    // typing, so neither the panel's tab listeners nor the two above would ever
    // notice it.
    //
    let previousStep: string | undefined;
    const announceIfStepChanged = debounce(() => {
      const current = stepSignature();
      if (current === previousStep) return;
      previousStep = current;
      emitObservation(false);
      notifyPanel();
    }, FORM_CHANGE_QUIET_MS);
    // LinkedIn closing the posting (its apply button disabled, a notice added) adds no control,
    // yet the panel must stop offering to tailor; so that state is announced on its own.
    let postingClosed = onLinkedIn && linkedInPostingClosed(document);
    let receiptEvidence = applicationReceiptEvidence(document);
    const checkReceiptNow = () => {
      const evidence = applicationReceiptEvidence(document);
      if (evidence === receiptEvidence) return;
      receiptEvidence = evidence;
      emitObservation(true);
    };
    const announceIfReceiptChanged = debounce(checkReceiptNow, 120);
    const confirmationNodeSelector =
      '[role="dialog"], dialog[open], [role="alert"], [role="status"], [aria-live], .artdeco-modal, [class*="confirm" i], [id*="confirm" i], [class*="toast" i], [class*="snackbar" i]';
    const maybeConfirmationMutation = (node: Node) =>
      node instanceof Element &&
      (node.matches(confirmationNodeSelector) || node.querySelector(confirmationNodeSelector) !== null);
    const announceIfClosedChanged = debounce(() => {
      const closed = linkedInPostingClosed(document);
      if (closed === postingClosed) return;
      postingClosed = closed;
      notifyPanel();
    }, FORM_CHANGE_QUIET_MS);
    const observer = new MutationObserver((records) => {
      if (onLinkedIn) announceIfClosedChanged();
      let urgentReceiptCheck = false;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (maybeConfirmationMutation(node)) urgentReceiptCheck = true;
          if (node instanceof Element && (node.shadowRoot || node.childElementCount)) {
            if (observeFormRoots(node.shadowRoot ?? node)) announceIfStepChanged();
          }
        }
        const element = record.target instanceof Element ? record.target : record.target.parentElement;
        if (element && element.matches(confirmationNodeSelector)) urgentReceiptCheck = true;
        if ((record.type === 'attributes' && holdsControl(record.target)) ||
            element?.closest('label, legend, [role="heading"], option') ||
            [...record.addedNodes, ...record.removedNodes].some(holdsControl)) {
          announceIfStepChanged();
        }
      }
      if (urgentReceiptCheck) checkReceiptNow();
      else announceIfReceiptChanged();
    });
    const options: MutationObserverInit = {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'readonly', 'aria-readonly', 'open', 'hidden', 'inert', 'aria-hidden', 'aria-label', 'aria-labelledby', 'required', 'aria-required', 'contenteditable'],
    };
    function observeFormRoots(root: Document | ShadowRoot | Element) {
      let found = false;
      for (const scope of formRoots(root)) {
        if (scope instanceof Element) continue;
        found = true;
        observer.observe(scope, options);
        scope.addEventListener('submit', onFormSubmit, true);
      }
      return found;
    }
    observeFormRoots(document);
    if (isNextkinhrOrigin(location.origin)) {
      window.addEventListener('message', (event) => {
        if (event.source !== window || event.origin !== location.origin) return;
        const data = event.data as { type?: string; candidateId?: string | null; version?: number | null } | null;
        if (data?.type === 'NEXTKIN_PROFILE_SAVED') {
          void browser.runtime
            .sendMessage({
              kind: 'PROFILE_UPDATED',
              candidateId: data.candidateId ?? null,
              version: typeof data.version === 'number' ? data.version : null,
            } satisfies RuntimeMessage)
            .catch(() => {});
        }
      });
    }
    window.addEventListener('popstate', () => {
      emitObservation(false);
    });
    window.addEventListener('hashchange', () => {
      emitObservation(false);
    });
    window.addEventListener('pagehide', () => {
      emitObservation(false);
    });
    // A full navigation can finish before the new frame's message listener is ready.
    emitObservation(false);
    notifyPanel();
  },
});
