import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { resolveDefaultServerAiConfig } = await import('../../src/lib/ai/server-ai-config.ts');
const {
  isModelUnavailableError,
  isPaymentRequiredError,
  formatModelUnavailableMessage,
  formatPaymentRequiredMessage,
} = await import('../../src/lib/ai/error-utils.ts');
const { FallbackProviderClient, isRetryableProviderError } = await import(
  '../../src/lib/ai/providers/fallback-client.ts'
);
const { ProviderClient, ProviderError } = await import('../../src/lib/ai/provider-client.ts');
const { verifyProviderModelAvailability } = await import(
  '../../src/lib/ai/providers/discovery.ts'
);
const { generateCoverLetter } = await import('../../src/lib/cover-letters/generator.ts');

const ENV_KEYS = [
  'AI_PROVIDER',
  'AI_PROVIDER_DEFAULT_API_KEY',
  'AI_PROVIDER_DEFAULT_BASE_URL',
  'AI_PROVIDER_DEFAULT_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'OPENROUTER_API_KEY',
  'AI_GATEWAY_API_KEY',
  'AI_GATEWAY_MODEL',
  'SUBQ_API_KEY',
  'SUBQ_MODEL',
];

function withCleanEnv(fn) {
  const prev = {};
  for (const key of ENV_KEYS) prev[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of ENV_KEYS) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    });
}

