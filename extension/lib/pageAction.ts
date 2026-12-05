/**
 * The button that moves an application on: the wizard's Next, or the final Submit.
 *
 * Next may be pressed from the panel. Submit is only ever shown to the candidate —
 * sending an application stays their own click.
 */

import { collapse, isOnScreen } from './comboWidget';
import { easyApplyAction, easyApplyDialog } from './easyApply';
import { queryFormDom } from './formDom';

export interface PageAction {
  kind: 'next' | 'submit';
  label: string;
}

const NEXT_LABEL = /^(?:next|continue|save\s*(?:&|and)\s*(?:continue|next)|next step|review(?: application)?)\s*[→›»>]?$/i;
const SUBMIT_LABEL =
  /^(?:submit(?: (?:my |your |job )?(?:application|form))?|submit now|send (?:my |your )?application|finish(?: (?:&|and) submit)?|apply(?: now| for (?:this )?(?:job|position|role))?)\s*[→›»>]?$/i;
const NOT_SUBMIT =
  /\b(?:search|subscribe|sign|log ?in|register|filter|upload|attach|add|remove|delete|back|previous|cancel|save|close|reset|clear)\b/i;
const OUTSIDE_THE_FORM = 'nav, header, [aria-label*="pagination" i], [class*="carousel" i], [class*="pagination" i]';

function buttonLabel(el: Element): string {
  const text = el instanceof HTMLInputElement ? el.value : el.textContent;
  return collapse(text) || collapse(el.getAttribute('aria-label'));
}

/** The `<form>` carrying the most controls: the application, beside any search or signup box. */
function mainForm(doc: Document): HTMLFormElement | null {
  let best: HTMLFormElement | null = null;
  let size = 0;
  for (const form of queryFormDom<HTMLFormElement>(doc, 'form')) {
    const count = form.querySelectorAll('input:not([type="hidden"]), select, textarea').length;
    if (count > size) {
      best = form;
      size = count;
    }
  }
  return best;
}

export function findPageAction(doc: Document): (PageAction & { element: HTMLElement }) | null {
  const dialog = easyApplyDialog(doc);
  if (dialog) {
    const action = easyApplyAction(dialog);
    if (!action || action.kind === 'unknown' || action.button.disabled) return null;
    return { kind: action.kind === 'advance' ? 'next' : 'submit', label: buttonLabel(action.button), element: action.button };
  }

  const form = mainForm(doc);
  const buttons = queryFormDom<HTMLElement>(
    doc,
    'button, input[type="button"], input[type="submit"], [role="button"]',
  ).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || !isOnScreen(el)) return false;
    const owner = el.closest('form');
    return (!owner || !form || owner === form) && !el.closest(OUTSIDE_THE_FORM) && buttonLabel(el) !== '';
  });
  // The last match: a form's forward action follows any earlier ones.
  const reversed = buttons.toReversed();
  const last = (matches: (el: HTMLElement) => boolean) => reversed.find(matches);

  const next = last((el) => NEXT_LABEL.test(buttonLabel(el)));
  if (next) return { kind: 'next', label: buttonLabel(next), element: next };

  const submit =
    last((el) => SUBMIT_LABEL.test(buttonLabel(el))) ??
    last(
      (el) => form !== null && el.closest('form') === form && el.matches('[type="submit"]') && !NOT_SUBMIT.test(buttonLabel(el)),
    );
  return submit ? { kind: 'submit', label: buttonLabel(submit), element: submit } : null;
}
