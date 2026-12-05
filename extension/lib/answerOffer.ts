/**
 * Which of the candidate's own answers on a form are worth offering to save
 * back to their Supabase profile/screening preferences or reusable answer bank.
 *
 * Pure over the fields the page reported, like `applyPlan.ts`. It decides only what
 * to OFFER: the candidate ticks what to keep, because some answers belong to one
 * employer ("agree to arbitrate", "open to our office 25% of the time") and banking
 * them silently would have the agent answer them for everyone else.
 */

import { matchFieldKey, normalizeLabel } from './fieldKeys';
import type { FramedField } from './protocol';
import { isBlockedAutofillField } from './autofillSafety';
import { demographicKey } from '../../src/lib/profile/demographic-preferences';

/** One answer the panel offers to save. */
export interface AnswerOffer {
  /** The question's identity on this page, as `applyPlan`'s PlanItem keys it. */
  key: string;
  question: string;
  answer: string;
  /** Where the confirmed value belongs in Supabase when saved. Defaults to `'answer_bank'`. */
  target?: 'answer_bank' | 'screening' | 'profile' | 'demographics';
  /** Normalized field key (`noticePeriod`, `desiredSalary`, `phone`, etc.) when target is `'screening' | 'profile' | 'demographics'`. */
  profileKey?: string;
  /** The value was already on the page when the panel first read it (LinkedIn's own prefill),
   *  not typed by the candidate. */
  prefilled?: boolean;
}

/** The bank's own limit (internal/candidate/answerbank.MaxAnswerLen), in characters. */
const MAX_ANSWER_LEN = 2000;

const SENSITIVE_OR_UNSAFE_PATTERN =
  /\b(?:payment|credit.?card|bank|routing|tax.?id|secret|token|credential|otp|one.?time.?code|captcha|arbitrat|non.?compete|nda|background.?check|drug.?test)\b/i;

const COMPLETABLE_SCREENING_KEYS = new Set([
  'noticePeriod',
  'desiredSalary',
  'willingToRelocate',
  'visaSponsorshipNeeded',
]);

const COMPLETABLE_PROFILE_KEYS = new Set([
  'phone',
  'city',
  'state',
  'country',
  'linkedin',
  'github',
  'portfolio',
]);

/** Whether an answer to this question may be kept in the candidate's profile at all. */
export function isSaveableQuestion(field: FramedField): boolean {
  return (
    field.label.trim() !== '' &&
    !isBlockedAutofillField(field) &&
    !SENSITIVE_OR_UNSAFE_PATTERN.test(`${field.label} ${field.name}`)
  );
}

/**
 * Custom screening questions the candidate answered by hand that neither the
 * typed profile nor NextKinHR autofill already covers.
 */
export function answersToOffer(
  fields: FramedField[],
  autofilled: ReadonlySet<string>,
  prefilled: ReadonlySet<string> = new Set(),
): AnswerOffer[] {
  return fields
    .filter((f) => {
      const answer = f.value.trim();
      if (isBlockedAutofillField(f) || SENSITIVE_OR_UNSAFE_PATTERN.test(`${f.label} ${f.name}`)) {
        return false;
      }
      if (!answer || [...answer].length > MAX_ANSWER_LEN) return false;
      if (!f.label.trim() || matchFieldKey(f.label)) return false;
      return !autofilled.has(normalizeLabel(f.label));
    })
    .map((f) => {
      const demoKey = demographicKey(f.label);
      const offer: AnswerOffer = {
        key: `${f.frame}:${f.index}`,
        question: f.label.trim(),
        answer: f.value.trim(),
        prefilled: prefilled.has(normalizeLabel(f.label)) || undefined,
      };
      if (demoKey) {
        offer.target = 'demographics';
        offer.profileKey = demoKey;
      }
      return offer;
    });
}

/**
 * Profile or screening questions (notice period, desired salary, relocation, phone,
 * links, location) that the candidate completed manually on the page because they
 * were missing from the profile, offered separately so they update authoritative
 * Supabase profile/screening stores instead of drifting into free-text answer bank.
 */
export function missingProfileAnswersToOffer(
  fields: FramedField[],
  autofilled: ReadonlySet<string>,
  prefilled: ReadonlySet<string> = new Set(),
): AnswerOffer[] {
  const offers: AnswerOffer[] = [];
  for (const f of fields) {
    const answer = f.value.trim();
    if (!answer || [...answer].length > MAX_ANSWER_LEN) continue;
    if (isBlockedAutofillField(f) || SENSITIVE_OR_UNSAFE_PATTERN.test(`${f.label} ${f.name}`)) continue;
    const norm = normalizeLabel(f.label);
    if (!norm || autofilled.has(norm)) continue;
    const profileKey = matchFieldKey(f.label);
    if (!profileKey) continue;
    if (COMPLETABLE_SCREENING_KEYS.has(profileKey)) {
      offers.push({
        key: `${f.frame}:${f.index}:${profileKey}`,
        question: f.label.trim(),
        answer,
        target: 'screening',
        profileKey,
        ...(prefilled.has(norm) ? { prefilled: true } : {}),
      });
    } else if (COMPLETABLE_PROFILE_KEYS.has(profileKey)) {
      offers.push({
        key: `${f.frame}:${f.index}:${profileKey}`,
        question: f.label.trim(),
        answer,
        target: 'profile',
        profileKey,
        ...(prefilled.has(norm) ? { prefilled: true } : {}),
      });
    }
  }
  return offers;
}
