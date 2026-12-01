/**
 * Field-recognition diagnostic harness.
 *
 * Answers the question behind "the same field works on portal A but not portal
 * B". For a given page (a saved-HTML fixture, or a live DOM) it reports three
 * things, so a "field not recognised" failure is never a mystery:
 *
 *   1. Extracted questions  — what `extractForm` saw, and for each whether its
 *      label maps to a profile key (filled from the candidate) or falls through
 *      to the AI planner (layer 2).
 *   2. Unfillable questions — extracted, but with an empty or duplicated label.
 *      Fills are addressed *by label* (see form.ts), so these cannot be written
 *      even though they were "recognised".
 *   3. EXCLUDED controls    — things on the page that look fillable to a human
 *      but that `collectFillable` never returned, each tagged with *why*. The
 *      interesting bucket is `unsupported-widget`: ARIA widgets the scan
 *      selector doesn't cover (`role=textbox/listbox/switch/spinbutton/...`).
 *      That is the classic layer-1 gap behind a portal-specific miss.
 *      (contenteditable editors ARE covered by collectFillable's EDITOR match.)
 *
 * This module only READS the page; it never fills and never submits.
 *
 * Two honesty caveats when running from saved HTML under happy-dom:
 *   • `isHidden`/visibility rely on layout. A stylesheet-less saved page won't
 *     reproduce a control that the live portal hides with CSS, so a live
 *     "hidden" miss may not show up here. Capture with styles, or diagnose live.
 *   • `outerHTML` does NOT include iframe contents. iCIMS/Taleo render the form
 *     in an iframe; capture must run inside that frame (see diagnose-capture.js).
 *     The report counts iframes so this blind spot is visible.
 */

import { collectFillable, extractForm } from './form';
import { matchFieldKey } from './fieldKeys';

/** Superset of what a human would call a form control — wider than the scan selector. */
const WIDE_CONTROL =
  'input, select, textarea, button, [role="combobox"], [aria-haspopup="listbox"], ' +
  '[role="radio"], [role="checkbox"], [role="textbox"], [role="listbox"], [role="switch"], ' +
  '[role="spinbutton"], [role="slider"], [role="searchbox"], [contenteditable=""], [contenteditable="true"]';

export interface FieldDiagnosis {
  index: number;
  label: string;
  tag: string;
  type: string;
  widgetType?: string;
  required: boolean;
  combo: boolean;
  optionsCount: number;
  matchedKey: string | null;
  /** 'empty' or 'duplicate' when the label can't address a fill; absent otherwise. */
  unfillable?: 'empty' | 'duplicate';
}

export type ExclusionReason =
  | 'unsupported-widget' // contenteditable / role=textbox etc — never a scan candidate
  | 'hidden' // el.hidden, [hidden], or checkVisibility() === false
  | 'disabled'
  | 'file-input'
  | 'skip-type' // hidden/submit/button/reset/image input
  | 'submit-or-reset'
  | 'wrapper' // combobox/choice wrapper whose inner control is the real target
  | 'plain-button' // a non-choice, non-combobox button that isn't a Yes/No pair
  | 'other';

export interface ExcludedControl {
  reason: ExclusionReason;
  guessLabel: string;
  tag: string;
  type: string;
  role: string;
  id: string;
  name: string;
  outerHtml: string;
}

export interface FormDiagnosis {
  fields: FieldDiagnosis[];
  excluded: ExcludedControl[];
  iframes: number;
  summary: {
    questions: number;
    matched: number;
    unmatched: number;
    unfillable: number;
    excluded: number;
    unsupportedWidgets: number;
  };
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function guessLabelFor(el: Element): string {
  const input = el as HTMLElement;
  const id = input.id ?? '';
  const ariaLabel = input.getAttribute('aria-label') ?? '';
  const placeholder = input.getAttribute('placeholder') ?? '';
  const labelledBy = input.getAttribute('aria-labelledby');
  const byId = labelledBy
    ? labelledBy
        .split(/\s+/)
        .map((ref) => text(el.ownerDocument?.getElementById(ref)))
        .filter(Boolean)
        .join(' ')
    : '';
  const nativeLabel = id ? text(el.ownerDocument?.querySelector(`label[for="${CSS.escape(id)}"]`)) : '';
  return (
    ariaLabel ||
    byId ||
    nativeLabel ||
    placeholder ||
    input.getAttribute('name') ||
    id ||
    text(el.closest('label')) ||
    '(no label)'
  );
}

/**
 * Why `collectFillable` would drop this control. A best-effort mirror of the
 * filters in form.ts collectFillable + isHidden — enough to point a fix at the
 * right layer, not a formal proof.
 */
function exclusionReason(el: Element): ExclusionReason {
  // Mirror of collectFillable's base selector (form.ts) — includes the EDITOR
  // (contenteditable) match it now covers, so a real editor is never mislabelled
  // as an unsupported widget. Anything outside this set is a genuine scan gap.
  const scanCandidate = el.matches(
    'input, select, textarea, button, [role="combobox"], [aria-haspopup="listbox"], [role="radio"], [role="checkbox"], ' +
      '[contenteditable="true" i], [contenteditable="plaintext-only" i], [contenteditable=""]',
  );
  if (!scanCandidate) return 'unsupported-widget';

  if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) return 'disabled';
  if ((el as HTMLElement).hidden || el.closest('[hidden]')) return 'hidden';
  if (typeof (el as HTMLElement).checkVisibility === 'function' && !(el as HTMLElement).checkVisibility()) return 'hidden';

