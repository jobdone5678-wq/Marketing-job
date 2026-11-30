import assert from 'node:assert/strict';
import test from 'node:test';
import { retrieveSemanticAnswers } from '../../src/lib/ai/semantic-answers.ts';

const actorId = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';

function vectorResponse() {
  return new Response(
    JSON.stringify({ data: [{ index: 0, embedding: Array(1536).fill(0.2) }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

test('retrieveSemanticAnswers embeds labels once and returns owner-scoped RPC hits by label', async () => {
  process.env.SEMANTIC_ANSWER_RETRIEVAL = 'true';
  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
  const rpcs = [];
  const db = {
    async rpc(name, args) {
      rpcs.push({ name, args });
      if (name === 'match_candidate_answers') {
        return {
          data: [{ id: 'bank-1', question: 'Tell us your compensation expectations', answer: '$180,000 USD per year', similarity: 0.82 }],
          error: null,
        };
      }
      return { data: [], error: null };
    },
  };
  const hits = await retrieveSemanticAnswers(
    actorId,
    ['What is your expected salary?', 'What is your expected salary?'],
    { db, fetchFn: async () => vectorResponse() },
  );
  assert.equal(hits.size, 1, 'duplicate labels are embedded once');
  assert.equal(hits.get('What is your expected salary?').answer, '$180,000 USD per year');
  assert.equal(rpcs.length, 1);
  assert.equal(rpcs[0].args.p_user_id, actorId);
  assert.equal(JSON.parse(rpcs[0].args.p_query_embedding).length, 1536);
});

test('retrieveSemanticAnswers degrades to empty when disabled or the provider fails', async () => {
  process.env.SEMANTIC_ANSWER_RETRIEVAL = 'false';
  const disabled = await retrieveSemanticAnswers(actorId, ['q'], { db: {}, fetchFn: async () => vectorResponse() });
  assert.equal(disabled.size, 0);

  process.env.SEMANTIC_ANSWER_RETRIEVAL = 'true';
  process.env.EMBEDDING_API_KEY = '';
  process.env.AI_PROVIDER_DEFAULT_API_KEY = '';
  process.env.OPENAI_API_KEY = '';
  process.env.AI_GATEWAY_API_KEY = '';
  const failed = await retrieveSemanticAnswers(actorId, ['q'], { db: {}, fetchFn: async () => vectorResponse() });
  assert.equal(failed.size, 0, 'a missing embedding key must not break autofill');
});
