/**
 * Optional portal-specific compatibility fallbacks (Workday, iCIMS, Taleo,
 * SuccessFactors, Ashby, Greenhouse) used strictly AFTER universal HTML/ARIA
 * discovery yields nothing. Never hardcodes portal allowlists.
 */

import { collapse } from './comboWidget';
import type { Fillable } from './form';

const REPEATED_CONTAINER =
  '[data-automation-id*="workExperience"], [data-automation-id*="education"], [data-automation-id*="formField"], fieldset, section, [role="region"], [data-section]';

/** Fallback question label for portals that detach labels from controls in custom wrappers. */
export function adapterQuestionLabel(el: Fillable): string {
  const row = el.closest(
    '[data-automation-id^="formField"], [data-automation-id="promptField"], .iCIMS_FormRow, .field-wrapper, [data-qa="field"]',
  );
  if (!row) return '';
  const candidates = row.querySelectorAll(
    '[data-automation-id="formLabel"], [data-automation-id="promptLabel"], .iCIMS_FieldLabel, .field-label, .control-label',
  );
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