  if (el instanceof HTMLInputElement) {
    const t = el.type;
    if (t === 'file') return 'file-input';
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(t)) return 'skip-type';
  }
  if (el instanceof HTMLButtonElement) {
    if (/^(submit|reset)$/i.test(el.getAttribute('type') ?? '')) return 'submit-or-reset';
    return 'plain-button';
  }
  // A combobox/choice shell whose real input sits inside is addressed through
  // that inner control, so the shell itself is meant to be excluded.
  if (el.querySelector('input:not([type="hidden"]), select, textarea')) return 'wrapper';
  return 'other';
}

/** Full recognition report for a document. Read-only. */
export function diagnoseForm(doc: Document): FormDiagnosis {
  const extracted = extractForm(doc);
  const labelCounts = new Map<string, number>();
  for (const f of extracted) labelCounts.set(f.label, (labelCounts.get(f.label) ?? 0) + 1);

  const fields = extracted.map((f): FieldDiagnosis => {
    const field: FieldDiagnosis = {
      index: f.index,
      label: f.label,
      tag: f.tag,
      type: f.type,
      widgetType: f.widgetType,
      required: f.required,
      combo: f.combo,
      optionsCount: f.options?.length ?? 0,
      matchedKey: matchFieldKey(f.label, {
        helperText: f.helperText,
        placeholder: f.placeholder,
        widgetType: f.widgetType,
        type: f.type,
        combo: f.combo,
        options: f.options,
      }),
    };
    if (f.label.trim() === '') field.unfillable = 'empty';
    else if ((labelCounts.get(f.label) ?? 0) > 1) field.unfillable = 'duplicate';
    return field;
  });

  // Layer-1 gap: controls a human sees but collectFillable never returned.
  const kept = new Set<Element>(collectFillable(doc));
  const excluded = Array.from(doc.querySelectorAll(WIDE_CONTROL))
    .filter((el) => !kept.has(el as HTMLElement))
    // Drop the inner controls of a kept wrapper and nested group members, which
    // aren't real misses; keep only elements that stand on their own.
    .filter((el) => !Array.from(kept).some((k) => k !== el && (k.contains(el) || el.contains(k))))
    .map((el): ExcludedControl => {
      const outer = (el as HTMLElement).outerHTML ?? '';
      return {
        reason: exclusionReason(el),
        guessLabel: guessLabelFor(el),
        tag: el.tagName.toLowerCase(),
        type: (el as HTMLInputElement).getAttribute?.('type') ?? '',
        role: el.getAttribute('role') ?? '',
        id: el.id ?? '',
        name: el.getAttribute('name') ?? '',
        outerHtml: outer.length > 200 ? `${outer.slice(0, 200)}…` : outer,
      };
    });

  const matched = fields.filter((f) => f.matchedKey).length;
  return {
    fields,
    excluded,
    iframes: doc.querySelectorAll('iframe').length,
    summary: {
      questions: fields.length,
      matched,
      unmatched: fields.length - matched,
      unfillable: fields.filter((f) => f.unfillable).length,
      excluded: excluded.length,
      unsupportedWidgets: excluded.filter((e) => e.reason === 'unsupported-widget').length,
    },
  };
}

/** Human-readable report for console output. */
export function renderDiagnosis(label: string, d: FormDiagnosis): string {
  const lines: string[] = [];
  const s = d.summary;
  lines.push(`\n══ Field recognition: ${label} ══`);
  lines.push(
    `  questions: ${s.questions} · matched: ${s.matched} · unmatched (→AI): ${s.unmatched} · ` +
      `unfillable: ${s.unfillable} · excluded: ${s.excluded} (unsupported-widget: ${s.unsupportedWidgets})` +
      (d.iframes ? ` · iframes: ${d.iframes} ⚠ capture inside each frame` : ''),
  );

  lines.push('\n  ── Extracted questions ──');
  if (!d.fields.length) lines.push('    (none)');
  for (const f of d.fields) {
    const key = f.matchedKey ? `✓ ${f.matchedKey}` : '· (AI planner)';
    const opts = f.optionsCount ? ` opts=${f.optionsCount}` : '';
    const flag = f.unfillable ? `  ⚠ UNFILLABLE (${f.unfillable} label)` : '';
    lines.push(`    [${f.widgetType ?? f.type}] ${JSON.stringify(f.label)} → ${key}${opts}${flag}`);
  }

  lines.push('\n  ── EXCLUDED controls (did not become questions) ──');
  if (!d.excluded.length) lines.push('    (none)');
  for (const e of d.excluded) {
    const flag = e.reason === 'unsupported-widget' ? ' ← LAYER-1 GAP' : '';
    lines.push(`    [${e.reason}]${flag} <${e.tag}${e.role ? ` role=${e.role}` : ''}> guess=${JSON.stringify(e.guessLabel)}`);
    lines.push(`        ${e.outerHtml}`);
  }
  return lines.join('\n');
}
