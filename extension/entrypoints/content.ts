import { startErrorTelemetry } from '../lib/telemetry';
import { extractSnapshot, hasJobPostingMarkup } from '../lib/scraper';
import { attachSavedResume, clearUserEdited, extractForm, extractUploads, fillByLabel, markUserEdited } from '../lib/form';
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
          const fields = extractForm(document);
          return Promise.resolve<RuntimeMessage>({
            kind: 'FORM',
            snapshotId: fields[0]?.snapshotId,
            fields,
            uploads: extractUploads(document).map((upload) =>
              upload.resume ? Object.assign({}, upload, { documentKey }) : upload,
            ),
            easyApply: easyApplyDialog(document) !== null,
            resumeStep: easyApplyOnResumeStep(document),
            sent: easyApplySent(document),
            applicationPage: observeApplicationPage(document),
            // Rides the form read: it already runs on every page change, and the panel
            // must know before it offers to tailor a CV for this job.
            closed: onLinkedIn && linkedInPostingClosed(document),
          });
        }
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
        case 'COMBOBOX_STEP':
          // The only asynchronous handler here: a widget re-renders when its
          // framework decides to, so the step awaits the result.
          return runStep(document, message.step).then((reply): RuntimeMessage => ({ kind: 'COMBOBOX_REPLY', reply }));
        case 'ATTACH_SAVED_RESUME':
          return Promise.resolve<RuntimeMessage>({
            kind: 'ATTACH_SAVED_RESUME_RESULT',
            status: message.documentKey === documentKey && !isNextkinhrOrigin(location.origin) &&
              (window !== window.top || location.href === message.target.url)
              ? attachSavedResume(document, message.form, message.resume)
              : 'unavailable',
          });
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
          if (el.value.trim()) markUserEdited(el);
          else clearUserEdited(el);
        } else {
          markUserEdited(el);
        }
      }
      announce();
    };
    document.addEventListener('input', onUserControlEvent, true);
    document.addEventListener('change', onUserControlEvent, true);
    const onFormSubmit = (event: Event) => {
      if (!(event.target instanceof HTMLFormElement) || event.target.getRootNode() !== event.currentTarget || isNextkinhrOrigin(location.origin)) return;
      const form = pageForms(document).indexOf(event.target);
      if (form < 0) return;
      const answers = collectApplicationAnswers(extractForm(document).filter((field) => field.form === form), true);
      void browser.runtime.sendMessage({
        kind: 'APPLICATION_SUBMITTING', form, answers, page: observeApplicationPage(document),
      } satisfies RuntimeMessage).catch(() => {});
    };

    // A form the page renders later — the next step of an ATS application, an
    // "Apply" button expanding one in place — arrives with no page load and no
    // typing, so neither the panel's tab listeners nor the two above would ever
    // notice it.
    //
    // A wizard can replace one question with another without changing the control count.
    const stepSignature = () => JSON.stringify([
      extractForm(document).map((f) => [f.fieldId, f.label, f.type, f.widgetType, f.required, f.applicationForm, f.options]),
      extractUploads(document),
    ]);
    let previousStep: string | undefined;
    const announceIfStepChanged = debounce(() => {
      const current = stepSignature();
      if (current === previousStep) return;
      previousStep = current;
      notifyPanel();
    }, FORM_CHANGE_QUIET_MS);
    // LinkedIn closing the posting (its apply button disabled, a notice added) adds no control,
    // yet the panel must stop offering to tailor; so that state is announced on its own.
    let postingClosed = onLinkedIn && linkedInPostingClosed(document);
    let receiptEvidence = applicationReceiptEvidence(document);
    const announceIfReceiptChanged = debounce(() => {
      const evidence = applicationReceiptEvidence(document);
      if (evidence === receiptEvidence) return;
      receiptEvidence = evidence;
      notifyPanel();
    }, FORM_CHANGE_QUIET_MS);
    const announceIfClosedChanged = debounce(() => {
      const closed = linkedInPostingClosed(document);
      if (closed === postingClosed) return;
      postingClosed = closed;
      notifyPanel();
    }, FORM_CHANGE_QUIET_MS);
    const observer = new MutationObserver((records) => {
      if (onLinkedIn) announceIfClosedChanged();
      announceIfReceiptChanged();
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.shadowRoot || node.childElementCount)) {
            if (observeFormRoots(node.shadowRoot ?? node)) announceIfStepChanged();
          }
        }
        const element = record.target instanceof Element ? record.target : record.target.parentElement;
        if ((record.type === 'attributes' && holdsControl(record.target)) ||
            element?.closest('label, legend, [role="heading"], option') ||
            [...record.addedNodes, ...record.removedNodes].some(holdsControl)) {
          announceIfStepChanged();
        }
      }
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
    // A full navigation can finish before the new frame's message listener is ready.
    notifyPanel();
  },
});
