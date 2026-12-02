import { pageForms } from './formDom';
/**
 * The four primitives that drive a custom-widget combobox the way a person does:
 * open it, read what it actually offers, choose one, confirm what got committed.
 * Writing text into such a widget commits whatever its listbox happens to
 * highlight — the spike's "Norfolk Island" for a question wanting "No" — so
 * `fill_simple` refuses them and these primitives replace it.
 *
 * Pure over the Document, like `form.ts`, but asynchronous: a widget re-renders
 * when its framework decides to, not when the event is dispatched, so opening and
 * selecting must be *awaited* rather than dispatched-and-read.
 */

import type { ComboboxReply, ComboboxStep } from './protocol';
import { collectQuestions, formIndex, questionsById, setNativeValue } from './form';
import { comboListbox, comboOptionNodes, comboQueries, comboSearchInput, displayedValues, isComboWidget, isLocationRejection, isOnScreen, shownText } from './comboWidget';
import { normalizeLabel } from './fieldKeys';
import { assertNever } from './utils';

/**
 * `ambiguous` is shared by all four: a label that addresses several widgets
 * cannot say which one is meant. Greenhouse asks School / Degree / Discipline
 * once per education row, so answering for the first would report row 1's value
 * as row 2's — a success claimed for a field still empty.
 */
export type OpenStatus = 'opened' | 'did_not_open' | 'not_found' | 'ambiguous';
export type OptionsStatus = 'open' | 'not_open' | 'not_found' | 'ambiguous';
export type SelectStatus = 'selected' | 'submenu_opened' | 'did_not_commit' | 'no_option' | 'not_open' | 'not_found' | 'ambiguous';
export type VerifyStatus = 'verified' | 'mismatch' | 'empty' | 'not_found' | 'ambiguous';

/** How long a widget gets to re-render before it counts as unresponsive. */
const SETTLE_MS = 1000;
const OPEN_PROBE_MS = 250;
const QUERY_WAIT_MS = 2000;
const POLL_MS = 25;

/** The option texts each widget offered when `select` last read it, normalised. */
const offered = new WeakMap<Element, string[]>();
const nestedSearchInputs = new WeakMap<Element, HTMLInputElement>();

/**
 * Reveals the widget's listbox. Reports `did_not_open` rather than assuming, so
 * the agent stops instead of acting blind on a widget it cannot drive.
 */
export async function open(doc: Document, label: string, form?: number, fieldId?: string): Promise<{ status: OpenStatus }> {
  const found = findWidget(doc, label, form, fieldId);
  if (!found.widget) return { status: found.status };
  const widget = found.widget;
  if (isOpen(widget)) return { status: 'opened' };

  if (widget instanceof HTMLElement && typeof widget.focus === 'function') {
    widget.focus({ preventScroll: true });
  }
  press(widget);
  if (await settle(() => isOpen(widget), OPEN_PROBE_MS)) return { status: 'opened' };

  const wrapper = widget.closest('[class*="control" i], [role="combobox"]:not(input)') ?? widget.parentElement;
  if (wrapper && wrapper !== widget) {
    press(wrapper);
    if (await settle(() => isOpen(widget), OPEN_PROBE_MS)) return { status: 'opened' };
  }
  if (typeof KeyboardEvent === 'function') {
    widget.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true, composed: true }));
    if (await settle(() => isOpen(widget), SETTLE_MS)) return { status: 'opened' };
  }
  return { status: 'did_not_open' };
}

/**
 * What the open widget currently offers — the evidence the agent chooses from.
 * A closed widget and an open one offering nothing are reported apart, because
 * their remedies differ: the first needs opening, while the second is a typeahead
 * that fetches its options over the network and is out of scope.
 */
export function options(doc: Document, label: string, form?: number, fieldId?: string): { status: OptionsStatus; options: string[]; multiple?: boolean } {
  const { widget, status } = findWidget(doc, label, form, fieldId);
  if (!widget) return { status, options: [] };
  if (!isOpen(widget)) return { status: 'not_open', options: [] };
  const multiple = comboListbox(widget)?.getAttribute('aria-multiselectable') === 'true';
  return { status: 'open', options: comboOptionNodes(widget).map(shownText).filter(Boolean), ...(multiple ? { multiple } : {}) };
}

