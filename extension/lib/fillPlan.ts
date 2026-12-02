// Which of a page's forms is the application, and which label fills go to which frame.

import { matchesCountry, matchFieldKey, normalizeLabel, workAuthorizationCountry, type FieldMatchContext } from './fieldKeys';
import type { LabelFill } from './protocol';

/**
 * Whether the page is showing an application form at all.
 *
 * A careers page routinely keeps the application behind an "Apply" button and
 * shows a job-alert signup meanwhile — on Roku that signup asks for a first
 * name, a last name and an email, all required, which no count of fields can
 * distinguish from a short application. The resume upload can: see
 * `extractUploads`. A LinkedIn Easy Apply dialog is the exception: LinkedIn keeps
 * the CV itself, so the dialog is the evidence instead (see `easyApplyDialog`).
 */
export function looksLikeApplication(uploads: { form: number }[], easyApply = false): boolean {
  return easyApply || uploads.length > 0;
}

/**
 * Includes the upload form and any independently identified application sections. Without this a page carrying both an application
 * and a job-alert signup gets both written, since each has its own "Email".
 *
 * Both the frame and the form identify the group: an ATS iframe numbers its own
 * forms from zero, so the frame alone would merge two unrelated first forms.
 * An upload-only step has no text questions in its scope.
 */
export function scopeToApplication<T extends { frame: number; form: number; applicationForm?: true }>(
  fields: T[],
  uploads: { frame: number; form: number; resume?: true }[],
): T[] {
  const target = uploads.find((upload) => upload.resume) ?? uploads[0];
  if (!target) {
    const marked = fields.filter((field) => field.applicationForm);
    return marked.length ? marked : fields;
  }
  return fields.filter((f) => f.applicationForm || (f.frame === target.frame && f.form === target.form));
}

/**
 * The fills a profile justifies against the questions a page asks: each
 * recognised label paired with the value it maps to. A label the profile knows
 * nothing about, or knows only as a blank, is left for the user rather than
 * written over with an empty string.
 *
 * A repeated label is asked for once, and the one fill kept carries the frame and
 * form of the FIRST field that offered it — which is the application's, because
 * `scopeToApplication` has already narrowed the input to it. Keeping the repeats
 * would send a second fill addressed at whatever else carries the label. Pure over
 * its input; the page is not touched here.
 */
export function planLabelFills(
  fields: Array<{
    fieldId?: string;
    fieldFingerprint?: string;
    label: string;
    frame?: number;
    form?: number;
    helperText?: string;
    placeholder?: string;
    widgetType?: string;
    options?: readonly string[];
  }>,
  values: Record<string, string>,
  authorizedCountries?: string,
): LabelFill[] {
  const asked = new Set<string>();
  const fills: LabelFill[] = [];
  for (const field of fields) {
    const { fieldId, fieldFingerprint, label, frame, form } = field;
    const value = confirmedFieldValue(label, values, authorizedCountries, field);
    const dedupeKey = fieldId ? `${frame ?? 0}:${fieldId}` : normalizeLabel(label);
    if (!value || asked.has(dedupeKey)) continue;
    asked.add(dedupeKey);
    fills.push({ ...(fieldId ? { fieldId } : {}), ...(fieldFingerprint ? { fieldFingerprint } : {}), label, value, frame, form });
  }
  return fills;
}

export function confirmedFieldValue(
  label: string,
  values: Record<string, string>,
  authorizedCountries = '',
  context?: FieldMatchContext,
): string {
  const key = matchFieldKey(label, context);
  if (key) return values[key] ?? '';

  // A country omitted from the profile is unknown. Only answer an explicitly named country.
  const country = workAuthorizationCountry(label);
  if (!country) return '';
  return authorizedCountries.split(',').some((entry) => matchesCountry(country, entry)) ? 'Yes' : '';
}

/**
 * The fills a given frame should act on: those addressed to it by
 * `deterministicAutofill`, plus any fill naming no frame at all — a
 * `fill_simple` tool call, which is still offered to every frame as before
 * frame scoping existed. Used by the background relay to stop broadcasting a
 * frame-addressed fill to frames that do not hold the target control, which is
 * what let a same-labeled field in another frame's form get filled instead.
 */
export function fillsForFrame(fills: LabelFill[], frame: number): LabelFill[] {
  return fills.filter((f) => f.frame === undefined || f.frame === frame);
}
