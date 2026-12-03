import { idRoot } from './formDom';
// How a custom combobox widget is recognised and read — its listbox, its option nodes,
// the values it displays — split out of form.ts.
import type { Fillable } from './form';

/**
 * The options a custom-widget combobox is offering right now, read from the
 * listbox the widget itself points at. Addressing it by `aria-controls`/
 * `aria-owns` rather than sweeping the page for `[role=option]` is what keeps a
 * form of 27 widgets honest: a closed widget owns no listbox, so it reports
 * nothing instead of inheriting an open neighbour's countries.
 *
 * A react-select renders its listbox only once opened, so this is empty for one
 * that is closed — the agent reaches for `combobox.open` in that case.
 */
export function comboOptions(el: Element): string[] {
  return comboOptionNodes(el).map(collapseText).filter(Boolean);
}

/**
 * The option elements a widget is offering, for a caller that must click one.
 * Options the user cannot see are left out, on the same grounds as hidden
 * controls: a widget keeping a stale list behind `display:none` is not offering
 * it, and neither reading nor clicking it would be honest.
 */
export function comboOptionNodes(el: Element): Element[] {
  const listbox = comboListbox(el);
  if (!listbox) return [];
  const ariaOptions = Array.from(listbox.querySelectorAll('[role="option"]'));
  const rawOptions = ariaOptions.length
    ? ariaOptions
    : Array.from(
        listbox.querySelectorAll(
          '[class*="option" i]:not([role]):not([class*="no-options" i]):not([class*="noOptions" i]):not([class*="menu-notice" i])',
        ),
      );
  return rawOptions.filter(
    (option) => option.getAttribute('aria-disabled') !== 'true' &&
      !(option instanceof HTMLButtonElement && option.type === 'submit' && option.form) &&
      isOnScreen(option),
  );
}

/**
 * The listbox a widget declares as its own, or null when it names none.
 *
 * `aria-controls` is an id *list*, and a widget may well point at a live-region
 * status node alongside its listbox — so the ids are resolved individually and
 * the one that actually looks like a listbox wins. Resolving the whole attribute
 * as a single id finds nothing, which would report an open widget as offering
 * no options.
 */
export function comboListbox(el: Element): Element | null {
  const owner = el.closest(COMBO_WIDGET);
  const root = idRoot(el);
  const doc = el.ownerDocument;
  const resolveById = (id: string): HTMLElement | null => {
    const local = root.getElementById(id);
    if (local) return local;
    return root !== doc ? doc.getElementById(id) : null;
  };
  const ids = [el, owner].flatMap((node) =>
    [node?.getAttribute('aria-controls'), node?.getAttribute('aria-owns')].flatMap((value) => value?.split(/\s+/) ?? []),
  ).filter(Boolean);
  const named = ids.map(resolveById).filter((node): node is HTMLElement => !!node);
  const listbox = named.find((n) => n.getAttribute('role') === 'listbox' || n.querySelector('[role="option"]'));
  if (listbox) return listbox;
  const ownerBox = owner?.querySelector('[role="listbox"]');
  if (ownerBox) return ownerBox;
  if (el.id) {
    const reactSelectBox = resolveById(`react-select-${el.id}-listbox`);
    if (reactSelectBox) return reactSelectBox;
  }
  for (let box = el.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth++) {
    if (box.matches('form, body, [role="dialog"]') || hasOtherWidget(box, el)) break;
    const localBox = box.querySelector('[role="listbox"]');
    if (localBox) return localBox;
  }
  const expanded = el.getAttribute('aria-expanded') === 'true' || owner?.getAttribute('aria-expanded') === 'true';
  if (expanded) {
    const otherExpanded = Array.from(doc.querySelectorAll('[aria-expanded="true"]')).some(
      (candidate) =>
        candidate !== el &&
        candidate !== owner &&
        !candidate.contains(el) &&
        !el.contains(candidate) &&
        candidate.matches(COMBO_WIDGET),
    );
    if (otherExpanded) return null;
    const scopeRoot = root instanceof Document ? root.body ?? root.documentElement : doc.body ?? doc.documentElement;
    const visiblePortals = Array.from(scopeRoot?.querySelectorAll('[role="listbox"]') ?? []).filter((candidate) => {
      if (!isOnScreen(candidate)) return false;
      const candidateOwner = candidate.closest(COMBO_WIDGET);
      if (candidateOwner && candidateOwner !== el && candidateOwner !== owner && !candidateOwner.contains(el)) {
        return false;
      }
      return true;
    });
    if (visiblePortals.length === 1) return visiblePortals[0] ?? null;
  }
  return null;
}

