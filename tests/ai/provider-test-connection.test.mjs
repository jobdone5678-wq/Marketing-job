import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

import {
  testAiConnection,
  testConnectionOptions,
} from '../../src/lib/ai/test-connection.ts';
import { encryptSecret } from '../../src/lib/ai/encryption.ts';
import {
  saveProviderCredential,
} from '../../src/lib/ai/providers/store.ts';
import {
  saveUserAiProviderConfig,
  saveUserAiProviderSecret,
} from '../../src/lib/ai/ai-provider-data.ts';

const TEST_KEY = crypto.randomBytes(32).toString('hex');
process.env.AI_PROVIDER_ENCRYPTION_KEY = TEST_KEY;

const legacyMigrationSql = readFileSync(
  new URL('../fixtures/supabase-legacy/20261124000200_user_ai_provider_configs.sql', import.meta.url),
  'utf8',
);
const registryMigrationSql = readFileSync(
  new URL('../../supabase/migrations/20261222090000_ai_provider_registry.sql', import.meta.url),
  'utf8',
);

const PUBLIC_DNS = async () => [{ address: '8.8.8.8', family: 4 }];
const SECRET = 'sk-proj-test-secret-value-1234567890';

async function createTestDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE SCHEMA IF NOT EXISTS auth;

    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY,
      email text,
      raw_user_meta_data jsonb,
      created_at timestamptz DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE OR REPLACE FUNCTION auth.jwt()
    RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    $$;

    CREATE OR REPLACE FUNCTION public.handle_updated_at()
    RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await db.exec(legacyMigrationSql);
  await db.exec(registryMigrationSql);
  return db;
}

let userCounter = 0;
async function createUser(db) {
  userCounter += 1;
  const id = `99999999-9999-4000-8000-${String(userCounter).padStart(12, '0')}`;
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [
    id,
    `user${userCounter}@example.com`,
  ]);
  return id;
}

