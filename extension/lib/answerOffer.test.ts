import { describe, it, expect } from 'vitest';
import { answersToOffer, missingProfileAnswersToOffer } from './answerOffer';
import { normalizeLabel } from './fieldKeys';
import type { FramedField } from './protocol';

function field(label: string, value: string, extra: Partial<FramedField> = {}): FramedField {
  return {
    index: 0,
    frame: 0,
    form: 0,
    tag: 'input',
    type: 'text',
    label,
    name: '',
    required: false,
    value,
    combo: false,
    ...extra,
  };
}

describe('answersToOffer', () => {
  it('offers the screening questions the candidate answered by hand', () => {
    const offers = answersToOffer(
      [field('Have you interviewed with us before?', 'No', { index: 3 }), field('Gender', '')],
      new Set(),
    );
    expect(offers).toEqual([{ key: '0:3', question: 'Have you interviewed with us before?', answer: 'No' }]);
  });

  // The profile already holds these — name, email, notice period and the rest of the
  // fixed set. Banking them as free-text answers would be a second, drifting copy.
  it('leaves out what the profile already answers', () => {
    const offers = answersToOffer([field('Email', 'a@b.c'), field('Notice period', '30 days')], new Set());
    expect(offers).toEqual([]);
  });

  // What NextKinHR itself wrote came FROM the profile or the bank; offering it back is noise.
  it('leaves out what the autofill wrote', () => {
    const label = 'Have you used our product before?';
    expect(answersToOffer([field(label, 'Yes')], new Set())).toHaveLength(1);
    expect(answersToOffer([field(label, 'Yes')], new Set([normalizeLabel(label)]))).toEqual([]);
  });

  // The bank refuses an answer past its limit; offering one would end in an error.
  it('leaves out an answer longer than the bank stores', () => {
    const offers = answersToOffer([field('Why us?', 'x'.repeat(2001))], new Set());
    expect(offers).toEqual([]);
  });

  it('keys each offer by frame and question index, so a repeated label stays two rows', () => {
    const offers = answersToOffer([field('Years', '3', { index: 1 }), field('Years', '5', { index: 2 })], new Set());
    expect(offers.map((o) => o.key)).toEqual(['0:1', '0:2']);
  });

  it('offers Self-ID demographic answers while excluding blocked PII and consent fields', () => {
    const offers = answersToOffer(
      [
        field('Gender', 'Woman', { index: 0 }),
        field('Veteran status', 'I am not a protected veteran', { index: 1 }),
        field('Social security number', '123-45-6789', { index: 2 }),
        field('I agree to the privacy policy', 'Yes', { index: 3 }),
      ],
      new Set(),
    );
    expect(offers.map((o) => o.question)).toEqual(['Gender', 'Veteran status']);
    expect(offers.map((o) => [o.target, o.profileKey])).toEqual([
      ['demographics', 'gender'],
      ['demographics', 'veteran'],
    ]);
    const ageOffers = answersToOffer([field('What is your current age?', '25–39 years old', { index: 4 })], new Set());
    expect(ageOffers[0]).toMatchObject({
      question: 'What is your current age?',
      target: 'demographics',
      profileKey: 'ageRange',
    });
  });
});

describe('answersToOffer prefill', () => {
  it('marks answers that were on the page before the candidate typed', () => {
    const offers = answersToOffer([field('Years of Python', '6')], new Set(), new Set(['years of python']));
    expect(offers[0]?.prefilled).toBe(true);
    expect(answersToOffer([field('Years of Python', '6')], new Set())[0]?.prefilled).toBeUndefined();
  });

  it('captures missing profile and screening fields entered by hand for saveback while excluding unsafe prompts', () => {
    const offers = missingProfileAnswersToOffer(
      [
        field('Notice period', '30 days', { index: 0 }),
        field('Desired salary', '150000', { index: 1 }),
        field('Phone', '+1 555-0199', { index: 2 }),
        field('Please solve CAPTCHA', 'ABCD', { index: 3 }),
      ],
      new Set(),
    );
    expect(offers).toEqual([
      {
        key: '0:0:noticePeriod',
        question: 'Notice period',
        answer: '30 days',
        target: 'screening',
        profileKey: 'noticePeriod',
      },
      {
        key: '0:1:desiredSalary',
        question: 'Desired salary',
        answer: '150000',
        target: 'screening',
        profileKey: 'desiredSalary',
      },
      {
        key: '0:2:phone',
        question: 'Phone',
        answer: '+1 555-0199',
        target: 'profile',
        profileKey: 'phone',
      },
    ]);
  });
});