/**
 * Commits an offered option by acting on the option itself. A value the widget
 * does not offer commits nothing: approximating it is how a question wanting
 * "No" ends up holding "Norfolk Island".
 */
export async function select(doc: Document, label: string, value: string, form?: number, onlyEmpty?: boolean, expectedSelections?: string[], fieldId?: string): Promise<{ status: SelectStatus; options?: string[] }> {
  const found = findWidget(doc, label, form, fieldId);
  if (!found.widget) return { status: found.status };
  const widget = found.widget;
  if (!isOpen(widget)) return { status: 'not_open' };
  if (onlyEmpty && displayedValues(widget).length) return { status: 'did_not_commit' };
  if (expectedSelections?.length) {
    const committed = displayedValues(widget);
    if (comboListbox(widget)?.getAttribute('aria-multiselectable') !== 'true' ||
        committed.length !== expectedSelections.length ||
        expectedSelections.some((choice) => !committed.includes(choice))) return { status: 'did_not_commit' };
  }

  const nodes = comboOptionNodes(widget);
  const previousNormalized = nodes.map((o) => normalizeLabel(shownText(o)));
  offered.set(widget, previousNormalized);
  const matches = nodes.filter((o) => normalizeLabel(shownText(o)) === normalizeLabel(value));
  const option = matches.length === 1 ? matches[0] : undefined;
  if (!option) return { status: 'no_option' };

  if (typeof (option as HTMLElement).scrollIntoView === 'function') {
    (option as HTMLElement).scrollIntoView({ block: 'nearest' });
  }
  const previousSignature = previousNormalized.join('\u0001');
  press(option);
  // Waiting for the widget to settle is what makes a following `verify` read the
  // committed value rather than the state before the commit landed.
  const settled = await settle(() => {
    if (!isOpen(widget) || displayedValues(widget).includes(value)) return true;
    const nextSig = comboOptionNodes(widget).map((o) => normalizeLabel(shownText(o))).join('\u0001');
    return Boolean(nextSig) && nextSig !== previousSignature;
  });
  if (!isOpen(widget) || displayedValues(widget).includes(value)) return { status: 'selected' };
  if (!displayedValues(widget).length && isOpen(widget)) {
    const nextOptions = comboOptionNodes(widget).map(shownText).filter(Boolean);
    const nextSignature = nextOptions.map(normalizeLabel).join('\u0001');
    if (nextOptions.length > 0 && nextSignature !== previousSignature) {
      return { status: 'submenu_opened', options: nextOptions };
    }
  }
  // A widget still open and displaying nothing did not take the click — most
  // likely it wants trusted input. Saying `selected` would hand the caller a
  // commit that never happened; *which* value arrived is still `verify`'s call.
  if (!settled || !displayedValues(widget).length) return { status: 'did_not_commit' };
  return { status: 'selected' };
}

/**
 * Reads back what the widget now holds, as the widget itself displays it, and
 * says whether that is what was asked for.
 *
 * The comparison is containment in one direction — the committed text must sit
 * inside the chosen option — because a widget may legitimately display a
 * shortened form: the live phone-code widget commits "+358" for the option
 * "Åland Islands +358". The other direction looks equally reasonable and is
 * quietly wrong, since "No" sits inside "Norfolk Island" and would reinstate the
 * exact failure these primitives exist to prevent.
 *
 * Containment is not enough on its own: a committed text that is itself another
 * whole option ("Niger" for "Nigeria") is a different answer, not a short form.
 */
