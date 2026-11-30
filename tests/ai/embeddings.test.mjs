import assert from 'node:assert/strict';
import test from 'node:test';
import { embedTexts, embeddingConfig } from '../../src/lib/ai/embeddings.ts';

const originalEnv = { ...process.env };
test.afterEach(() => {
  process.env = { ...originalEnv };
});

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('embeddingConfig prefers explicit embedding settings and prefixes gateway models', () => {
  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://ai-gateway.vercel.sh/v1';
  delete process.env.EMBEDDING_MODEL;
  const config = embeddingConfig();
  assert.equal(config.apiKey, 'embed-key');
  assert.equal(config.baseUrl, 'https://ai-gateway.vercel.sh/v1');
  assert.equal(config.model, 'openai/text-embedding-3-small');
  assert.equal(config.dimensions, 1536);
});

test('embedTexts sends one request for all inputs and preserves their order', async () => {
  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
  process.env.EMBEDDING_MODEL = 'text-embedding-3-small';
  let captured;
  const fetchFn = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) };
    return response({
      data: [
        { index: 1, embedding: Array(1536).fill(0.2) },
        { index: 0, embedding: Array(1536).fill(0.1) },
      ],
    });
  };
  const vectors = await embedTexts(['first question', 'second question'], { fetchFn });
  assert.equal(captured.url, 'https://api.openai.com/v1/embeddings');
  assert.deepEqual(captured.body.input, ['first question', 'second question']);
  assert.equal(vectors.length, 2);
  assert.equal(vectors[0][0], 0.1);
  assert.equal(vectors[1][0], 0.2);
});

test('embedTexts rejects a missing key and a dimension mismatch', async () => {
  process.env.EMBEDDING_API_KEY = '';
  process.env.AI_PROVIDER_DEFAULT_API_KEY = '';
  process.env.OPENAI_API_KEY = '';
  process.env.AI_GATEWAY_API_KEY = '';
  await assert.rejects(() => embedTexts(['q']), /EMBEDDING_API_KEY/);

  process.env.EMBEDDING_API_KEY = 'embed-key';
  process.env.EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
  await assert.rejects(
    () => embedTexts(['q'], { fetchFn: async () => response({ data: [{ index: 0, embedding: [0.1] }] }) }),
    /1536/,
  );
});