function makeRequest(userId, body) {
  return new Request('http://localhost/api/extension/ai/test-connection', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${userId}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function completionResponse(content, model = 'test-model', url = '') {
  if (String(url).includes('/responses')) {
    return Response.json({
      id: 'resp_test',
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      status: 'completed',
      model,
      output: [
        {
          type: 'message',
          id: 'msg_test',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: content, annotations: [] }],
        },
      ],
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
  }
  return Response.json({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
  });
}

function errorResponse(status, message) {
  return Response.json({ error: { message } }, { status });
}

function readJsonBody(init) {
  if (!init?.body) return null;
  if (typeof init.body === 'string') return JSON.parse(init.body);
  try {
    return JSON.parse(Buffer.from(init.body).toString('utf8'));
  } catch {
    return null;
  }
}

function getHeader(init, name) {
  const headers = new Headers(init?.headers);
  return headers.get(name);
}

function makeStubFetch({ text = 'OK', probe = '{"ok":true}', onRequest } = {}) {
  let callCount = 0;
  const requests = [];
  const fetchFn = async (url, init) => {
    callCount += 1;
    const payload = readJsonBody(init);
    const record = {
      call: callCount,
      url: String(url),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      payload,
    };
    requests.push(record);
    if (onRequest) await onRequest(record);
    if (callCount === 1) {
      return completionResponse(text, payload?.model, record.url);
    }
    return completionResponse(probe, payload?.model, record.url);
  };
  return { fetchFn, requests, get callCount() { return callCount; } };
}

function saveEnv(keys) {
  const previous = {};
  for (const key of keys) previous[key] = process.env[key];
  return () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  };
}

test('provider-aware test-connection endpoint', async (t) => {
  const db = await createTestDb();
  t.after(async () => {
    await db.close();
  });

  await t.test('preflight CORS remains available', () => {
    const origin = 'chrome-extension://ebhfafmnihndlaoibgjnfjhkjlnaencj';
    const response = testConnectionOptions(
      new Request('http://localhost/api/extension/ai/test-connection', {
        method: 'OPTIONS',
        headers: { Origin: origin },
      }),
    );
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  });

  await t.test('openai-compatible adapter verifies real text generation and structured probe true', async () => {
    const userId = await createUser(db);
    const modelId = 'deepseek/deepseek-chat';
    const stub = makeStubFetch({ probe: '{"ok":true}' });

    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openrouter',
        authType: 'api_key',
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId,
        credential: { apiKey: SECRET },
      }),
      { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.ok, true);
    assert.equal(body.message, 'Chat completion verified');
    assert.equal(body.providerId, 'openrouter');
    assert.equal(body.modelId, modelId);
    assert.deepEqual(body.capabilities, { structuredOutput: true });
    assert.equal(typeof body.latencyMs, 'number');

    assert.equal(stub.callCount, 2);
    for (const request of stub.requests) {
      assert.equal(request.url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(request.method, 'POST');
      assert.equal(getHeader({ headers: request.headers }, 'authorization'), `Bearer ${SECRET}`);
      assert.equal(request.payload.model, modelId);
    }
    const first = stub.requests[0];
    assert.equal(first.payload.messages[0].role, 'system');
    assert.equal(first.payload.messages[0].content, 'You are a connectivity check. Reply with OK.');
    assert.equal(first.payload.messages[1].content, 'Reply with OK.');
    const maxTokens = first.payload.max_tokens ?? first.payload.max_completion_tokens ?? first.payload.max_output_tokens;
    if (maxTokens !== undefined) assert.ok(maxTokens <= 32);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('openai adapter uses Authorization header, default URL, model, and custom headers', async () => {
    const userId = await createUser(db);
    const stub = makeStubFetch({ probe: '{"ok":true}' });

    const result = await testAiConnection(
      makeRequest(userId, {
        provider_id: 'openai',
        model_id: 'gpt-4o-mini',
        auth_type: 'api_key',
        credential: {
          api_key: SECRET,
          headers: { 'X-Connection-Test': 'enabled' },
          organization: 'org-test',
          project: 'proj-test',
        },
      }),
      { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.ok, true);
    assert.equal(body.providerId, 'openai');
    assert.equal(body.modelId, 'gpt-4o-mini');
    assert.deepEqual(body.capabilities, { structuredOutput: true });

    const first = stub.requests[0];
    assert.match(first.url, /^https:\/\/api\.openai\.com\/v1\/(responses|chat\/completions)$/);
    assert.equal(first.headers.get('authorization'), `Bearer ${SECRET}`);
    assert.equal(first.headers.get('x-connection-test'), 'enabled');
    assert.equal(first.headers.get('openai-organization'), 'org-test');
    assert.equal(first.headers.get('openai-project'), 'proj-test');
    assert.equal(first.payload.model, 'gpt-4o-mini');
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('v2 saved provider credential decrypts and uses stored origin/baseUrl', async () => {
    const userId = await createUser(db);
    await saveProviderCredential(
      userId,
      {
        provider_id: 'openai',
        auth_type: 'api_key',
        label: 'default',
        secret: SECRET,
      },
      { providerId: 'openai', authType: 'api_key', origin: 'https://api.openai.com' },
      db,
    );

    const stub = makeStubFetch({ probe: '{"ok":true}' });
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openai',
        modelId: 'gpt-4o-mini',
        apiKey: 'sk-pro••••7890',
      }),
      { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.ok, true);
    assert.equal(body.capabilities.structuredOutput, true);
    assert.ok(stub.requests[0].url.startsWith('https://api.openai.com/v1/'));
    assert.equal(stub.requests[0].headers.get('authorization'), `Bearer ${SECRET}`);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('structured capability probe false does not fail overall test', async () => {
    const userId = await createUser(db);
    const stub = makeStubFetch({ text: 'OK', probe: 'not-json-at-all' });

    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId: 'deepseek/deepseek-chat',
        apiKey: SECRET,
      }),
      { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.ok, true);
    assert.equal(body.capabilities.structuredOutput, false);
    assert.equal(stub.callCount, 2);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('provider invalid key returns 401', async () => {
    const userId = await createUser(db);
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openai',
        modelId: 'gpt-4o-mini',
        apiKey: SECRET,
      }),
      {
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async () => errorResponse(401, 'Invalid API key'),
      },
    );
    assert.equal(result.status, 401);
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.equal(body.providerStatus, 401);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('provider payment required returns 402', async () => {
    const userId = await createUser(db);
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId: 'deepseek/deepseek-chat',
        apiKey: SECRET,
      }),
      {
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async () =>
          Response.json({ error: { message: 'Upstream billing detail' } }, { status: 402 }),
      },
    );
    assert.equal(result.status, 402);
    const body = await result.json();
    assert.equal(body.code, 'PROVIDER_PAYMENT_REQUIRED');
    assert.equal(body.providerStatus, 402);
    assert.match(body.error, /account credits/);
    assert.doesNotMatch(body.error, /Upstream billing detail/);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('provider rate limit returns 429', async () => {
    const userId = await createUser(db);
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openai',
        modelId: 'gpt-4o-mini',
        apiKey: SECRET,
      }),
      {
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async () => errorResponse(429, 'Rate limit exceeded'),
      },
    );
    assert.equal(result.status, 429);
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.equal(body.providerStatus, 429);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('model not found returns 404 with MODEL_NOT_FOUND', async () => {
    const userId = await createUser(db);
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openai',
        modelId: 'gpt-does-not-exist',
        apiKey: SECRET,
      }),
      {
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async () => errorResponse(404, 'The model gpt-does-not-exist does not exist'),
      },
    );
    assert.equal(result.status, 404);
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'MODEL_NOT_FOUND');
    assert.match(body.error, /Model not found/i);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
  });

  await t.test('unknown provider is rejected without a provider request', async () => {
    const userId = await createUser(db);
    let called = false;
    const result = await testAiConnection(
      makeRequest(userId, {
        providerId: 'not-a-real-provider',
        modelId: 'some-model',
        apiKey: SECRET,
      }),
      {
        db,
        fetchFn: async () => {
          called = true;
          return completionResponse('OK');
        },
      },
    );
    assert.ok([400, 404].includes(result.status));
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.equal(called, false);
  });

  await t.test('unsupported authType and missing custom baseUrl are rejected', async () => {
    const userId = await createUser(db);
    const badAuth = await testAiConnection(
      makeRequest(userId, {
        providerId: 'openai',
        authType: 'none',
        modelId: 'gpt-4o-mini',
        apiKey: SECRET,
      }),
      { db, dnsLookup: PUBLIC_DNS, fetchFn: async () => assert.fail('fetch should not run') },
    );
    assert.equal(badAuth.status, 400);
    assert.equal((await badAuth.json()).code, 'INVALID_AUTH_TYPE');

    const customUserId = await createUser(db);
    const missingBase = await testAiConnection(
      makeRequest(customUserId, {
        providerId: 'custom',
        modelId: 'custom-model',
        apiKey: SECRET,
      }),
      { db, dnsLookup: PUBLIC_DNS, fetchFn: async () => assert.fail('fetch should not run') },
    );
    assert.equal(missingBase.status, 400);
    assert.match((await missingBase.json()).error, /base URL/i);
  });

  await t.test('missing API key returns 401', async () => {
    const restoreEnv = saveEnv(['OPENAI_API_KEY']);
    delete process.env.OPENAI_API_KEY;
    try {
      const userId = await createUser(db);
      let called = false;
      const result = await testAiConnection(
        makeRequest(userId, {
          providerId: 'openai',
          modelId: 'gpt-4o-mini',
        }),
        {
          db,
          dnsLookup: PUBLIC_DNS,
          fetchFn: async () => {
            called = true;
            return completionResponse('OK');
          },
        },
      );
      assert.equal(result.status, 401);
      const body = await result.json();
      assert.equal(body.ok, false);
      assert.equal(body.error, 'Provide an API key for this provider.');
      assert.equal(called, false);
    } finally {
      restoreEnv();
    }
  });

  await t.test('local provider is blocked without AI_ALLOW_LOCAL_ENDPOINTS', async () => {
    const restoreEnv = saveEnv(['AI_ALLOW_LOCAL_ENDPOINTS']);
    delete process.env.AI_ALLOW_LOCAL_ENDPOINTS;
    try {
      const userId = await createUser(db);
      const result = await testAiConnection(
        makeRequest(userId, {
          providerId: 'ollama',
          modelId: 'llama3.2',
        }),
        { db, fetchFn: async () => assert.fail('blocked local endpoint must not fetch') },
      );
      assert.ok([400, 403].includes(result.status));
      const body = await result.json();
      assert.equal(body.ok, false);
      assert.equal(body.code, 'LOCAL_ENDPOINT_BLOCKED');
    } finally {
      restoreEnv();
    }
  });

  await t.test('local provider is allowed for loopback port with AI_ALLOW_LOCAL_ENDPOINTS=1', async () => {
    const restoreEnv = saveEnv(['AI_ALLOW_LOCAL_ENDPOINTS']);
    process.env.AI_ALLOW_LOCAL_ENDPOINTS = '1';
    try {
      const userId = await createUser(db);
      const stub = makeStubFetch({ probe: '{"ok":true}' });
      const result = await testAiConnection(
        makeRequest(userId, {
          providerId: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          modelId: 'llama3.2',
          authType: 'none',
        }),
        { db, fetchFn: stub.fetchFn },
      );
      assert.equal(result.status, 200);
      const body = await result.json();
      assert.equal(body.ok, true);
      assert.equal(body.providerId, 'ollama');
      assert.equal(body.capabilities.structuredOutput, true);
      assert.equal(stub.requests[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
      assert.equal(stub.requests[0].payload.model, 'llama3.2');
    } finally {
      restoreEnv();
    }
  });

  await t.test('env var fallback works for server-managed provider mode', async () => {
    const restoreEnv = saveEnv(['GROQ_API_KEY']);
    process.env.GROQ_API_KEY = SECRET;
    try {
      const userId = await createUser(db);
      const stub = makeStubFetch({ probe: '{"ok":true}' });
      const result = await testAiConnection(
        makeRequest(userId, {
          mode: 'server',
          providerId: 'groq',
          modelId: 'llama-3.1-8b-instant',
        }),
        { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
      );
      assert.equal(result.status, 200);
      assert.equal(stub.requests[0].url, 'https://api.groq.com/openai/v1/chat/completions');
      assert.equal(stub.requests[0].headers.get('authorization'), `Bearer ${SECRET}`);
      assert.equal(JSON.stringify(await result.json()).includes(SECRET), false);
    } finally {
      restoreEnv();
    }
  });

  await t.test('legacy server Vercel AI Gateway behavior and message are preserved', async () => {
    const restoreEnv = saveEnv([
      'AI_PROVIDER',
      'AI_PROVIDER_DEFAULT_API_KEY',
      'AI_PROVIDER_DEFAULT_BASE_URL',
      'AI_PROVIDER_DEFAULT_MODEL',
      'AI_GATEWAY_API_KEY',
      'AI_GATEWAY_MODEL',
      'OPENAI_API_KEY',
      'OPENAI_BASE_URL',
      'OPENAI_MODEL',
      'SUBQ_API_KEY',
      'SUBQ_MODEL',
    ]);
    try {
      delete process.env.AI_PROVIDER_DEFAULT_API_KEY;
      delete process.env.AI_PROVIDER_DEFAULT_BASE_URL;
      delete process.env.AI_PROVIDER_DEFAULT_MODEL;
      delete process.env.OPENAI_API_KEY;
      delete process.env.OPENAI_BASE_URL;
      delete process.env.OPENAI_MODEL;
      delete process.env.SUBQ_API_KEY;
      delete process.env.SUBQ_MODEL;
      process.env.AI_PROVIDER = 'vercel_gateway';
      process.env.AI_GATEWAY_API_KEY = SECRET;
      process.env.AI_GATEWAY_MODEL = 'google/gemini-2.5-flash';

      const userId = await createUser(db);
      const stub = makeStubFetch({ text: 'OK', probe: '{"ok":true}' });
      const result = await testAiConnection(
        makeRequest(userId, { mode: 'server' }),
        { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
      );
      assert.equal(result.status, 200);
      const body = await result.json();
      assert.equal(
        body.message,
        'Vercel AI Gateway chat verified for google/gemini-2.5-flash',
      );
      assert.equal(stub.requests[0].url, 'https://ai-gateway.vercel.sh/v1/chat/completions');
      assert.equal(stub.requests[0].headers.get('authorization'), `Bearer ${SECRET}`);
      assert.equal(stub.requests[0].payload.model, 'google/gemini-2.5-flash');
      assert.equal(body.capabilities.structuredOutput, true);
    } finally {
      restoreEnv();
    }
  });

  await t.test('legacy portal_byok stored secret flow is preserved', async () => {
    const userId = await createUser(db);
    const plaintext = 'sk-or-v1-legacyportalsecret';
    await saveUserAiProviderConfig(
      {
        user_id: userId,
        mode: 'portal_byok',
        provider: 'openrouter',
        base_url: 'https://openrouter.ai/api/v1',
        model_id: 'deepseek-chat',
        routing: 'proxy',
        credential_source: 'portal',
        config_version: 1,
      },
      db,
    );
    const encrypted = encryptSecret(plaintext, userId, 'https://openrouter.ai');
    await saveUserAiProviderSecret(
      {
        user_id: userId,
        encrypted_api_key: encrypted.encrypted,
        iv: encrypted.iv,
        auth_tag: encrypted.authTag,
        key_origin: 'https://openrouter.ai',
        encryption_version: 1,
      },
      db,
    );

    const stub = makeStubFetch({ text: 'OK', probe: 'not-json' });
    const result = await testAiConnection(
      makeRequest(userId, {
        mode: 'portal_byok',
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId: 'deepseek-chat',
        apiKey: 'sk-or-••••9102',
      }),
      { db, fetchFn: stub.fetchFn, dnsLookup: PUBLIC_DNS },
    );
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.message, 'Chat completion verified');
    assert.equal(body.capabilities.structuredOutput, false);
    assert.equal(stub.requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(stub.requests[0].headers.get('authorization'), `Bearer ${plaintext}`);
    assert.equal(JSON.stringify(body).includes(plaintext), false);
  });

  await t.test('surfaces safe redacted upstream error detail on HTTP 429', async () => {
    const userId = await createUser(db);
    const secret = 'hub_secret_value_should_never_leak';
    const result = await testAiConnection(
      makeRequest(userId, {
        mode: 'portal_byok',
        providerId: 'custom',
        baseUrl: 'https://api.hub.sybil.com/v1',
        modelId: 'meta-llama/Llama-3.1-8B-Instruct',
        apiKey: secret,
      }),
      {
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async () =>
          errorResponse(429, `Free capacity is full right now for key ${secret}`),
      },
    );
    assert.equal(result.status, 429);
    const body = await result.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /Free capacity is full right now/);
    assert.equal(body.error.includes(secret), false);
    assert.equal(body.error.includes('[REDACTED_KEY]'), true);
  });
});
