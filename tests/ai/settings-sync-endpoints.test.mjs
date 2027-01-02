import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import dns from 'node:dns/promises';
import {
  encryptSecret,
  decryptSecret,
  getEncryptionKey,
} from '../../src/lib/ai/encryption.ts';
import {
  getExtensionAiSettings as getSettings,
  settingsOptions as settingsPreflight,
  putExtensionAiSettings as putSettings,
  maskApiKey,
} from '../../src/lib/ai/extension-settings-service.ts';
import {
  testAiConnection as testConnection,
  testConnectionOptions,
} from '../../src/lib/ai/test-connection.ts';

const migrationSql = readFileSync(
  new URL('../fixtures/supabase-legacy/20261124000200_user_ai_provider_configs.sql', import.meta.url),
  'utf8'
);

const TEST_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.AI_PROVIDER_ENCRYPTION_KEY = TEST_KEY;

const USER_1 = '11111111-1111-4000-8000-111111111111';
const USER_2 = '22222222-2222-4000-8000-222222222222';

test('settings advertises an extension PUT and rejects a bare profile UUID in production', async () => {
  const url = 'http://localhost/api/extension/ai/settings';
  const origin = 'chrome-extension://ebhfafmnihndlaoibgjnfjhkjlnaencj';
  const response = settingsPreflight(new Request(url, { method: 'OPTIONS', headers: { Origin: origin } }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.match(response.headers.get('access-control-allow-methods'), /\bPUT\b/);
  assert.equal((await getSettings(new Request(url, {
    headers: { Origin: origin, Authorization: `Bearer ${USER_1}` },
  }))).status, 401);

  const testUrl = 'http://localhost/api/extension/ai/test-connection';
  const testPreflight = testConnectionOptions(new Request(testUrl, { method: 'OPTIONS', headers: { Origin: origin } }));
  assert.equal(testPreflight.status, 204);
  assert.equal(testPreflight.headers.get('access-control-allow-origin'), origin);
  assert.match(testPreflight.headers.get('access-control-allow-methods'), /\bPOST\b/);
  const testUnauth = await testConnection(new Request(testUrl, { method: 'POST', headers: { Origin: origin } }));
  assert.equal(testUnauth.status, 401);
  assert.equal(testUnauth.headers.get('access-control-allow-origin'), origin);
});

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
      created_at timestamptz DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE OR REPLACE FUNCTION public.handle_updated_at()
    RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'user1@example.com')`, [USER_1]);
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'user2@example.com')`, [USER_2]);
  await db.exec(migrationSql);

  return db;
}

