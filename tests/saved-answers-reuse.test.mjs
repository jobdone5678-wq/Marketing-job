import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedAnswerEntries } from '../src/lib/extension-answers/saved-answers.ts';
import { findReusableAnswer } from '../src/lib/ai/reusable-answers.ts';

test('approved saved answers become reusable candidate facts for the planner', () => {
  const stored = {
    'what is your expected salary|example|engineer': {
      approved: true,
      answer: '$180,000 USD per year',
      question: 'What are your salary expectations?',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    'why do you want to work here': {
      approved: false,
      answer: 'Unreviewed draft',
      question: 'Why do you want to work here?',
    },
    'legacy-without-question': { approved: true, answer: 'No question recorded' },
  };

  const entries = approvedAnswerEntries(stored);
  assert.equal(entries.length, 1, 'only approved answers with a question are reusable');
  assert.equal(entries[0].answer, '$180,000 USD per year');

  // The planner resolves a differently-phrased field to the same canonical scope.
  const reused = findReusableAnswer('What is your expected salary?', entries);
  assert.equal(reused?.answer, '$180,000 USD per year');

  assert.deepEqual(approvedAnswerEntries(undefined), []);
  assert.deepEqual(approvedAnswerEntries({ a: { approved: true, answer: 42, question: 'Q' } }), []);
});
