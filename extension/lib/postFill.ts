/**
 * What the panel offers once a form has been worked on: the footer's next action,
 * and the questions the profile could not answer.
 *
 * Pure over the plan, the page's fields and the last run's lifecycle records.
 */

import type { FieldLifecycleRecord } from '../../src/lib/ai/autofill-api-types';
import { answersToOffer, isSaveableQuestion, missingProfileAnswersToOffer, type AnswerOffer } from './answerOffer';
import type { ApplyPlan, PlanItem } from './applyPlan';
import { normalizeLabel } from './fieldKeys';
import type { FramedField, LabelFill } from './protocol';

export type FooterState =
  /** There are questions autofill has not tried yet. */
  | { mode: 'autofill' }
  /** Autofill has done what it can; required questions are left for the candidate. */
  | { mode: 'missing'; count: number; first: PlanItem }
  /** Nothing required is left: move to the next step or submit. */
  | { mode: 'advance' };

const questionId = (frame: number | undefined, label: string) => `${frame ?? 0}:${normalizeLabel(label)}`;

/** The run could not ask about this one, so it is worth trying again. */
const neverPlanned = (record: FieldLifecycleRecord) =>
  record.state === 'provider_timeout' || record.reasonCode === 'PLANNER_UNAVAILABLE';

export function footerState(plan: ApplyPlan | null, records: readonly FieldLifecycleRecord[]): FooterState {
  if (!plan || plan.items.length === 0) return { mode: 'autofill' };
  const open = plan.items.filter((item) => !item.answered);
  if (open.length === 0) return { mode: 'advance' };

  const requiredOpen = open.filter((item) => item.required);
  const tried = records.filter((record) => record.state !== 'cancelled');
  if (tried.length === 0) {
    return plan.required && requiredOpen.length === 0 ? { mode: 'advance' } : { mode: 'autofill' };
  }
  // A new wizard step keeps the URL, so unseen questions are what bring Autofill back.
  const seen = new Set(tried.map((record) => questionId(record.frame, record.label)));
  if (open.some((item) => !seen.has(questionId(item.frame, item.label)))) return { mode: 'autofill' };
  const retry = new Set(tried.filter(neverPlanned).map((record) => questionId(record.frame, record.label)));
  if (requiredOpen.some((item) => retry.has(questionId(item.frame, item.label)))) return { mode: 'autofill' };

  const [first] = requiredOpen;
  return first ? { mode: 'missing', count: requiredOpen.length, first } : { mode: 'advance' };
}

export interface MissingQuestion {
  key: string;
  item: PlanItem;
  field: FramedField;
  /** `page` is a widget the panel cannot drive; the candidate answers it on the page. */
  input: 'text' | 'textarea' | 'select' | 'multi' | 'page';
  options: string[];
}

function inputKind(field: FramedField): MissingQuestion['input'] {
  if (field.combo) return 'page';
  if (field.options?.length) {
    return field.multiple || field.widgetType === 'checkbox_group' ? 'multi' : 'select';
  }
  if (field.type === 'checkbox' || field.type === 'radio' || field.tag === 'select') return 'page';
  return field.tag === 'textarea' ? 'textarea' : 'text';
}

/** The unanswered questions the last run found no confirmed profile answer for. */
export function missingFromProfile(
  plan: ApplyPlan | null,
  fields: readonly FramedField[],
  records: readonly FieldLifecycleRecord[],
): MissingQuestion[] {
  if (!plan) return [];
  const missing = new Set(
    records
      .filter((r) => r.state === 'missing_information' && !neverPlanned(r))
      .map((r) => questionId(r.frame, r.label)),
  );
  const questions: MissingQuestion[] = [];
  for (const item of plan.items) {
    if (item.answered || !missing.has(questionId(item.frame, item.label))) continue;
    const field = fields.find(
      (f) =>
        f.frame === item.frame &&
        (item.fieldId ? f.fieldId === item.fieldId : f.form === item.form && f.label.trim() === item.label),
    );
    if (!field || field.unavailable || !isSaveableQuestion(field)) continue;
    questions.push({ key: item.key, item, field, input: inputKind(field), options: field.options ?? [] });
  }
  return questions.toSorted((a, b) => Number(b.item.required) - Number(a.item.required));
}

/** One answer the candidate typed into the panel. */
export interface EnteredAnswer {
  question: MissingQuestion;
  /** Several entries only for a `multi` question. */
  values: string[];
  /** Whether to keep it in the profile as well as writing it into the form. */
  save: boolean;
}

export function enteredFill({ question, values }: EnteredAnswer): LabelFill {
  const { field } = question;
  return {
    ...(field.fieldId ? { fieldId: field.fieldId } : {}),
    label: field.label,
    frame: field.frame,
    form: field.form,
    value: values.join(', '),
    onlyEmpty: true,
    ...(question.input === 'multi' ? { choices: values } : {}),
  };
}

/** Where each ticked answer belongs in the profile, routed as `answerOffer.ts` routes them. */
export function enteredOffers(entries: readonly EnteredAnswer[]): AnswerOffer[] {
  const none: ReadonlySet<string> = new Set();
  return entries
    .filter((entry) => entry.save)
    .map((entry) => {
      const field = { ...entry.question.field, value: entry.values.join(', ') };
      const [typed] = missingProfileAnswersToOffer([field], none);
      const offer = typed ?? answersToOffer([field], none)[0];
      // A recognised field with no typed store of its own is still reusable from the bank.
      return offer ?? { key: entry.question.key, question: field.label.trim(), answer: field.value.trim() };
    });
}
