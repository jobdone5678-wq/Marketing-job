// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { FieldLifecycleRecord, FieldLifecycleState } from '../../src/lib/ai/autofill-api-types';
import { buildPlan } from './applyPlan';
import { findPageAction } from './pageAction';
import { enteredOffers, footerState, missingFromProfile } from './postFill';
import type { FramedField } from './protocol';

function field(index: number, label: string, value = '', patch: Partial<FramedField> = {}): FramedField {
  return {
    index,
    fieldId: `f${index}`,
    frame: 0,
    form: 0,
    tag: 'input',
    type: 'text',
    name: '',
    label,
    value,
    required: true,
    combo: false,
    ...patch,
  } as FramedField;
}

const record = (f: FramedField, state: FieldLifecycleState): FieldLifecycleRecord => ({
  fieldId: `0:${f.fieldId}`,
  frame: 0,
  label: f.label,
  state,
  attempts: 1,
});

describe('footerState', () => {
  const name = field(0, 'Full name', 'Ada');
  const salary = field(1, 'Expected monthly salary');

  it('offers autofill before any run', () => {
    expect(footerState(buildPlan([name, salary]), []).mode).toBe('autofill');
  });

  it('moves on once every question is answered', () => {
    expect(footerState(buildPlan([name]), []).mode).toBe('advance');
  });

  it('asks for what the run could not fill instead of offering to fill again', () => {
    const state = footerState(buildPlan([name, salary]), [record(salary, 'missing_information')]);
    expect(state).toMatchObject({ mode: 'missing', count: 1 });
  });

  it('brings autofill back for a new step on the same page', () => {
    const next = field(2, 'Why this company?');
    expect(footerState(buildPlan([next]), [record(name, 'verified_filled')]).mode).toBe('autofill');
  });

  it('moves on when only optional questions are left, with or without a remembered run', () => {
    const website = field(2, 'Portfolio website', '', { required: false });
    const plan = buildPlan([name, website]);
    expect(footerState(plan, [record(website, 'missing_information')]).mode).toBe('advance');
    // A reopened panel has no records: the filled required fields are enough.
    expect(footerState(plan, []).mode).toBe('advance');
  });

  it('offers a retry, and claims nothing is missing, when the AI could not be asked', () => {
    const failed = { ...record(salary, 'missing_information'), reasonCode: 'PLANNER_UNAVAILABLE' };
    const plan = buildPlan([name, salary]);
    expect(footerState(plan, [failed]).mode).toBe('autofill');
    expect(missingFromProfile(plan, [name, salary], [failed])).toEqual([]);
  });

  it('does not count a cancelled run as an attempt', () => {
    expect(footerState(buildPlan([salary]), [record(salary, 'cancelled')]).mode).toBe('autofill');
  });
});

describe('missing profile answers', () => {
  const salary = field(1, 'Expected monthly salary');
  const consent = field(2, 'I agree to the privacy policy', '', { type: 'checkbox' });
  const relocate = field(3, 'Are you willing to relocate?', '', { options: ['Yes', 'No'], type: 'radio' });
  const fields = [salary, consent, relocate];
  const records = fields.map((f) => record(f, 'missing_information'));

  it('lists only questions whose answer may be saved', () => {
    const missing = missingFromProfile(buildPlan(fields), fields, records);
    expect(missing.map((q) => [q.item.label, q.input])).toEqual([
      ['Expected monthly salary', 'text'],
      ['Are you willing to relocate?', 'select'],
    ]);
  });

  it('routes typed answers to the profile and skips unticked ones', () => {
    const [first, second] = missingFromProfile(buildPlan(fields), fields, records);
    if (!first || !second) throw new Error('expected two missing questions');
    const offers = enteredOffers([
      { question: first, values: ['5000'], save: false },
      { question: second, values: ['Yes'], save: true },
    ]);
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ target: 'screening', profileKey: 'willingToRelocate', answer: 'Yes' });
  });
});

describe('findPageAction', () => {
  const parse = (html: string) => {
    document.body.innerHTML = html;
    return findPageAction(document);
  };

  it('prefers the wizard step button over anything else', () => {
    expect(
      parse('<form><input><button type="button">Back</button><button type="submit">Continue</button></form>'),
    ).toMatchObject({ kind: 'next', label: 'Continue' });
  });

  it('recognises the final submit', () => {
    expect(parse('<form><input><button type="submit">Submit application</button></form>')?.kind).toBe('submit');
  });

  it('ignores a search form beside the application', () => {
    const action = parse(
      '<form><input><button type="submit">Search</button></form><form><input><input><input type="submit" value="Send my details"></form>',
    );
    expect(action).toMatchObject({ kind: 'submit', label: 'Send my details' });
  });

  it('reports nothing when there is no such button', () => {
    expect(parse('<form><input><button type="button">Upload CV</button></form>')).toBeNull();
  });
});
