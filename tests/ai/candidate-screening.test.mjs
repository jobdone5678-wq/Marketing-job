import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCandidateScreeningQuestion,
  isPriorEmploymentQuestion,
  resolveCandidateScreening,
  withoutBirthAnswers,
} from '../../src/lib/ai/candidate-screening.ts';
import { birthDateAge } from '../../src/lib/profile/birth-date.ts';

const DOB = '1996-02-29';

function employmentFacts(history, conflicts = []) {
  const facts = new Map();
  facts.set('profile.experience.employment_history', {
    id: 'profile.experience.employment_history',
    type: 'object[]',
    value: history,
    conflicts,
    source: 'experience_bank',
    provenance: 'user_confirmed',
    category: 'experience',
  });
  return facts;
}

const resolve = (field, { facts = new Map(), dob = DOB, company } = {}) =>
  resolveCandidateScreening(field, facts, dob, company);

test('candidate screening: resolves split birth-date parts and month inputs', () => {
  const splitFields = [
    [{ label: 'MM', name: 'dob_mm', section: 'Date of Birth', type: 'text' }, '02'],
    [{ label: 'DD', name: 'dob_dd', section: 'Date of Birth', type: 'text' }, '29'],
    [{ label: 'YYYY', name: 'dob_yyyy', section: 'Date of Birth', type: 'text' }, '1996'],
    [{ label: 'Month', name: 'dob_month', section: 'Date of Birth', type: 'number' }, '2'],
    [{ label: 'Day', name: 'dob_day', section: 'Date of Birth', type: 'number' }, '29'],
    [{ label: 'Year', name: 'dob_year', section: 'Date of Birth', type: 'number' }, '1996'],
    [{ label: 'Month', name: 'dob_month', section: 'Date of Birth', type: 'select', options: ['January', 'February', 'March'] }, 'February'],
    [{ label: 'Birth Month', type: 'month' }, '1996-02'],
    [{ label: 'Month', name: 'dob_month', section: 'Date of Birth', type: 'month' }, '1996-02'],
  ];
  for (const [field, expected] of splitFields) {
    const resolved = resolve(field);
    assert.equal(resolved?.value, expected, JSON.stringify(field));
    assert.deepEqual(resolved?.evidenceIds, ['profile.date_of_birth']);
  }

  assert.equal(isCandidateScreeningQuestion('MM', 'dob_mm', 'Date of Birth'), true);
  assert.equal(isCandidateScreeningQuestion('First name'), false);
});

test('candidate screening: formats full DOB text hints and option lists', () => {
  const fullDateFields = [
    [{ label: 'Date of Birth', type: 'date' }, DOB],
    [{ label: 'Date of Birth', type: 'text', placeholder: 'MM/DD/YYYY' }, '02/29/1996'],
    [{ label: 'Date of Birth', type: 'text', placeholder: 'DD/MM/YYYY' }, '29/02/1996'],
    [{ label: 'Date of Birth', type: 'text', placeholder: 'YYYY-MM-DD' }, DOB],
    [{ label: 'Date of Birth', type: 'select', options: ['02/29/1996', '03/01/1996'] }, '02/29/1996'],
    [{ label: 'Date of Birth', type: 'select', options: ['2/29/1996'] }, '2/29/1996'],
    [{ label: 'Date of Birth', type: 'select', options: ['29-02-1996'] }, '29-02-1996'],
    [{ label: 'Date of Birth', type: 'select', options: ['February 29, 1996'] }, 'February 29, 1996'],
    [{ label: 'Date of Birth', type: 'select', options: ['29 Feb 1996'] }, '29 Feb 1996'],
    [{ label: 'Date of Birth', type: 'select', options: ['1996.02.29'] }, '1996.02.29'],
    [{ label: 'Birth month', type: 'select', options: ['Jan', 'Feb', 'Mar'] }, 'Feb'],
  ];
  for (const [field, expected] of fullDateFields) {
    assert.equal(resolve(field)?.value, expected, JSON.stringify(field));
  }

  assert.deepEqual(
    withoutBirthAnswers({ 'Date of Birth': DOB, Month: '02', first_name: 'Ada' }, DOB),
    { Month: '02', first_name: 'Ada' },
  );
});

test('candidate screening: derives age, age ranges, and thresholds from DOB', () => {
  const age = birthDateAge(DOB);
  assert.notEqual(age, null);

  assert.equal(resolve({ label: 'Age', type: 'number' })?.value, String(age));
  assert.equal(resolve({ label: 'What is your age?', type: 'text' })?.value, String(age));
  assert.equal(
    resolve({
      label: 'What is your age range?',
      type: 'radio',
      options: ['17 or younger', '18-64', '65 or older'],
    })?.value,
    '18-64',
  );
  assert.equal(resolve({ label: 'Age range', type: 'select', options: ['18-64', '65 or older'] })?.value, '18-64');
  assert.equal(resolve({ label: 'Are you at least 18 years of age?', type: 'radio', options: ['Yes', 'No'] })?.value, 'Yes');
  assert.equal(resolve({ label: 'Are you under 18?', type: 'radio', options: ['Yes', 'No'] })?.value, 'No');
  assert.equal(resolve({ label: 'Are you over 21?', type: 'radio', options: ['Yes', 'No'] })?.value, 'Yes');

  assert.equal(resolve({ label: 'Age', type: 'number' }, { dob: '' })?.value, undefined);
  assert.equal(resolve({ label: 'Date of Birth', type: 'date' }, { dob: 'not-a-date' })?.value, undefined);
});

test('candidate screening: answers prior-employment questions from employment history', () => {
  const facts = employmentFacts([
    { employer: 'Employ, Inc.', title: 'Engineer', end: '2022-04' },
    { employer: 'CurrentCo', title: 'Engineer', current: true },
  ]);

  const past = resolve({ label: 'Have you previously been employed by Employ?', type: 'text' }, { facts });
  assert.equal(past?.value, 'Yes');
  assert.deepEqual(past?.evidenceIds, ['profile.experience.employment_history']);

  assert.equal(
    resolve({ label: 'Have you previously been employed by Employ?', type: 'radio', options: ['Yes', 'No'] }, { facts })?.value,
    'Yes',
  );
  assert.equal(
    resolve({ label: 'Have you previously been employed by CurrentCo?', type: 'radio', options: ['Yes', 'No'] }, { facts })?.value,
    undefined,
  );
  assert.equal(
    resolve({ label: 'Have you ever worked for CurrentCo?', type: 'radio', options: ['Yes', 'No'] }, { facts })?.value,
    'Yes',
  );
  assert.equal(
    resolve({ label: 'Have you previously been employed by us?', type: 'radio', options: ['Yes', 'No'] }, { facts, company: 'Employ' })?.value,
    'Yes',
  );
  assert.equal(
    resolve({ label: 'Have you previously been employed by Unknown?', type: 'radio', options: ['Yes', 'No'] }, { facts })?.value,
    undefined,
  );
  assert.equal(
    resolve({ label: 'Have you previously been employed by Employ?', type: 'radio', options: ['Yes', 'No'] })?.value,
    undefined,
  );
  assert.equal(
    resolve(
      { label: 'Have you previously been employed by Employ?', type: 'radio', options: ['Yes', 'No'] },
      { facts: employmentFacts([{ employer: 'Employ', end: '2022-04' }], [{ id: 'conflict' }]) },
    )?.value,
    undefined,
  );

  assert.equal(isPriorEmploymentQuestion('Have you previously been employed by Employ?'), true);
  assert.equal(isPriorEmploymentQuestion('Why do you want to work here?'), false);
});