test('server-ai-config: matching OpenRouter config and OPENROUTER_API_KEY both resolve cleanly', async () => {
  await withCleanEnv(() => {
    process.env.AI_PROVIDER = 'openrouter';
    process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api/v1';
    process.env.OPENAI_API_KEY = 'sk-or-v1-test-openrouter-secret';
    process.env.OPENAI_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

    const cfg = resolveDefaultServerAiConfig();
    assert.equal(cfg.configurationError, undefined);
    assert.equal(cfg.providerId, 'openrouter');
    assert.equal(cfg.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(cfg.model, 'nvidia/nemotron-3-ultra-550b-a55b:free');
    assert.equal(cfg.apiKey, 'sk-or-v1-test-openrouter-secret');
  });

  await withCleanEnv(() => {
    process.env.AI_PROVIDER = 'openrouter';
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-dedicated-openrouter-key';
    process.env.OPENAI_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

    const cfg = resolveDefaultServerAiConfig();
    assert.equal(cfg.configurationError, undefined);
    assert.equal(cfg.providerId, 'openrouter');
    assert.equal(cfg.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(cfg.apiKey, 'sk-or-v1-dedicated-openrouter-key');
  });
});

test('server-ai-config: mismatches return configurationError without silent redirect, paid model swap, or key leak', async () => {
  const secret = 'sk-or-v1-never-leak-this-secret-value';

  // AI_PROVIDER vs base URL host mismatch
  await withCleanEnv(() => {
    process.env.AI_PROVIDER = 'openrouter';
    process.env.OPENAI_BASE_URL = 'https://api.tokenrouter.com/v1';
    process.env.OPENAI_API_KEY = secret;
    process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash-1017-free';

    const cfg = resolveDefaultServerAiConfig();
    assert.ok(cfg.configurationError, 'expected configurationError on provider/host mismatch');
    assert.equal(cfg.apiKey, '');
    assert.doesNotMatch(cfg.configurationError, new RegExp(secret));
    assert.notEqual(cfg.model, 'openai/gpt-4o-mini');
  });

  // Key prefix vs base URL host mismatch (no explicit AI_PROVIDER)
  await withCleanEnv(() => {
    process.env.OPENAI_BASE_URL = 'https://api.tokenrouter.com/v1';
    process.env.OPENAI_API_KEY = secret;
    process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash-1017-free';

    const cfg = resolveDefaultServerAiConfig();
    assert.ok(cfg.configurationError, 'expected configurationError on key/host mismatch');
    assert.equal(cfg.apiKey, '');
    assert.doesNotMatch(cfg.configurationError, new RegExp(secret));
    assert.notEqual(cfg.model, 'openai/gpt-4o-mini');
  });

  // AI_PROVIDER vs key prefix mismatch
  await withCleanEnv(() => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = secret;

    const cfg = resolveDefaultServerAiConfig();
    assert.ok(cfg.configurationError, 'expected configurationError on provider/key mismatch');
    assert.equal(cfg.apiKey, '');
    assert.doesNotMatch(cfg.configurationError, new RegExp(secret));
  });

  // Google host with incompatible model override
  await withCleanEnv(() => {
    process.env.OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
    process.env.OPENAI_API_KEY = 'AIzaSyTestGoogleKeyValue';
    process.env.OPENAI_MODEL = 'gpt-4o-mini';

    const cfg = resolveDefaultServerAiConfig();
    assert.ok(cfg.configurationError, 'expected configurationError on Google/model mismatch');
    assert.equal(cfg.apiKey, '');
  });
});

test('config.ts delegates to server-ai-config and removes legacy xkiro/obsolete model rewrites', () => {
  const src = readFileSync(new URL('../../src/lib/ai/config.ts', import.meta.url), 'utf8');
  assert.match(src, /resolveDefaultServerAiConfig/);
  assert.equal(src.includes('sk-xt-'), false);
  assert.equal(src.includes('xkiro'), false);
  assert.equal(src.includes('mistral-large-4-0'), false);
  assert.equal(src.includes('muse-spark-1.3'), false);
  assert.equal(src.includes('gemini-2.0-flash'), false);
});

test('error-utils: classifies model unavailable and payment required with actionable owner-specific messages', () => {
  const notFound = new ProviderError(
    'The requested model does not exist or is not available to this API key. (request id: 20261231041109570874140vbMNo6Ui)',
    404,
    'NOT_FOUND',
  );
  assert.equal(isModelUnavailableError(notFound), true);
  assert.equal(isPaymentRequiredError(notFound), false);

  const byokMsg = formatModelUnavailableMessage({
    modelId: 'deepseek/deepseek-v4.1-flash-1017-free',
    baseUrl: 'https://api.tokenrouter.com/v1',
    providerId: 'custom',
    source: 'provider_settings',
    providerMode: 'portal_byok',
  });
  assert.match(byokMsg, /deepseek\/deepseek-v4\.1-flash-1017-free/);
  assert.match(byokMsg, /api\.tokenrouter\.com/);
  assert.match(byokMsg, /Portal AI Provider Settings/i);
  assert.equal(byokMsg.includes('20261231041109570874140vbMNo6Ui'), false);

  const serverMsg = formatModelUnavailableMessage({
    modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    providerId: 'openrouter',
    source: 'server_default',
    providerMode: 'server',
  });
  assert.match(serverMsg, /openrouter\.ai/);
  assert.match(serverMsg, /server AI configuration/i);

  const payErr = new ProviderError('Payment Required', 402, 'PAYMENT_REQUIRED');
  assert.equal(isPaymentRequiredError(payErr), true);
  assert.match(
    formatPaymentRequiredMessage({
      baseUrl: 'https://api.subq.ai/v1',
      providerMode: 'portal_byok',
    }),
    /402/,
  );
});

class StubClient extends ProviderClient {
  constructor(providerId, model, handler) {
    super({ baseUrl: 'https://example.test/v1', model, timeoutMs: 1000 });
    this.providerId = providerId;
    this.handler = handler;
    this.calls = 0;
  }
  async generateChatCompletion() {
    this.calls += 1;
    return this.handler();
  }
}

test('fallback-client: 404 never triggers silent fallback; only explicit opt-in retry_on allows it', async () => {
  const err404 = new ProviderError('Model missing', 404, 'NOT_FOUND');
  assert.equal(isRetryableProviderError(err404), false);
  assert.equal(isRetryableProviderError(err404, ['rate_limit', 'timeout']), false);
  assert.equal(isRetryableProviderError(err404, ['model_not_found']), true);
  assert.equal(isRetryableProviderError(err404, ['not_found']), true);

  const primaryDefault = new StubClient('openrouter', 'old-model', () => {
    throw err404;
  });
  const backupDefault = new StubClient('openrouter', 'new-free-model', () => ({
    text: 'ok',
    status: 'OK',
  }));
  const defaultClient = new FallbackProviderClient({
    chain: [
      { providerId: 'openrouter', modelId: 'old-model', client: primaryDefault },
      { providerId: 'openrouter', modelId: 'new-free-model', client: backupDefault },
    ],
    policy: {
      user_id: 'u1',
      enabled: true,
      consent_version: 1,
      consent_at: new Date().toISOString(),
      consented_provider_ids: [],
      max_attempts: 2,
      retry_on: ['rate_limit', 'timeout', 'network', 'server_error'],
      cooldown_seconds: 60,
      chain: [],
      updated_at: new Date().toISOString(),
    },
  });
  await assert.rejects(() => defaultClient.generateChatCompletion([{ role: 'user', content: 'hi' }]));
  assert.equal(backupDefault.calls, 0);

  const primaryOptIn = new StubClient('openrouter', 'old-model', () => {
    throw err404;
  });
  const backupOptIn = new StubClient('openrouter', 'new-free-model', () => ({
    text: 'recovered',
    status: 'OK',
  }));
  const optInClient = new FallbackProviderClient({
    chain: [
      { providerId: 'openrouter', modelId: 'old-model', client: primaryOptIn },
      { providerId: 'openrouter', modelId: 'new-free-model', client: backupOptIn },
    ],
    policy: {
      user_id: 'u1',
      enabled: true,
      consent_version: 1,
      consent_at: new Date().toISOString(),
      consented_provider_ids: [],
      max_attempts: 2,
      retry_on: ['model_not_found'],
      cooldown_seconds: 60,
      chain: [],
      updated_at: new Date().toISOString(),
    },
  });
  const result = await optInClient.generateChatCompletion([{ role: 'user', content: 'hi' }]);
  assert.equal(result.text, 'recovered');
  assert.equal(primaryOptIn.calls, 1);
  assert.equal(backupOptIn.calls, 1);
});

test('verifyProviderModelAvailability checks configured /models endpoint without leaking credentials', async () => {
  const dnsLookup = async () => [{ address: '104.18.6.192', family: 4 }];
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        data: [{ id: 'nvidia/nemotron-3-ultra-550b-a55b:free' }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

  const found = await verifyProviderModelAvailability({
    providerId: 'openrouter',
    modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    credential: { apiKey: 'sk-or-v1-test-key' },
    fetchFn: mockFetch,
    dnsLookup,
  });
  assert.equal(found.ok, true);
  assert.equal(found.available, true);

  const missing = await verifyProviderModelAvailability({
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-v4.1-flash-1017-free',
    credential: { apiKey: 'sk-or-v1-test-key' },
    fetchFn: mockFetch,
    dnsLookup,
  });
  assert.equal(missing.ok, true);
  assert.equal(missing.available, false);
});

function createFakeCoverLetterDb({ providerMode = 'portal_byok' } = {}) {
  const tables = {
    candidates: [
      {
        id: 'cand-1',
        user_id: 'user-1',
        full_name: 'Jane Doe',
        provenance_status: 'confirmed',
        confirmed_facts: {
          full_name: 'Jane Doe',
          skills: ['TypeScript', 'Node.js'],
        },
        updated_at: '2026-12-30T00:00:00.000Z',
      },
    ],
    profiles: [{ id: 'user-1', full_name: 'Jane Doe', email: 'jane@example.com' }],
    user_ai_provider_configs: [{ user_id: 'user-1', mode: providerMode }],
    candidate_documents: [],
  };
  const makeQuery = (table) => {
    let rows = [...(tables[table] || [])];
    const builder = {
      select() { return builder; },
      eq(col, val) { rows = rows.filter((r) => r[col] === val); return builder; },
      or() { return builder; },
      in(col, vals) { rows = rows.filter((r) => vals.includes(r[col])); return builder; },
      order() { return builder; },
      limit(n) { rows = rows.slice(0, n); return builder; },
      update() { return builder; },
      upsert: async () => ({ data: null, error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then(resolve, reject) {
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return builder;
  };
  return {
    from: (table) => makeQuery(table),
    storage: {
      from: () => ({
        download: async () => ({ data: null, error: new Error('not found') }),
      }),
    },
  };
}

test('generateCoverLetter maps 404 model missing to MODEL_NOT_FOUND and 402 to PAYMENT_REQUIRED', async () => {
  const db = createFakeCoverLetterDb({ providerMode: 'portal_byok' });

  const missingModelClient = {
    model: 'deepseek/deepseek-v4.1-flash-1017-free',
    baseUrl: 'https://api.tokenrouter.com/v1',
    selectionSource: 'provider_settings',
    resolvedProviderId: 'custom',
    generateChatCompletion: async () => {
      throw new ProviderError(
        'The requested model does not exist or is not available to this API key. (request id: 20261231041109570874140vbMNo6Ui)',
        404,
        'NOT_FOUND',
      );
    },
  };

  await assert.rejects(
    () =>
      generateCoverLetter(
        'user-1',
        { jobTitle: 'Senior Engineer', companyName: 'Suno', regenerate: false },
        { db, providerClient: missingModelClient },
      ),
    (err) => {
      assert.equal(err.code, 'MODEL_NOT_FOUND');
      assert.equal(err.status, 404);
      assert.match(err.message, /api\.tokenrouter\.com/);
      assert.match(err.message, /Portal AI Provider Settings/i);
      assert.equal(err.message.includes('20261231041109570874140vbMNo6Ui'), false);
      return true;
    },
  );

  const paymentClient = {
    model: 'subq-savant-1.4',
    baseUrl: 'https://api.subq.ai/v1',
    selectionSource: 'provider_settings',
    resolvedProviderId: 'custom',
    generateChatCompletion: async () => {
      throw new ProviderError('Payment Required', 402, 'PAYMENT_REQUIRED');
    },
  };

  await assert.rejects(
    () =>
      generateCoverLetter(
        'user-1',
        { jobTitle: 'Senior Engineer', companyName: 'Suno', regenerate: false },
        { db, providerClient: paymentClient },
      ),
    (err) => {
      assert.equal(err.code, 'PAYMENT_REQUIRED');
      assert.equal(err.status, 402);
      assert.match(err.message, /api\.subq\.ai/);
      return true;
    },
  );
});