export function verify(doc: Document, label: string, expected: string, form?: number, exact?: boolean, fieldId?: string): { status: VerifyStatus; committed: string } {
  const { widget, status } = findWidget(doc, label, form, fieldId);
  if (!widget) return { status, committed: '' };

  const committed = displayedValues(widget);
  if (!committed.length) return { status: 'empty', committed: '' };
  // A multi-select widget renders one chip per choice, so the pick is confirmed
  // when any of them accounts for it; reading only the first would report a
  // correct second pick as a failure.
  const wanted = normalizeLabel(expected);
  const others = offered.get(widget) ?? [];
  const matches = committed.some((shown) => {
    const text = normalizeLabel(shown);
    return text === wanted || (!exact && !others.includes(text) && wanted.includes(text));
  });
  return { status: matches ? 'verified' : 'mismatch', committed: committed.join(', ') };
}

/**
 * Runs one step against this document. The content script is a relay, so the
 * mapping from a wire step to a primitive lives here where it is tested; a frame
 * that does not hold the widget answers `not_found` and the background relay
 * keeps whichever frame does.
 */
export async function runStep(doc: Document, step: ComboboxStep): Promise<ComboboxReply> {
  switch (step.action) {
    case 'open':
      return open(doc, step.label, step.form, step.fieldId);
    case 'options':
      await settle(() => {
        const current = options(doc, step.label, step.form, step.fieldId);
        return current.status !== 'open' || current.options.length > 0;
      });
      return options(doc, step.label, step.form, step.fieldId);
    case 'select':
      return select(doc, step.label, step.value, step.form, step.onlyEmpty, step.expectedSelections, step.fieldId);
    case 'verify':
      return verify(doc, step.label, step.value, step.form, step.exact, step.fieldId);
    case 'query': {
      const { widget } = findWidget(doc, step.label, step.form, step.fieldId);
      if (!widget) return { status: 'not_searchable' };
      const isDirectInput = widget instanceof HTMLInputElement;
      if (!isDirectInput) {
        if (!isOpen(widget)) {
          press(widget);
          await settle(() => isOpen(widget), OPEN_PROBE_MS);
        }
      }
      const searchInput = isDirectInput ? widget : comboSearchInput(widget);
      const ownedQuery = searchInput ? comboQueries.get(searchInput) : undefined;
      if (
        !searchInput ||
        searchInput.readOnly ||
        searchInput.disabled ||
        (searchInput.value && ownedQuery !== searchInput.value) ||
        displayedValues(widget).length
      ) {
        return { status: 'not_searchable' };
      }
      if (!isDirectInput) nestedSearchInputs.set(widget, searchInput);
      comboQueries.set(searchInput, step.value);
      searchInput.focus({ preventScroll: true });
      if (isDirectInput && !isOpen(widget)) press(widget);
      setNativeValue(searchInput, step.value);
      if (typeof KeyboardEvent === 'function') {
        searchInput.dispatchEvent(
          new KeyboardEvent('keyup', {
            bubbles: true,
            cancelable: true,
            composed: true,
            key: step.value.slice(-1) || 'Unidentified',
          }),
        );
        if (!isOpen(widget) && comboOptionNodes(widget).length === 0) {
          searchInput.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true, composed: true }),
          );
        }
      }
      const waitBudget = step.waitMs ? Math.min(4000, Math.max(QUERY_WAIT_MS, step.waitMs)) : QUERY_WAIT_MS;
      await waitForCondition(doc, () => readyOptionNodes(widget).length > 0, waitBudget);
      return { status: 'queried' };
    }
    case 'clear': {
      const { widget } = findWidget(doc, step.label, step.form, step.fieldId);
      const targetInput =
        widget instanceof HTMLInputElement
          ? widget
          : widget
            ? nestedSearchInputs.get(widget)
            : undefined;
      if (widget && targetInput) {
        const query = comboQueries.get(targetInput);
        if (query !== undefined && targetInput.value === query && !displayedValues(widget).length) {
          setNativeValue(targetInput, '');
        }
        if (query !== targetInput.value) comboQueries.delete(targetInput);
      }
      return { status: 'cleared' };
    }
    default:
      return assertNever(step.action);
  }
}

/** The custom-widget combobox carrying `label`, or null when none does. A
 *  `fieldId` addresses one question even when several share the same label. */