test('AI Settings Sync & Test Connection Endpoints', async (t) => {
  const db = await createTestDb();
  t.after(async () => {
    await db.close();
  });

  await t.test('maskApiKey formats sensitive tokens correctly', () => {
    assert.equal(maskApiKey('sk-or-v1-abcdef0123456789102'), 'sk-or-••••9102');
    assert.equal(maskApiKey('sk-or-9102'), 'sk-or-••••9102');
    assert.equal(maskApiKey('sk-abcdef1234'), 'sk-abc••••1234');
    assert.equal(maskApiKey('short'), '••••rt');
    assert.equal(maskApiKey(''), '');
  });

  await t.test('Authentication: rejects unauthenticated requests with 401', async () => {
    const unauthReq = new Request('http://localhost/api/extension/ai/settings');
    const resGet = await getSettings(unauthReq, { db });
    assert.equal(resGet.status, 401);

    const resPut = await putSettings(unauthReq, { db });
    assert.equal(resPut.status, 401);

    const resTest = await testConnection(unauthReq, { db });
    assert.equal(resTest.status, 401);
  });

  await t.test('GET /api/extension/ai/settings returns defaults when no configuration exists', async () => {
    const req = new Request('http://localhost/api/extension/ai/settings', {
      headers: { Authorization: `Bearer ${USER_1}` },
    });
    const res = await getSettings(req, { db });
    assert.equal(res.status, 200);

    const body = await res.json();
    assert.equal(body.mode, 'server');
    assert.equal(body.provider, 'server');
    assert.equal(body.hasApiKey, false);
    assert.equal(body.maskedApiKey, null);
    assert.equal(body.configVersion, 1);
  });

  await t.test('initial PUT rejects a version other than the default without creating settings', async () => {
    const request = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + USER_1 },
      body: JSON.stringify({ mode: 'server', configVersion: 99999 }),
    });
    const response = await putSettings(request, { db });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).currentVersion, 1);
    const read = await getSettings(new Request(request.url, { headers: request.headers }), { db });
    assert.equal((await read.json()).configVersion, 1);
  });

  await t.test('PUT /api/extension/ai/settings validates payload with Zod', async () => {
    // Invalid URL for baseUrl
    const badUrlReq = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'portal_byok',
        baseUrl: 'invalid-url-not-http',
      }),
    });
    const badUrlRes = await putSettings(badUrlReq, { db });
    assert.equal(badUrlRes.status, 400);

    // Invalid mode
    const badModeReq = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'invalid_mode_xyz',
      }),
    });
    const badModeRes = await putSettings(badModeReq, { db });
    assert.equal(badModeRes.status, 400);
  });

  await t.test('PUT /api/extension/ai/settings encrypts API key with AAD and saves config', async () => {
    const plainApiKey = 'sk-or-v1-abcdef0123456789102';
    const baseUrl = 'https://openrouter.ai/api/v1';

    const req = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'portal_byok',
        provider: 'openrouter',
        baseUrl,
        modelId: 'deepseek/deepseek-chat',
        apiKey: plainApiKey,
        configVersion: 1,
      }),
    });

    const res = await putSettings(req, { db });
    assert.equal(res.status, 200);

    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.configVersion, 2, 'configVersion must be incremented to 2');
    assert.equal(body.mode, 'portal_byok');
    assert.equal(body.provider, 'openrouter');
    assert.equal(body.hasApiKey, true);

    // Verify database row in private.user_ai_provider_secrets
    const secretRow = await db.query(
      `SELECT * FROM private.user_ai_provider_secrets WHERE user_id = $1`,
      [USER_1]
    );
    assert.equal(secretRow.rows.length, 1);
    const row = secretRow.rows[0];
    assert.notEqual(row.encrypted_api_key, plainApiKey, 'Plaintext secret must never be stored');
    assert.ok(row.iv);
    assert.ok(row.auth_tag);
    assert.ok(row.key_origin);

    // Verify secret decrypts with AAD (userId:origin)
    const decrypted = decryptSecret(
      {
        encrypted: row.encrypted_api_key,
        iv: row.iv,
        authTag: row.auth_tag,
      },
      USER_1,
      row.key_origin
    );
    assert.equal(decrypted, plainApiKey, 'Decrypted secret must match original key');
  });

  await t.test('GET /api/extension/ai/settings returns masked key and never exposes plaintext', async () => {
    const req = new Request('http://localhost/api/extension/ai/settings', {
      headers: { Authorization: `Bearer ${USER_1}` },
    });
    const res = await getSettings(req, { db });
    assert.equal(res.status, 200);

    const body = await res.json();
    assert.equal(body.hasApiKey, true);
    assert.equal(body.maskedApiKey, 'sk-or-••••9102');
    assert.equal(body.configVersion, 2);
    assert.equal(body.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(body.modelId, 'deepseek/deepseek-chat');

    // Ensure plaintext key is never in the response
    const rawJson = JSON.stringify(body);
    assert.equal(rawJson.includes('abcdef0123456789102'), false);
    assert.equal(body.apiKey, undefined);
  });

  await t.test('Optimistic locking: PUT fails with 409 if config_version does not match', async () => {
    // Current database version is 2. Client sends stale version 1.
    const staleReq = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'portal_byok',
        configVersion: 1, // Stale version!
        modelId: 'openai/gpt-4o',
      }),
    });

    const res = await putSettings(staleReq, { db });
    assert.equal(res.status, 409, 'Must return HTTP 409 on optimistic locking conflict');

    const body = await res.json();
    assert.equal(body.currentVersion, 2);
  });

  await t.test('PUT without apiKey retains existing encrypted secret without overwriting', async () => {
    // Read existing encrypted secret before update
    const beforeRow = await db.query(
      `SELECT * FROM private.user_ai_provider_secrets WHERE user_id = $1`,
      [USER_1]
    );
    const originalCipher = beforeRow.rows[0].encrypted_api_key;

    // Update settings with configVersion: 2, but NO apiKey (or masked apiKey)
    const updateReq = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'portal_byok',
        configVersion: 2,
        modelId: 'deepseek/deepseek-coder',
        apiKey: 'sk-or-••••9102', // Sending masked key should NOT overwrite secret
      }),
    });

    const res = await putSettings(updateReq, { db });
    assert.equal(res.status, 200);

    const body = await res.json();
    assert.equal(body.configVersion, 3);
    assert.equal(body.hasApiKey, true);

    // Verify secret in database is still intact
    const afterRow = await db.query(
      `SELECT * FROM private.user_ai_provider_secrets WHERE user_id = $1`,
      [USER_1]
    );
    assert.equal(afterRow.rows[0].encrypted_api_key, originalCipher, 'Original encrypted key must be retained');

    const decrypted = decryptSecret(
      {
        encrypted: afterRow.rows[0].encrypted_api_key,
        iv: afterRow.rows[0].iv,
        authTag: afterRow.rows[0].auth_tag,
      },
      USER_1,
      afterRow.rows[0].key_origin
    );
    assert.equal(decrypted, 'sk-or-v1-abcdef0123456789102');
  });

  await t.test('POST /api/extension/ai/test-connection blocks loopback and metadata IPs via SSRF guard', async () => {
    const blockedUrls = [
      'http://127.0.0.1:11434',
      'http://localhost:11434',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal',
      'http://10.0.0.1/v1',
      'http://[::1]:8080',
    ];

    for (const url of blockedUrls) {
      const req = new Request('http://localhost/api/extension/ai/test-connection', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${USER_1}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          baseUrl: url,
          apiKey: 'test-key',
        }),
      });

      const res = await testConnection(req, { db });
      assert.equal(res.status, 400, `Expected HTTP 400 for blocked SSRF URL: ${url}`);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.ok(
        ['BLOCKED_IP', 'BLOCKED_HOST', 'DISALLOWED_PORT', 'DISALLOWED_HOST'].includes(body.code),
        `Unexpected code: ${body.code} for URL: ${url}`
      );
    }
  });

  await t.test('POST /api/extension/ai/test-connection succeeds when provider responds with 200', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const mockFetch = async (url, options) => {
      assert.match(String(url), /\/chat\/completions$/);
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).model, 'deepseek-chat');
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const req = new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'test-key',
        modelId: 'deepseek-chat',
      }),
    });

    const res = await testConnection(req, { db, fetchFn: mockFetch });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.message, 'Chat completion verified');
  });

  await t.test('POST /api/extension/ai/test-connection returns 401 when provider rejects credentials', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const mockFetch = async () => {
      return new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const req = new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'invalid-key',
        modelId: 'deepseek-chat',
      }),
    });

    const res = await testConnection(req, { db, fetchFn: mockFetch });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.ok, false);
  });

  await t.test('Extension Test Connection reports provider billing failures without using the server key', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const request = new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: { Authorization: `Bearer ${USER_1}` },
      body: JSON.stringify({
        mode: 'extension_byok',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'extension-fixture-key',
        modelId: 'deepseek/deepseek-chat',
      }),
    });
    const result = await testConnection(request, { db, fetchFn: async (url, options) => {
      assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer extension-fixture-key');
      return Response.json({ error: { message: 'Upstream billing detail' } }, { status: 402 });
    } });
    assert.equal(result.status, 402);
    const body = await result.json();
    assert.equal(body.code, 'PROVIDER_PAYMENT_REQUIRED');
    assert.equal(body.providerStatus, 402);
    assert.match(body.error, /account credits/);
    assert.doesNotMatch(body.error, /Upstream billing detail/);
  });

  await t.test('SUBQ Test Connection omits unsupported temperatures in both provider clients', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const previous = process.env.SERVER_ENABLE_VERCEL_AI_SDK;
    try {
      for (const useSdk of ['true', 'false']) {
        process.env.SERVER_ENABLE_VERCEL_AI_SDK = useSdk;
        const request = new Request('http://localhost/api/extension/ai/test-connection', {
          method: 'POST',
          headers: { Authorization: `Bearer ${USER_1}` },
          body: JSON.stringify({
            mode: 'portal_byok',
            baseUrl: 'https://api.subq.ai/v1',
            apiKey: 'subq-fixture-key',
            modelId: 'subq-savant-1.4',
          }),
        });
        const result = await testConnection(request, { db, fetchFn: async (url, options) => {
          assert.equal(String(url), 'https://api.subq.ai/v1/chat/completions');
          const payload = JSON.parse(options.body);
          assert.equal(payload.model, 'subq-savant-1.4');
          assert.equal(Object.hasOwn(payload, 'temperature'), false);
          return Response.json({ choices: [{ message: { content: 'OK' } }] });
        } });
        assert.equal(result.status, 200);
      }
    } finally {
      if (previous === undefined) delete process.env.SERVER_ENABLE_VERCEL_AI_SDK;
      else process.env.SERVER_ENABLE_VERCEL_AI_SDK = previous;
    }
  });

  await t.test('Server Test Connection rejects an OpenAI key paired with SUBQ before calling a provider', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => assert.fail('No provider should be resolved'));
    const env = { ...process.env };
    try {
      process.env.AI_PROVIDER = 'openai';
      delete process.env.AI_PROVIDER_DEFAULT_API_KEY;
      delete process.env.SUBQ_API_KEY;
      process.env.OPENAI_API_KEY = 'sk-proj-fixture';
      process.env.OPENAI_BASE_URL = 'https://api.subq.ai/v1';
      process.env.OPENAI_MODEL = 'subq-savant-1.4';
      const request = new Request('http://localhost/api/extension/ai/test-connection', {
        method: 'POST',
        headers: { Authorization: `Bearer ${USER_1}` },
        body: JSON.stringify({ mode: 'server' }),
      });
      const result = await testConnection(request, {
        db,
        fetchFn: async () => assert.fail('Do not send the mismatched key to either provider'),
      });
      assert.equal(result.status, 503);
      const body = await result.json();
      assert.equal(body.code, 'AI_CONFIG_MISMATCH');
      assert.match(body.error, /key issued by SUBQ/);
    } finally {
      process.env = env;
    }
  });

  await t.test('Server Test Connection sends a SUBQ-scoped key only to the official SUBQ host', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const env = { ...process.env };
    const makeRequest = () => new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: { Authorization: `Bearer ${USER_1}` },
      body: JSON.stringify({ mode: 'server' }),
    });
    try {
      delete process.env.AI_PROVIDER_DEFAULT_API_KEY;
      delete process.env.SUBQ_MODEL;
      process.env.AI_PROVIDER = 'openai';
      process.env.OPENAI_BASE_URL = 'https://api.subq.ai/v1';
      process.env.OPENAI_API_KEY = 'sk-proj-unrelated-fixture';
      process.env.SUBQ_API_KEY = 'sk-proj-subq-fixture';
      const fetchFn = async (url, options) => {
        assert.equal(String(url), 'https://api.subq.ai/v1/chat/completions');
        assert.equal(new Headers(options.headers).get('authorization'), 'Bearer sk-proj-subq-fixture');
        const payload = JSON.parse(options.body);
        assert.equal(payload.model, 'subq-savant-1.4');
        assert.equal(Object.hasOwn(payload, 'temperature'), false);
        return Response.json({ choices: [{ message: { content: 'OK' } }] });
      };
      assert.equal((await testConnection(makeRequest(), { db, fetchFn })).status, 200);

      process.env.AI_PROVIDER = 'subq';
      process.env.OPENAI_BASE_URL = 'https://unrelated.example/v1';
      assert.equal((await testConnection(makeRequest(), { db, fetchFn })).status, 200);

      delete process.env.SUBQ_API_KEY;
      const missing = await testConnection(makeRequest(), {
        db,
        fetchFn: async () => assert.fail('Do not fall back to an unrelated credential'),
      });
      assert.equal(missing.status, 503);
      assert.match((await missing.json()).error, /SUBQ_API_KEY/);
    } finally {
      process.env = env;
    }
  });

  await t.test('Server Test Connection rejects mismatched base URL and uses clean server key for chat outage', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const env = { ...process.env };
    try {
      delete process.env.AI_PROVIDER;
      delete process.env.AI_PROVIDER_DEFAULT_API_KEY;
      process.env.OPENAI_API_KEY = 'sk-proj-test';
      process.env.OPENAI_BASE_URL = 'https://stale.example/v1';
      process.env.OPENAI_MODEL = 'hy4-flash:free';
      const mismatchReq = new Request('http://localhost/api/extension/ai/test-connection', {
        method: 'POST',
        headers: { Authorization: `Bearer ${USER_1}` },
        body: JSON.stringify({ mode: 'server', baseUrl: 'https://another.example/v1' }),
      });
      const mismatchRes = await testConnection(mismatchReq, { db });
      assert.equal(mismatchRes.status, 503);
      assert.equal((await mismatchRes.json()).code, 'AI_CONFIG_MISMATCH');

      delete process.env.OPENAI_BASE_URL;
      delete process.env.OPENAI_MODEL;
      const req = new Request('http://localhost/api/extension/ai/test-connection', {
        method: 'POST',
        headers: { Authorization: `Bearer ${USER_1}` },
        body: JSON.stringify({ mode: 'server', baseUrl: 'https://another.example/v1' }),
      });
      const res = await testConnection(req, { db, fetchFn: async (url, options) => {
        assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
        assert.equal(new Headers(options.headers).get('authorization'), 'Bearer sk-proj-test');
        assert.equal(JSON.parse(options.body).model, 'gpt-4o-mini');
        return new Response('<html>Unavailable</html>', {
          status: 503,
          headers: { 'content-type': 'text/html' },
        });
      } });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).providerStatus, 503);
    } finally {
      process.env = env;
    }
  });

  await t.test('explicit Vercel AI Gateway bypasses legacy credentials and models', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const env = { ...process.env };
    const makeRequest = () => new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: { Authorization: `Bearer ${USER_1}` },
      body: JSON.stringify({ mode: 'server' }),
    });
    try {
      process.env.AI_PROVIDER = 'vercel_gateway';
      process.env.AI_PROVIDER_DEFAULT_API_KEY = 'legacy-default-key';
      process.env.AI_PROVIDER_DEFAULT_BASE_URL = 'https://api.cent-ai.dev/v1';
      process.env.AI_PROVIDER_DEFAULT_MODEL = 'hy4-flash:free';
      process.env.OPENAI_API_KEY = 'legacy-openai-key';
      process.env.AI_GATEWAY_MODEL = 'google/gemini-2.5-flash';
      delete process.env.AI_GATEWAY_API_KEY;

      const missing = await testConnection(makeRequest(), {
        db, fetchFn: async () => assert.fail('Missing Gateway credentials must prevent an upstream request'),
      });
      assert.equal(missing.status, 503);
      assert.equal((await missing.json()).code, 'AI_NOT_CONFIGURED');

      process.env.AI_GATEWAY_API_KEY = 'vck_gateway_fixture';
      const response = await testConnection(makeRequest(), { db, fetchFn: async (url, options) => {
        assert.equal(String(url), 'https://ai-gateway.vercel.sh/v1/chat/completions');
        assert.equal(new Headers(options.headers).get('authorization'), 'Bearer vck_gateway_fixture');
        assert.equal(JSON.parse(options.body).model, 'google/gemini-2.5-flash');
        return Response.json({ choices: [{ message: { content: 'OK' } }] });
      } });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).message, 'Vercel AI Gateway chat verified for google/gemini-2.5-flash');
    } finally {
      process.env = env;
    }
  });

  await t.test('POST /api/extension/ai/test-connection rejects image generation models with HTTP 422', async (testCase) => {
    testCase.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
    const mockFetch = async () => {
      return new Response(JSON.stringify({ data: [{ id: 'recraft/recraft-v4.1-flash-v2:free' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const req = new Request('http://localhost/api/extension/ai/test-connection', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${USER_1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'test-key',
        modelId: 'recraft/recraft-v4.1-flash-v2:free',
      }),
    });

    const res = await testConnection(req, { db, fetchFn: mockFetch });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /image generation model/i);
  });

  await t.test("PUT with mode: 'portal_byok' and no apiKey for USER_2 (no stored secret) returns 400", async () => {
    const req = new Request('http://localhost/api/extension/ai/settings', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${USER_2}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'portal_byok',
        provider: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId: 'deepseek/deepseek-chat',
      }),
    });

    const res = await putSettings(req, { db });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /API key is required/i);

    const configRow = await db.query(
      `SELECT * FROM public.user_ai_provider_configs WHERE user_id = $1`,
      [USER_2]
    );
    assert.equal(configRow.rows.length, 0, 'Keyless portal_byok config must not be saved');
  });

  await t.test("PUT with mode: 'portal_byok' and apiKey: null or '' for USER_1 returns 400 and preserves existing secret", async () => {
    const beforeSecret = await db.query(
      `SELECT * FROM private.user_ai_provider_secrets WHERE user_id = $1`,
      [USER_1]
    );
    assert.equal(beforeSecret.rows.length, 1);

    for (const emptyApiKey of [null, '', '   ']) {
      const req = new Request('http://localhost/api/extension/ai/settings', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${USER_1}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mode: 'portal_byok',
          configVersion: 3,
          apiKey: emptyApiKey,
        }),
      });

      const res = await putSettings(req, { db });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.match(body.error, /API key is required/i);

      const afterSecret = await db.query(
        `SELECT * FROM private.user_ai_provider_secrets WHERE user_id = $1`,
        [USER_1]
      );
      assert.equal(afterSecret.rows.length, 1, 'Existing secret must not be deleted');
      assert.equal(
        afterSecret.rows[0].encrypted_api_key,
        beforeSecret.rows[0].encrypted_api_key,
        'Existing secret cipher must be preserved'
      );

      const decrypted = decryptSecret(
        {
          encrypted: afterSecret.rows[0].encrypted_api_key,
          iv: afterSecret.rows[0].iv,
          authTag: afterSecret.rows[0].auth_tag,
        },
        USER_1,
        afterSecret.rows[0].key_origin
      );
      assert.equal(decrypted, 'sk-or-v1-abcdef0123456789102');
    }
  });
});
