/**
 * Optional portal-specific compatibility fallbacks (Workday, iCIMS, Taleo,
 * SuccessFactors, Ashby, Greenhouse) used strictly AFTER universal HTML/ARIA
 * discovery yields nothing. Never hardcodes portal allowlists.
 */

import { collapse, isOnScreen } from './comboWidget';
import { queryFormDom } from './formDom';
import type { Fillable } from './form';

const REPEATED_CONTAINER =
  '[data-automation-id*="workExperience"], [data-automation-id*="education"], [data-automation-id*="formField"], fieldset, section, [role="region"], [data-section]';

/** Fallback question label for portals that detach labels from controls in custom wrappers. */
export function adapterQuestionLabel(el: Fillable): string {
  // `.crc-form-row` is Zoho Recruit's wrapper, holding the `.crm-from-label` in a
  // sibling branch to the control. Match only the outer row, never the inner
  // `.crc-form-field` (control-only, no label) — `closest` stops at the nearest
  // match, so listing the inner box would find zero labels and defeat the fallback.
  const row = el.closest(
    '[data-automation-id^="formField"], [data-automation-id="promptField"], .iCIMS_FormRow, .field-wrapper, [data-qa="field"], li.application-question, .custom-question, .crc-form-row',
  );
  if (!row) return '';
  const candidates = Array.from(
    row.querySelectorAll(
      '[data-automation-id="formLabel"], [data-automation-id="promptLabel"], .iCIMS_FieldLabel, .field-label, .control-label, .application-label, .crm-from-label',
    ),
  ).filter((node) => !node.querySelector('input:not([type="hidden"]), select, textarea, [role="combobox"]'));
  if (candidates.length !== 1) return '';
  return collapse(candidates[0]?.textContent);
}

/** Fallback helper text for custom ATS widgets (Workday, Ashby, Greenhouse). */
export function adapterHelperText(el: Fillable): string {
  const row = el.closest(
    '[data-automation-id^="formField"], [data-automation-id="promptField"], .field, [data-qa="field"]',
  );
  if (!row) return '';
  const helper = row.querySelector(
    '[data-automation-id="helpText"], [data-automation-id="hintText"], .field-description, .helper-text',
  );
  return collapse(helper?.textContent);
}

/** Fallback enclosing section heading for portals using data-automation-id or panel titles. */
export function adapterSectionTitle(el: Fillable): string {
  const container = el.closest(
    '[data-automation-id*="panel"], [data-automation-id*="section"], .iCIMS_SectionHeader, .section-wrapper',
  );
  if (!container) return '';
  const header = container.querySelector(
    '[data-automation-id="sectionHeader"], [data-automation-id="panelTitle"], .section-title, .iCIMS_SectionHeader',
  );
  return collapse(header?.textContent);
}

