import { track } from './analytics';
import type { AnswerOffer } from './answerOffer';
import {
  saveBankAnswer,
  saveDemographicAnswer,
  saveProfileContactPatch,
  saveProfileScreeningAnswer,
} from './nextkinhr';

/**
 * Names the first few labels and counts the rest so multi-field notices stay readable.
 */
export function nameSome(labels: string[], shown = 5): string {
  const trimmed = labels.map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (trimmed.length <= shown) return trimmed.join(', ');
  return `${trimmed.slice(0, shown).join(', ')} and ${trimmed.length - shown} more`;
}

function toScreeningPatch(profileKey: string, answer: string): Record<string, unknown> | null {
  const clean = answer.trim();
  if (!clean) return null;
  if (profileKey === 'noticePeriod') {
    const match = clean.match(/(\d+)/);
    if (!match) return null;
    const num = Number(match[1]);
    const days = /month/i.test(clean) ? num * 30 : /week/i.test(clean) ? num * 7 : num;
    return { notice_period_days: Math.max(0, Math.round(days)) };
  }
  if (profileKey === 'desiredSalary') {
    const digits = clean.replace(/[^0-9.]/g, '');
    const amount = Number(digits);
    if (!Number.isFinite(amount) || amount < 0) return null;
    return { desired_salary_amount: Math.round(amount) };
  }
  if (profileKey === 'willingToRelocate' || profileKey === 'visaSponsorshipNeeded') {
    const yes = /^(?:yes|true|y|1)$/i.test(clean);
    const no = /^(?:no|false|n|0)$/i.test(clean);
    if (!yes && !no) return null;
    return profileKey === 'willingToRelocate'
      ? { willing_to_relocate: yes }
      : { visa_sponsorship_needed: yes };
  }
  return null;
}

function toProfilePatch(profileKey: string, answer: string): Record<string, unknown> | null {
  const clean = answer.trim();
  if (!clean) return null;
  if (profileKey === 'phone') return { phone: clean };
  if (profileKey === 'city') return { current_city: clean };
  if (profileKey === 'state') return { current_state: clean };
  if (profileKey === 'country') return { country: clean };
  if (profileKey === 'linkedin') return { linkedin_url: clean };
  if (profileKey === 'github') return { github_url: clean };
  if (profileKey === 'portfolio') return { website: clean };
  return null;
}

/**
 * Saves chosen candidate answers to their authoritative backend stores one at a time.
 * One refused answer does not stop the rest; the notice names what did not go through.
 */
export async function saveChosenAnswers(
  chosen: AnswerOffer[],
  token: string,
  panel: { notice(text: string): void; saved(question: string): void }
): Promise<void> {
  const failed: string[] = [];
  for (const offer of chosen) {
    try {
      if (offer.target === 'screening' && offer.profileKey) {
        const patch = toScreeningPatch(offer.profileKey, offer.answer);
        if (patch) {
          await saveProfileScreeningAnswer(patch, token);
          panel.saved(offer.question);
          continue;
        }
      }
      if (offer.target === 'profile' && offer.profileKey) {
        const patch = toProfilePatch(offer.profileKey, offer.answer);
        if (patch) {
          await saveProfileContactPatch(patch, token);
          panel.saved(offer.question);
          continue;
        }
      }
      if (offer.target === 'demographics' && offer.profileKey) {
        await saveDemographicAnswer(offer.profileKey, offer.answer, token);
        panel.saved(offer.question);
        continue;
      }
      await saveBankAnswer(offer.question, offer.answer, token);
      // Saved answers leave the offer: the next read must not ask for them again.
      panel.saved(offer.question);
    } catch {
      failed.push(offer.question);
    }
  }
  const saved = chosen.length - failed.length;
  track('answers_saved', { saved, failed: failed.length });
  if (saved > 0) {
    panel.notice(
      `✓ Saved ${saved} answer${saved === 1 ? '' : 's'} — NextKinHR will fill them on the next form.`
    );
  }
  if (failed.length > 0) panel.notice(`Could not save: ${nameSome(failed)}.`);
}
