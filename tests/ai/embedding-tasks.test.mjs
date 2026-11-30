import assert from 'node:assert/strict';
import test from 'node:test';
import { embedAnswerBank, embedExperienceAtom } from '../../src/lib/ai/embedding-tasks.ts';

const answerBankId = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
const atomId = 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb';
const userId = 'cccccccc-cccc-4000-8000-cccccccccccc';
const taskId = 'dddddddd-dddd-4000-8000-dddddddddddd';

function harness(row, table = 'screening_answer_bank') {
  const rpcs = [];
  const db = {
    from(name) {
      assert.equal(name, table);
      const filters = {};
      const query = {
        select: () => query,
        eq: (column, value) => {
          filters[column] = value;
          return query;
        },
        maybeSingle: async () => {
          assert.deepEqual(filters, { id: row?.id, user_id: userId });
          return { data: row, error: null };
        },
      };
      return query;
    },
    async rpc(name, args) {
      rpcs.push({ name, args });
      return { error: null };
    },
  };
  const fetchFn = async (url, init) => {
    assert.match(url, /\/embeddings$/);
    assert.equal(JSON.parse(init.body).input.length, 1);
    return new Response(
      JSON.stringify({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  return { db, rpcs, fetchFn };
}

test('embedAnswerBank embeds an approved answer and writes it through the owner-scoped RPC', async () => {
  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
  process.env.EMBEDDING_MODEL = 'text-embedding-3-small';
  const row = {
    id: answerBankId, user_id: userId, question: 'What are your salary expectations?',
    answer: '$180k', provenance: 'candidate', embedded_at: null,
    updated_at: '2026-11-27T00:00:00.000Z',
  };
  const { db, rpcs, fetchFn } = harness(row);
  const result = await embedAnswerBank(
    { id: taskId, lease_token: 'lease', payload: { answerBankId, userId } },
    { db, fetchFn },
  );
  assert.deepEqual(result, { embedded: true, id: answerBankId });
  assert.equal(rpcs.filter((r) => r.name === 'check_task_lease').length, 2);
  const save = rpcs.find((r) => r.name === 'set_answer_bank_embedding');
  assert.equal(save.args.p_id, answerBankId);
  assert.equal(save.args.p_user_id, userId);
  assert.equal(JSON.parse(save.args.p_embedding).length, 1536);
});

test('embedAnswerBank skips unapproved and already-fresh rows', async () => {
  for (const row of [
    { id: answerBankId, provenance: 'agent_inferred', embedded_at: null, updated_at: '2026-11-27T00:00:00.000Z' },
    { id: answerBankId, provenance: 'candidate', embedded_at: '2026-11-27T01:00:00.000Z', updated_at: '2026-11-27T00:00:00.000Z' },
  ]) {
    const { db, rpcs } = harness(row);
    const result = await embedAnswerBank(
      { id: taskId, lease_token: 'lease', payload: { answerBankId, userId } },
      { db, fetchFn: async () => assert.fail('No provider call expected') },
    );
    assert.equal(result.embedded, false);
    assert.equal(rpcs.length, 0);
  }
});

test('embedExperienceAtom embeds a confirmed atom with its own owner scope', async () => {
  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
  const row = {
    id: atomId, user_id: userId, claim: 'Built React apps.', context: 'Led a team.',
    skills: ['react'], provenance: 'cv_import', embedded_at: null,
    updated_at: '2026-11-27T00:00:00.000Z',
  };
  const { db, rpcs, fetchFn } = harness(row, 'experience_atoms');
  const result = await embedExperienceAtom(
    { id: taskId, lease_token: 'lease', payload: { atomId, userId } },
    { db, fetchFn },
  );
  assert.deepEqual(result, { embedded: true, id: atomId });
  const save = rpcs.find((r) => r.name === 'set_experience_atom_embedding');
  assert.equal(save.args.p_id, atomId);
  assert.equal(save.args.p_user_id, userId);
});