function baseRepeatTitle(raw: string): string {
  return collapse(raw)
    .replace(/\s*(?:#|\bno\.?\s*)?\d+\s*$/i, '')
    .trim()
    .toLowerCase();
}

/**
 * Returns an explicit 0-based repeat index when `el` sits inside a repeated
 * history card (Work Experience #1/#2, Education #1/#2) so identical field
 * labels across cards retain independent identities.
 */
export function adapterSectionRepeatIndex(el: Fillable, section: string): number | undefined {
  if (!section) return undefined;
  const host = el.closest(REPEATED_CONTAINER);
  if (!host?.parentElement) return undefined;
  const targetBase = baseRepeatTitle(section);
  if (!targetBase) return undefined;
  const siblings = Array.from(host.parentElement.children).filter((child) => {
    if (child.tagName !== host.tagName) return false;
    const childHeading = child.querySelector('h1, h2, h3, h4, h5, h6, legend, [role="heading"]')?.textContent ?? '';
    return baseRepeatTitle(childHeading) === targetBase;
  });
  if (siblings.length <= 1) return undefined;
  const idx = siblings.indexOf(host);
  return idx >= 0 ? idx : undefined;
}

export type RepeatableSectionKind = 'work_experience' | 'education';

export interface RepeatableSectionInfo {
  kind: RepeatableSectionKind;
  existingCount: number;
  addAvailable: boolean;
}

const SECTION_KEYWORDS: Record<RepeatableSectionKind, RegExp> = {
  work_experience: /\b(?:work\s+experience|employment(?:\s+history)?|experience|positions?)\b/i,
  education: /\b(?:education|academic\s+history|schools?|degrees?)\b/i,
};

const ADD_SECTION_BUTTON = /^(?:add|add another|\+\s*add)(?:\s+(?:work\s+)?(?:experience|employment|position|education|school|degree))?$/i;

function classifySectionKind(text: string): RepeatableSectionKind | null {
  if (SECTION_KEYWORDS.education.test(text)) return 'education';
  if (SECTION_KEYWORDS.work_experience.test(text)) return 'work_experience';
  return null;
}

function findScopedAddButton(doc: Document, kind: RepeatableSectionKind): { button: HTMLButtonElement; container: Element } | null {
  const buttons = queryFormDom<HTMLButtonElement>(doc, 'button').filter(
    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && isOnScreen(btn),
  );
  for (const btn of buttons) {
    const label = collapse(btn.textContent || btn.getAttribute('aria-label'));
    if (!ADD_SECTION_BUTTON.test(label)) continue;
    const explicitKind = classifySectionKind(label);
    if (explicitKind && explicitKind !== kind) continue;
    const sectionBox =
      btn.closest(
        '[data-automation-id*="workExperience" i], [data-automation-id*="education" i], fieldset, section, [role="region"], [data-section]',
      ) ?? btn.parentElement;
    if (!sectionBox) continue;
    const heading = collapse(
      sectionBox.querySelector('h1, h2, h3, h4, h5, h6, legend, [role="heading"], [data-automation-id="sectionHeader"]')?.textContent ??
        sectionBox.getAttribute('aria-label') ??
        sectionBox.getAttribute('data-automation-id'),
    );
    const boxKind = classifySectionKind(`${heading} ${sectionBox.getAttribute('data-automation-id') ?? ''}`);
    if (explicitKind === kind || boxKind === kind) {
      return { button: btn, container: sectionBox };
    }
  }
  return null;
}

function countRepeatedCards(container: Element, kind: RepeatableSectionKind): number {
  const selector =
    kind === 'work_experience'
      ? '[data-automation-id*="workExperience-" i], [data-automation-id*="workExperiencePanel" i], fieldset, [data-repeatable-item]'
      : '[data-automation-id*="education-" i], [data-automation-id*="educationPanel" i], fieldset, [data-repeatable-item]';
  const cards = Array.from(container.querySelectorAll(selector)).filter((node) => {
    if (node === container) return false;
    return node.querySelector('input:not([type="hidden"]), select, textarea, [role="combobox"]') !== null;
  });
  return cards.length;
}

/** Detects repeatable Work Experience and Education sections and whether an Add button is available. */
export function detectRepeatableSections(doc: Document): RepeatableSectionInfo[] {
  const results: RepeatableSectionInfo[] = [];
  for (const kind of ['work_experience', 'education'] as const) {
    const hit = findScopedAddButton(doc, kind);
    if (!hit) continue;
    results.push({
      kind,
      existingCount: countRepeatedCards(hit.container, kind),
      addAvailable: true,
    });
  }
  return results;
}

/** Clicks an explicit Add / Add Another button for `kind` and waits for a new card row to mount. */
export async function clickAddSectionRow(doc: Document, kind: RepeatableSectionKind, waitMs = 1000): Promise<boolean> {
  const hit = findScopedAddButton(doc, kind);
  if (!hit) return false;
  const beforeInputs = hit.container.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"]').length;
  const beforeCards = countRepeatedCards(hit.container, kind);
  hit.button.click();
  const pollMs = 25;
  for (let waited = 0; waited < waitMs; waited += pollMs) {
    const afterInputs = hit.container.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"]').length;
    const afterCards = countRepeatedCards(hit.container, kind);
    if (afterInputs > beforeInputs || afterCards > beforeCards) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return (
    hit.container.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"]').length > beforeInputs ||
    countRepeatedCards(hit.container, kind) > beforeCards
  );
}

/**
 * True when the active step exposes an explicit Next / Save & Continue wizard
 * action (never matches final Submit buttons).
 */
export function hasWizardNextButton(doc: Document): boolean {
  const NEXT_LABEL = /^(?:next|continue|save\s*(?:&|and)\s*continue|next step|review)$/i;
  const SUBMIT_LABEL = /\b(?:submit|send application|apply now|finish application)\b/i;
  return queryFormDom<HTMLButtonElement>(doc, 'button, input[type="button"], input[type="submit"]').some((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || !isOnScreen(el)) return false;
    const label = collapse(el instanceof HTMLInputElement ? el.value : el.textContent || el.getAttribute('aria-label'));
    return Boolean(label) && NEXT_LABEL.test(label) && !SUBMIT_LABEL.test(label);
  });
}