/**
 * Resolves an editable search `<input>` owned by an opened button-triggered
 * dropdown popup (e.g., Workday, Ashby, Select2). Never selects an unrelated
 * search input elsewhere on the page.
 */
export function comboSearchInput(el: Element): HTMLInputElement | null {
  const owner = el.closest(COMBO_WIDGET);
  const root = idRoot(el);
  const doc = el.ownerDocument;
  const resolveById = (id: string): HTMLElement | null => {
    const local = root.getElementById(id);
    if (local) return local;
    return root !== doc ? doc.getElementById(id) : null;
  };
  const listbox = comboListbox(el);
  const containers: Element[] = [];
  if (listbox) {
    const popup = listbox.closest('[role="dialog"], [data-automation-id*="popup" i], [class*="menu" i], [class*="dropdown" i], [class*="popover" i]');
    if (popup && !popup.matches('form, body')) containers.push(popup);
    containers.push(listbox);
  }
  const ids = [el, owner].flatMap((node) =>
    [node?.getAttribute('aria-controls'), node?.getAttribute('aria-owns')].flatMap((value) => value?.split(/\s+/) ?? []),
  ).filter(Boolean);
  for (const id of ids) {
    const controlled = resolveById(id);
    if (controlled && !containers.includes(controlled)) containers.push(controlled);
  }
  for (const container of containers) {
    if (!isOnScreen(container)) continue;
    const inputs = Array.from(
      container.querySelectorAll<HTMLInputElement>(
        'input[type="search"], input[type="text"], input:not([type]), input[role="searchbox"], input[role="combobox"]',
      ),
    ).filter((input) => !input.disabled && !input.readOnly && isOnScreen(input) && input !== el);
    if (inputs.length === 1) return inputs[0] ?? null;
  }
  return null;
}

function collapseText(el: Element): string {
  return collapse(el.textContent);
}

/**
 * True when the element is on screen for the user; see `isHidden`. A widget's
 * menu is routinely hidden with `visibility` or `opacity` rather than `display`,
 * which `checkVisibility` ignores unless asked, so those are checked explicitly.
 */
export function isOnScreen(el: Element): boolean {
  if (el.closest('[hidden]')) return false;
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;

  const view = el.ownerDocument.defaultView;
  if (!view) return true;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (style.opacity === '0') return false;
  }
  return true;
}

/**
 * True when the control is the text input of a custom dropdown widget
 * (react-select and friends) rather than a plain field. Such a widget ignores a
 * written value and commits whatever its own listbox highlights — the spike's
 * "Norfolk Island instead of No" failure — so the simple filler must skip it.
 * Detected by the ARIA the widgets expose; a native <select> is never one.
 */
export function isComboWidget(el: Fillable): boolean {
  if (el instanceof HTMLSelectElement) return false;
  return el.matches(COMBO_WIDGET) || (el instanceof HTMLInputElement && !!el.closest(COMBO_WIDGET));
}

/**
 * The ways a widget declares itself a combobox. One constant because anything that
 * reads *around* a widget (`displayedValues`) must recognise the same set as
 * `isComboWidget`: a guard counting only `[role=combobox]` would walk straight past
 * a neighbour that says `aria-haspopup="listbox"` instead, and report that
 * neighbour's value.
 */
const COMBO_WIDGET = '[role="combobox"], [aria-autocomplete], [aria-haspopup="listbox"]';
export const COMBO_TRIGGER = '[role="combobox"], [aria-haspopup="listbox"]';
export const comboQueries = new WeakMap<HTMLInputElement, string>();