function findWidget(
  doc: Document,
  label: string,
  form?: number,
  fieldId?: string,
): { widget: Element | null; status: 'not_found' | 'ambiguous' } {
  const forms = form === undefined ? [] : pageForms(doc);
  const byId = fieldId ? questionsById(doc).get(fieldId) : undefined;
  const candidates = fieldId ? (byId ? [byId] : []) : collectQuestions(doc);
  const widgets = candidates
    .filter((q) => normalizeLabel(q.label) === normalizeLabel(label))
    .map((q) => q.controls[0])
    .filter((control) => form === undefined || formIndex(control, forms) === form)
    .filter(isComboWidget);

  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- guarded by the length check above: index 0 exists
  if (widgets.length === 1) return { widget: widgets[0]!, status: 'not_found' };
  return { widget: null, status: widgets.length > 1 ? 'ambiguous' : 'not_found' };
}

/**
 * Whether the widget is showing its listbox.
 *
 * A widget that states `aria-expanded` is taken at its word: several libraries
 * keep the listbox in the DOM and hide it, so its mere presence means nothing —
 * treating that as open would report a full option list for a widget nobody
 * opened. Only where the widget makes no such claim does the listbox's own
 * visibility decide.
 */
function isOpen(widget: Element): boolean {
  const expanded = expandedState(widget);
  if (expanded !== null) return expanded === 'true';
  const listbox = comboListbox(widget);
  return listbox !== null && isOnScreen(listbox);
}

/**
 * The widget's own `aria-expanded`, wherever it puts it. ARIA 1.1's combobox
 * pattern places the role and the state on a wrapper around the input, so
 * reading the input alone misses it. Only a combobox ancestor is consulted — a
 * collapsible form section also carries `aria-expanded` and says nothing about
 * this widget.
 */
function expandedState(widget: Element): string | null {
  if (widget.hasAttribute('aria-expanded')) return widget.getAttribute('aria-expanded');
  const owner = widget.closest(
    '[role="combobox"][aria-expanded], [aria-haspopup="listbox"][aria-expanded], [aria-autocomplete][aria-expanded]',
  );
  return owner?.getAttribute('aria-expanded') ?? null;
}

/**
 * The pointer sequence a real click produces, dispatched on the element itself:
 * a widget's handler sits on an ancestor and events bubble, so this reaches it
 * without having to guess which ancestor is the widget's "control" by class name.
 */
function press(el: Element): void {
  if (typeof PointerEvent === 'function') {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true }));
  }
  for (const type of ['mousedown', 'mouseup', 'click']) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0 });
    // A custom trigger implemented as a button without a type defaults to submit.
    const button = el.closest('button');
    if (type === 'click' && ((button && button.type !== 'button') || el.closest('a[href]'))) {
      event.preventDefault();
    }
    el.dispatchEvent(event);
  }
}

function readyOptionNodes(widget: Element): Element[] {
  return comboOptionNodes(widget).filter((node) => {
    const text = shownText(node);
    return Boolean(text) && !/^loading[.…\s]*$/i.test(text) && !isLocationRejection(text);
  });
}

/** Waits for a condition the widget's framework may only satisfy on a later tick. */
async function settle(holds: () => boolean, maxMs: number = SETTLE_MS): Promise<boolean> {
  for (let waited = 0; waited < maxMs; waited += POLL_MS) {
    if (holds()) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return holds();
}

/** Waits via MutationObserver until `holds()` becomes true or `timeoutMs` elapses. */
async function waitForCondition(doc: Document, holds: () => boolean, timeoutMs: number): Promise<boolean> {
  if (holds()) return true;
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof MutationObserver !== 'function') {
    for (let waited = 0; waited < timeoutMs; waited += POLL_MS) {
      if (holds()) return true;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return holds();
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(holds()), timeoutMs);
    const observer = new MutationObserver(() => {
      if (holds()) finish(true);
    });
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(result);
    };
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    if (holds()) finish(true);
  });
}
