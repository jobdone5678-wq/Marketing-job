// LinkedIn Easy Apply: the application is a native <dialog> rendered by LinkedIn's
// server-driven UI. Its class names are generated hashes, so everything here keys on
// the test ids and the SDUI screen name, which describe what the screen is.

const SENT_RE = /application was sent(?:\s+to\s+([^.!?\n]+))?|candidatura foi enviada|solicitud (?:fue|ha sido) enviada|bewerbung wurde gesendet|candidature a [ée]t[ée] envoy[ée]e/i;

function visibleDialogs(doc: Document): Element[] {
  const selector =
    'dialog[open], [role="dialog"]:not([aria-hidden="true"]):not([hidden]), .artdeco-modal[role="dialog"]:not([aria-hidden="true"]):not([hidden])';
  const results = Array.from(doc.querySelectorAll(selector));
  const seen = new Set<Element>(results);
  const scanShadow = (root: Document | ShadowRoot, depth = 0) => {
    if (depth > 6) return;
    for (const el of Array.from(root.querySelectorAll('*')).slice(0, 1500)) {
      if (el.shadowRoot) {
        for (const hit of el.shadowRoot.querySelectorAll(selector)) {
          if (!seen.has(hit)) {
            seen.add(hit);
            results.push(hit);
          }
        }
        scanShadow(el.shadowRoot, depth + 1);
      }
    }
  };
  scanShadow(doc);
  return results.filter((d) => !(typeof d.closest === 'function' && d.closest('[hidden], [aria-hidden="true"]')));
}

/** The open Easy Apply dialog, or null when the page is not showing one. */
export function easyApplyDialog(doc: Document): Element | null {
  for (const dialog of doc.querySelectorAll<HTMLDialogElement>('dialog[data-testid="dialog"][open]')) {
    if (dialog.querySelector('[data-sdui-screen$=".easyapply.EasyApply"]')) return dialog;
  }
  for (const dialog of visibleDialogs(doc)) {
    if (
      dialog.matches('.jobs-easy-apply-modal') ||
      dialog.querySelector('[data-sdui-screen*="easyapply" i], .jobs-easy-apply-content, [data-test-modal-id="easy-apply-modal"]') !== null ||
      SENT_RE.test(dialog.textContent ?? '')
    ) {
      return dialog;
    }
  }
  return null;
}

/**
 * The resume picker: one radio per CV already stored on LinkedIn, labelled with its
 * file name, one of them chosen in advance. It is not a question the candidate is
 * asked, and listing each file as a field buries the real ones.
 */
export function isStoredResumeChoice(el: Element): boolean {
  return (
    el instanceof HTMLInputElement &&
    el.type === 'radio' &&
    /\.(pdf|docx?|rtf|txt)$/i.test(el.getAttribute('aria-label') ?? '')
  );
}

/**
 * The message Easy Apply shows under a field it rejected, or ''. The field names its
 * helper through `aria-describedby`; the helper always holds the live character
 * counter, and a rejection adds a `<p>` of its own beside it ("Invalid input").
 */
export function easyApplyFieldError(el: Element): string {
  for (const id of (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)) {
    const helper = el.ownerDocument.getElementById(id);
    if (helper?.getAttribute('data-testid') !== 'text-input-helper-text') continue;
    const message = Array.from(helper.children).find((c) => c.tagName === 'P');
    const text = message?.textContent?.trim();
    if (text) return text;
  }
  return '';
}

export type EasyApplyActionKind = 'advance' | 'submit' | 'unknown';

/**
 * The button that moves the dialog on: the last one in its footer (Back sits before
 * it). Found by position, so a step whose button reads in another language is still
 * located. Its kind comes from the text, and any text not recognised is `unknown`:
 * the caller advances only on `advance` and never presses `submit`, so an
 * unrecognised button is left to the candidate rather than guessed.
 */
export function easyApplyAction(dialog: Element): { button: HTMLButtonElement; kind: EasyApplyActionKind } | null {
  const buttons = dialog.querySelectorAll<HTMLButtonElement>('footer button');
  const button = buttons[buttons.length - 1];
  if (!button) return null;
  const text = (button.textContent ?? '').trim();
  let kind: EasyApplyActionKind = 'unknown';
  if (/submit/i.test(text)) kind = 'submit';
  else if (/^(next|continue|review)$/i.test(text)) kind = 'advance';
  return { button, kind };
}

/**
 * Whether the LinkedIn job on screen no longer takes applications. Structural first: the
 * job's own apply button rendered disabled, or the top card's closed notice. The English
 * notice text is only the fallback, for a redesign that renames those hooks.
 * Tailoring a CV for a closed job spends a daily session for nothing, hence the check.
 */
export function linkedInPostingClosed(doc: Document): boolean {
  if (doc.querySelector('.jobs-details-top-card__apply-error')) return true;
  const apply = doc.querySelector('#jobs-apply-button-id, .jobs-apply-button');
  if (apply) return apply.matches(':disabled') || apply.getAttribute('aria-disabled') === 'true';
  // Read in the top card only: a description may say "no longer accepting applications by email".
  return Array.from(doc.querySelectorAll('[class*="top-card"]')).some((card) =>
    /no longer accepting applications/i.test(card.textContent ?? ''),
  );
}

/**
 * Whether the open Easy Apply dialog is on the resume step: the stored-resume radiogroup with
 * the "Upload resume" button right after it. The one step "Attach tailored CV" can act on.
 * Mirrors `easyApplyUploadButtonExpression` (a page script that cannot import this).
 */
export function easyApplyOnResumeStep(doc: Document): boolean {
  const holder = easyApplyDialog(doc)?.querySelector('fieldset[role="radiogroup"]')?.nextElementSibling;
  return !!holder && (holder.matches('button') || holder.querySelector('button') !== null);
}

/**
 * Whether LinkedIn is showing its "application was sent" confirmation. Text, because the
 * screen carries no stable hook; scoped to open dialogs so a job description that says it does
 * not count.
 */
export function easyApplySent(doc: Document): boolean {
  return visibleDialogs(doc).some((d) => SENT_RE.test(d.textContent ?? ''));
}

/** Extracts the employer name from a LinkedIn Easy Apply confirmation dialog (e.g. "Your application was sent to CORA!"). */
export function easyApplySentCompany(doc: Document): string | undefined {
  for (const d of visibleDialogs(doc)) {
    const match = (d.textContent ?? '').match(SENT_RE);
    const company = match?.[1]?.replace(/\s+/g, ' ').trim();
    if (company) return company;
  }
  return undefined;
}