export function isChoicePlaceholder(text: string): boolean {
  return /^(?:(?:please\s+)?(?:select|choose)(?:\s+(?:one|an?\s+option|(?:a|an|your)\s+[a-z][a-z\s]{1,24}|country|state|location|university|school|college|degree|major|employer|company|option|role))?|[-–—]+)\s*(?:\.{2,}|…)?$/i.test(text);
}

// react-select's rendered value and placeholder, by the emotion class names it
// generates. Only the *reading* path guesses at class names; see displayedValue.
const VALUE_NODE = '[class*="singleValue"], [class*="single-value"], [class*="multiValue"], [class*="multi-value"]';

const PLACEHOLDER_NODE = '[class*="placeholder"]';

export function isLocationRejection(text: string | null): boolean {
  return /^(?:no (?:matching )?locations? found\b|try entering a different location\b)/i.test(collapse(text));
}

function hasLocationRejection(widget: Element): boolean {
  const described = widget.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
  if (described.some((id) => {
    const node = idRoot(widget).getElementById(id);
    return node && isLocationRejection(node.textContent) && isOnScreen(node);
  })) return true;

  for (let parent = widget.parentElement, depth = 0; parent && depth < 4; parent = parent.parentElement, depth++) {
    if (parent.matches('form, body') || hasOtherWidget(parent, widget)) break;
    if (Array.from(parent.querySelectorAll('[role="status"], [role="alert"], [aria-live], [class*="noOptions"], div, span, p'))
      .some((node) => isLocationRejection(node.textContent) && isOnScreen(node))) return true;
  }
  return false;
}

function hasOtherWidget(container: Element, widget: Element): boolean {
  return Array.from(container.querySelectorAll(COMBO_WIDGET))
    .some((candidate) => !candidate.contains(widget) && !widget.contains(candidate));
}

/**
 * The values the widget displays — one per chip on a multi-select, empty when it
 * displays none.
 *
 * A react-select keeps its committed value in its own markup — the input's
 * `value` is empty even after a successful commit — so this walks up from the
 * widget looking for the rendered value. It stops the moment the subtree holds a
 * second combobox, which is what makes reporting a *neighbour's* value
 * impossible: on a form of 27 widgets that would be a success reported for a
 * write that never happened. The count uses `COMBO_WIDGET`, the same set
 * `isComboWidget` accepts, so a neighbour declaring itself by `aria-haspopup`
 * rather than `role` still stops the walk.
 */
export function displayedValues(widget: Element): string[] {
  if (widget.getAttribute('aria-invalid') === 'true' || hasLocationRejection(widget)) return [];
  const expanded = widget.getAttribute('aria-expanded') ??
    widget.closest('[role="combobox"][aria-expanded]')?.getAttribute('aria-expanded');
  const listbox = comboListbox(widget);
  const selected = listbox?.querySelectorAll('[role="option"][aria-selected="true"]');
  if (selected?.length && (expanded !== 'true' || listbox?.getAttribute('aria-multiselectable') === 'true')) {
    return Array.from(selected, shownText).filter(Boolean);
  }
  if (widget.matches(COMBO_TRIGGER) && !(widget instanceof HTMLInputElement) &&
      !widget.querySelector('input:not([type="hidden"])')) {
    const copy = widget.cloneNode(true) as Element;
    copy.querySelectorAll('[role="listbox"], [aria-live]').forEach((node) => node.remove());
    const text = shownText(copy);
    return text && !isChoicePlaceholder(text) && !widget.hasAttribute('data-placeholder') ? [text] : [];
  }
  for (let el = widget.parentElement; el; el = el.parentElement) {
    if (hasOtherWidget(el, widget)) return [];
    const shown = Array.from(el.querySelectorAll(VALUE_NODE));
    if (shown.length) return shown.map(shownText).filter(Boolean);
    // A visible placeholder means the widget is showing "Select…", not an answer.
    if (el.querySelector(PLACEHOLDER_NODE)) return [];
  }
  if (widget instanceof HTMLInputElement && widget.value.trim() &&
      widget.value !== comboQueries.get(widget) &&
      expanded !== 'true') {
    return [widget.value.trim()];
  }
  return [];
}

/** An element's text as a person reads it: whitespace collapsed, ends trimmed. */
export function shownText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function collapse(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}
