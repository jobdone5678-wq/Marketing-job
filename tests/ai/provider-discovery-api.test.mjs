import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

import {
  discoverProviderModels,
  filterModelEntries,
  getCatalogMetadata,
  mergeDiscoveredModels,
  mergeModelAccessibility,
  mergeModelLists,
} from '../../src/lib/ai/providers/discovery.ts';
import {
  OPENROUTER_OAUTH_COOKIE,
  OPENROUTER_ORIGIN,
  OpenRouterOAuthError,
  buildOAuthCookieHeader,
  buildOpenRouterAuthorizeUrl,
  createOAuthStateCookie,
  exchangeOpenRouterCode,
  generatePkce,
  readCookieValue,
  readOAuthStateCookie,
  sanitizeReturnTo,
} from '../../src/lib/ai/providers/oauth.ts';
import {
  decryptProviderCredentialSecret,
  getModelAccessMap,
  getProviderSettings,
  listProviderCredentials,
  recordModelAccess,
  saveProviderCredential,
} from '../../src/lib/ai/providers/store.ts';
import { GET as listProvidersRoute } from '../../src/app/api/ai/providers/route.ts';
import { GET as listProviderModelsRoute } from '../../src/app/api/ai/providers/[id]/models/route.ts';
import { POST as refreshProviderModelsRoute } from '../../src/app/api/ai/providers/[id]/refresh/route.ts';
import { DELETE as deleteCredentialRoute } from '../../src/app/api/ai/credentials/[id]/route.ts';
import { GET as startOpenRouterOAuthRoute } from '../../src/app/api/ai/oauth/openrouter/start/route.ts';
import { GET as openRouterOAuthCallbackRoute } from '../../src/app/api/ai/oauth/openrouter/callback/route.ts';

const ENCRYPTION_KEY_HEX = crypto.randomBytes(32).toString('hex');
process.env.AI_PROVIDER_ENCRYPTION_KEY = ENCRYPTION_KEY_HEX;

const USER_A = '11111111-1111-4000-8000-111111111111';
const USER_B = '22222222-2222-4000-8000-222222222222';
const PUBLIC_DNS = async () => [{ address: '8.8.8.8', family: 4 }];

const MIGRATION_PATH = new URL(
  '../../supabase/migrations/20261222090000_ai_provider_registry.sql',
  import.meta.url,
);
const migrationSql = readFileSync(MIGRATION_PATH, 'utf8');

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

function modelEntry(overrides = {}) {
  return {
    providerId: 'test-provider',
    modelId: 'model-default',
    name: 'Model Default',
    free: false,
    freeEligible: false,
    catalogAvailable: false,
    toolCall: false,
    reasoning: false,
    attachment: false,
    vision: false,
    structuredOutput: false,
    contextLimit: null,
    outputLimit: null,
    inputModalities: [],
    cost: { input: null, output: null, cacheRead: null, cacheWrite: null },
    source: 'discovered',
    ...overrides,
  };
}

async function createRegistryDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    CREATE OR REPLACE FUNCTION public.handle_updated_at()
    RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = timezone('utc'::text, now());
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await db.exec(migrationSql);
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)`, [
    USER_A,
    'a@example.com',
    USER_B,
    'b@example.com',
  ]);
  return db;
}

test('discovery: OpenAI-compatible models parsing, auth headers, and catalog flag merge', async () => {
  const secret = 'sk-test-discovery-secret';
  let capturedUrl = '';
  let capturedInit = null;
  const fetchFn = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return Response.json({
      object: 'list',
      data: [
        { id: 'gpt-4.1-mini' },
        { id: 'openai-discovered-x', name: 'OpenAI Discovered X' },
      ],
    });
  };

  const result = await discoverProviderModels({
    providerId: 'openai',
    credential: { authType: 'api_key', apiKey: secret },
    fetchFn,
    dnsLookup: PUBLIC_DNS,
  });

  assert.equal(result.ok, true);
  assert.equal(capturedUrl, 'https://api.openai.com/v1/models');
  assert.equal(capturedInit.method, 'GET');
  const headers = new Headers(capturedInit.headers);
  assert.equal(headers.get('authorization'), `Bearer ${secret}`);
  assert.equal(headers.get('accept'), 'application/json');
  assert.equal(JSON.stringify(result).includes(secret), false);

  const catalogModel = result.models.find((m) => m.modelId === 'gpt-4.1-mini');
  assert.ok(catalogModel, 'catalog model should be present');
  assert.equal(catalogModel.source, 'discovered');
  assert.equal(catalogModel.catalogAvailable, true);
  assert.notEqual(catalogModel.cost.input, null);
  assert.equal(catalogModel.toolCall, true);

  const discoveredOnly = result.models.find((m) => m.modelId === 'openai-discovered-x');
  assert.ok(discoveredOnly);
  assert.equal(discoveredOnly.name, 'OpenAI Discovered X');
  assert.equal(discoveredOnly.source, 'discovered');
  assert.equal(discoveredOnly.catalogAvailable, false);
  assert.equal(discoveredOnly.cost.input, null);
  assert.equal(discoveredOnly.cost.output, null);
  assert.equal(discoveredOnly.free, false);
});

test('discovery: OpenRouter pricing free detection and unknown costs', async () => {
  let capturedUrl = '';
  const fetchFn = async (url) => {
    capturedUrl = String(url);
    return Response.json({
      data: [
        {
          id: 'test-free-openrouter-model',
          name: 'Free Test Model',
          pricing: { prompt: '0', completion: '0' },
        },
        {
          id: 'test-paid-openrouter-model',
          name: 'Paid Test Model',
          pricing: { prompt: '0.000001', completion: '0.000002' },
        },
        {
          id: 'test-unknown-price-model',
          name: 'Unknown Price Model',
        },
      ],
    });
  };

  const result = await discoverProviderModels({
    providerId: 'openrouter',
    credential: { authType: 'api_key', apiKey: 'sk-or-test' },
    fetchFn,
    dnsLookup: PUBLIC_DNS,
  });

  assert.equal(result.ok, true);
  assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/models');

  const free = result.models.find((m) => m.modelId === 'test-free-openrouter-model');
  assert.ok(free);
  assert.equal(free.free, true);
  assert.equal(free.freeEligible, true);
  assert.equal(free.cost.input, 0);
  assert.equal(free.cost.output, 0);

  const paid = result.models.find((m) => m.modelId === 'test-paid-openrouter-model');
  assert.ok(paid);
  assert.equal(paid.free, false);
  assert.equal(paid.freeEligible, false);
  assert.equal(paid.cost.input, 0.000001);
  assert.equal(paid.cost.output, 0.000002);

  const unknown = result.models.find((m) => m.modelId === 'test-unknown-price-model');
  assert.ok(unknown);
  assert.equal(unknown.cost.input, null);
  assert.equal(unknown.cost.output, null);
  assert.equal(unknown.cost.cacheRead, null);
  assert.equal(unknown.cost.cacheWrite, null);
});

test('discovery: Ollama /api/tags parsing and local endpoint allowlist refusal', async () => {
  const restoreEnv = saveEnv(['AI_ALLOW_LOCAL_ENDPOINTS']);
  try {
    delete process.env.AI_ALLOW_LOCAL_ENDPOINTS;
    let blockedCalls = 0;
    const blocked = await discoverProviderModels({
      providerId: 'ollama',
      fetchFn: async () => {
        blockedCalls += 1;
        return Response.json({ models: [] });
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, 'LOCAL_ENDPOINTS_DISABLED');
    assert.equal(blocked.error.blocked, true);
    assert.equal(blockedCalls, 0);

    process.env.AI_ALLOW_LOCAL_ENDPOINTS = '1';
    let ollamaUrl = '';
    const ollama = await discoverProviderModels({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      fetchFn: async (url) => {
        ollamaUrl = String(url);
        return Response.json({
          models: [{ name: 'llama3:latest' }, { name: 'qwen2.5vl:7b' }],
        });
      },
    });
    assert.equal(ollama.ok, true);
    assert.equal(ollamaUrl, 'http://localhost:11434/api/tags');
    assert.deepEqual(
      ollama.models.map((m) => m.modelId),
      ['llama3:latest', 'qwen2.5vl:7b'],
    );
    assert.equal(ollama.models[0].source, 'discovered');
    assert.equal(ollama.models[0].free, true);

    let lmStudioUrl = '';
    const lmStudio = await discoverProviderModels({
      providerId: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      fetchFn: async (url) => {
        lmStudioUrl = String(url);
        return Response.json({ data: [{ id: 'local/lm-model' }] });
      },
    });
    assert.equal(lmStudio.ok, true);
    assert.equal(lmStudioUrl, 'http://127.0.0.1:1234/v1/models');
    assert.equal(lmStudio.models[0].modelId, 'local/lm-model');

    let badPortCalls = 0;
    const badPort = await discoverProviderModels({
      providerId: 'lmstudio',
      baseUrl: 'http://127.0.0.1:8080/v1',
      fetchFn: async () => {
        badPortCalls += 1;
        return Response.json({ data: [] });
      },
    });
    assert.equal(badPort.ok, false);
    assert.equal(badPort.error.code, 'LOCAL_ENDPOINT_NOT_ALLOWED');
    assert.equal(badPort.error.blocked, true);
    assert.equal(badPortCalls, 0);

    const nonLoopback = await discoverProviderModels({
      providerId: 'ollama',
      baseUrl: 'http://192.168.1.5:11434/v1',
      fetchFn: async () => Response.json({ models: [] }),
    });
    assert.equal(nonLoopback.ok, false);
    assert.equal(nonLoopback.error.code, 'LOCAL_ENDPOINT_NOT_ALLOWED');
  } finally {
    restoreEnv();
  }
});

test('models: filtering, catalog merge, and accessibility mapping', () => {
  const alpha = modelEntry({
    modelId: 'alpha-vision',
    name: 'Alpha Vision',
    vision: true,
    toolCall: true,
    cost: { input: 0.1, output: 0.2, cacheRead: null, cacheWrite: null },
  });
  const beta = modelEntry({
    modelId: 'beta-free',
    name: 'Beta Free',
    free: true,
    freeEligible: true,
    cost: { input: 0, output: 0, cacheRead: null, cacheWrite: null },
  });
  const gamma = modelEntry({
    modelId: 'gamma-reasoner',
    name: 'Gamma Reasoner',
    reasoning: true,
  });

  const models = mergeModelLists([alpha, beta], [gamma]);
  assert.equal(filterModelEntries(models, { q: 'ALPHA' }).length, 1);
  assert.equal(filterModelEntries(models, { q: 'vision' }).length, 1);
  assert.equal(filterModelEntries(models, { free: '1' }).length, 1);
  assert.equal(filterModelEntries(models, { free: '1' })[0].modelId, 'beta-free');
  assert.equal(filterModelEntries(models, { capability: 'vision' }).length, 1);
  assert.equal(filterModelEntries(models, { capability: 'tools' })[0].modelId, 'alpha-vision');
  assert.equal(filterModelEntries(models, { capability: 'reasoning' })[0].modelId, 'gamma-reasoner');

  const updatedAlpha = { ...alpha, name: 'Alpha Vision Updated' };
  const deduped = mergeModelLists([alpha, beta], [updatedAlpha]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped.find((m) => m.modelId === 'alpha-vision').name, 'Alpha Vision Updated');

  const accessMap = new Map([
    [
      'alpha-vision',
      {
        accessibility: 'verified',
        accessibility_source: 'model_discovery',
        verified_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    [
      'gamma-reasoner',
      {
        accessibility: 'verified_denied',
        accessibility_source: 'model_discovery',
        verified_at: '2026-01-02T00:00:00.000Z',
      },
    ],
  ]);
  const withAccess = mergeModelAccessibility(models, accessMap);
  assert.equal(withAccess.find((m) => m.modelId === 'alpha-vision').accessibility, 'verified');
  assert.equal(
    withAccess.find((m) => m.modelId === 'alpha-vision').accessibilitySource,
    'model_discovery',
  );
  assert.equal(
    withAccess.find((m) => m.modelId === 'alpha-vision').verifiedAt,
    '2026-01-01T00:00:00.000Z',
  );
  assert.equal(withAccess.find((m) => m.modelId === 'beta-free').accessibility, 'unknown');
  assert.equal(withAccess.find((m) => m.modelId === 'beta-free').accessibilitySource, null);
  assert.equal(
    withAccess.find((m) => m.modelId === 'gamma-reasoner').accessibility,
    'verified_denied',
  );

  const mergedCatalog = mergeDiscoveredModels('openai', [
    { modelId: 'gpt-4.1-mini', name: 'gpt-4.1-mini', source: 'discovered' },
  ]);
  assert.equal(mergedCatalog.length, 1);
  assert.equal(mergedCatalog[0].catalogAvailable, true);
  assert.equal(mergedCatalog[0].source, 'discovered');
  assert.notEqual(mergedCatalog[0].cost.input, null);

  const catalogMeta = getCatalogMetadata();
  assert.equal(catalogMeta.source, 'models.dev');
  assert.equal(typeof catalogMeta.fetchedAt, 'string');
});

test('OAuth: PKCE generation, authorize URL, and returnTo sanitization', () => {
  const pkce = generatePkce();
  assert.match(pkce.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(pkce.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    pkce.challenge,
    crypto.createHash('sha256').update(pkce.verifier).digest('base64url'),
  );

  const authorize = buildOpenRouterAuthorizeUrl({
    callbackUrl: 'https://app.example.com/api/ai/oauth/openrouter/callback',
    challenge: pkce.challenge,
    state: pkce.state,
  });
  const parsed = new URL(authorize);
  assert.equal(parsed.origin, 'https://openrouter.ai');
  assert.equal(parsed.pathname, '/auth');
  assert.equal(
    parsed.searchParams.get('callback_url'),
    'https://app.example.com/api/ai/oauth/openrouter/callback',
  );
  assert.equal(parsed.searchParams.get('code_challenge'), pkce.challenge);
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('state'), pkce.state);

  const withoutState = new URL(
    buildOpenRouterAuthorizeUrl({
      callbackUrl: 'http://localhost:3000/callback',
      challenge: pkce.challenge,
    }),
  );
  assert.equal(withoutState.searchParams.has('state'), false);

  assert.equal(sanitizeReturnTo('/dashboard/candidates'), '/dashboard/candidates');
  assert.equal(sanitizeReturnTo('/'), '/');
  assert.equal(sanitizeReturnTo('/dashboard/submissions?x=1'), '/');
  assert.equal(sanitizeReturnTo('https://evil.example/dashboard/x'), '/');
  assert.equal(sanitizeReturnTo('//evil.example/dashboard'), '/');
  assert.equal(sanitizeReturnTo('/dashboard/../admin'), '/');
  assert.equal(sanitizeReturnTo('javascript:alert(1)'), '/');
  assert.equal(sanitizeReturnTo(undefined), '/');
});

test('OAuth: encrypted cookie roundtrip, tamper detection, expiry, and cookie header', () => {
  const restoreEnv = saveEnv(['AI_PROVIDER_ENCRYPTION_KEY']);
  try {
    process.env.AI_PROVIDER_ENCRYPTION_KEY = ENCRYPTION_KEY_HEX;
    const expires = Date.now() + 60_000;
    const token = createOAuthStateCookie({
      state: 'state-1',
      verifier: 'verifier-1',
      userId: USER_A,
      returnTo: '/dashboard/candidates',
      expires,
    });
    assert.equal(typeof token, 'string');
    assert.equal(token.includes('state-1'), false);

    const session = readOAuthStateCookie(token);
    assert.ok(session);
    assert.equal(session.state, 'state-1');
    assert.equal(session.verifier, 'verifier-1');
    assert.equal(session.userId, USER_A);
    assert.equal(session.returnTo, '/dashboard/candidates');
    assert.equal(session.expires, expires);

    const tampered = token.slice(0, 8) + (token[8] === 'A' ? 'B' : 'A') + token.slice(9);
    assert.equal(readOAuthStateCookie(tampered), null);

    assert.equal(readOAuthStateCookie(token, { now: expires + 1 }), null);

    const wrongKey = crypto.randomBytes(32);
    assert.equal(readOAuthStateCookie(token, { key: wrongKey }), null);

    const header = buildOAuthCookieHeader(token, { secure: true, maxAge: 600 });
    assert.match(header, new RegExp(`^${OPENROUTER_OAUTH_COOKIE}=`));
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Path=\/api\/ai\/oauth\/openrouter/);
    assert.match(header, /Max-Age=600/);
    assert.match(header, /Secure/);

    assert.equal(
      readCookieValue(`foo=1; ${OPENROUTER_OAUTH_COOKIE}=${token}; bar=2`, OPENROUTER_OAUTH_COOKIE),
      token,
    );
    assert.equal(readCookieValue('foo=1', OPENROUTER_OAUTH_COOKIE), null);
  } finally {
    restoreEnv();
  }
});

test('OAuth: code exchange helper uses injectable fetch and fixed trusted endpoint', async () => {
  let capturedUrl = '';
  let capturedInit = null;
  const result = await exchangeOpenRouterCode({
    code: 'auth-code-123',
    verifier: 'pkce-verifier-123',
    fetchFn: async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return Response.json({ key: 'sk-or-v1-exchanged-key', user_id: 'or-user-9' });
    },
  });

  assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/auth/keys');
  assert.equal(capturedInit.method, 'POST');
  assert.equal(new Headers(capturedInit.headers).get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(capturedInit.body), {
    code: 'auth-code-123',
    code_verifier: 'pkce-verifier-123',
    code_challenge_method: 'S256',
  });
  assert.equal(result.key, 'sk-or-v1-exchanged-key');
  assert.equal(result.userId, 'or-user-9');

  await assert.rejects(
    () =>
      exchangeOpenRouterCode({
        code: 'bad-code',
        verifier: 'v',
        fetchFn: async () => Response.json({ error: 'invalid' }, { status: 400 }),
      }),
    (error) => {
      assert.ok(error instanceof OpenRouterOAuthError);
      assert.equal(error.code, 'TOKEN_EXCHANGE_FAILED');
      assert.equal(error.message.includes('sk-or'), false);
      return true;
    },
  );

  await assert.rejects(
    () =>
      exchangeOpenRouterCode({
        code: 'code',
        verifier: 'v',
        fetchFn: async () => Response.json({ user_id: 'missing-key' }),
      }),
    (error) => {
      assert.ok(error instanceof OpenRouterOAuthError);
      assert.equal(error.code, 'MISSING_EXCHANGE_KEY');
      return true;
    },
  );
});

test('API routes: provider catalog, models/refresh accessibility, credentials delete, and OAuth flow', async (t) => {
  const db = await createRegistryDb();
  t.after(async () => {
    await db.close();
  });
  process.env.AI_PROVIDER_ENCRYPTION_KEY = ENCRYPTION_KEY_HEX;

  await t.test('unauthenticated routes return 401 and callbacks reject missing cookies', async () => {
    const providers = await listProvidersRoute(
      new Request('http://localhost/api/ai/providers'),
    );
    assert.equal(providers.status, 401);

    const models = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/openai/models'),
      { params: Promise.resolve({ id: 'openai' }) },
    );
    assert.equal(models.status, 401);

    const refresh = await refreshProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/openai/refresh', { method: 'POST' }),
      { params: Promise.resolve({ id: 'openai' }) },
    );
    assert.equal(refresh.status, 401);

    const del = await deleteCredentialRoute(
      new Request(
        'http://localhost/api/ai/credentials/11111111-1111-4111-8111-111111111111',
        { method: 'DELETE' },
      ),
      { params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }) },
    );
    assert.equal(del.status, 401);

    const start = await startOpenRouterOAuthRoute(
      new Request('http://localhost/api/ai/oauth/openrouter/start'),
    );
    assert.equal(start.status, 401);
    const startBody = await start.json();
    assert.equal(startBody.ok, false);

    const callback = await openRouterOAuthCallbackRoute(
      new Request('http://localhost/api/ai/oauth/openrouter/callback?code=x'),
    );
    assert.equal(callback.status, 302);
    assert.match(callback.headers.get('location'), /ai_oauth=error/);
    assert.match(callback.headers.get('set-cookie'), /Max-Age=0/);
  });

  await t.test('GET /api/ai/providers reports configured state without exposing secrets', async () => {
    const restoreEnv = saveEnv([
      'OPENAI_API_KEY',
      'GROQ_API_KEY',
      'AI_PROVIDER',
      'AI_PROVIDER_DEFAULT_API_KEY',
      'AI_GATEWAY_API_KEY',
      'OPENROUTER_API_KEY',
    ]);
    try {
      delete process.env.OPENAI_API_KEY;
      delete process.env.AI_PROVIDER;
      delete process.env.AI_PROVIDER_DEFAULT_API_KEY;
      delete process.env.AI_GATEWAY_API_KEY;
      delete process.env.OPENROUTER_API_KEY;
      process.env.GROQ_API_KEY = 'groq-env-secret-value-never-leak';

      const openaiCredential = await saveProviderCredential(
        USER_A,
        {
          providerId: 'openai',
          authType: 'api_key',
          secret: 'sk-openai-secret-value-never-leak',
          keyOrigin: 'https://api.openai.com/v1',
        },
        {
          providerId: 'openai',
          authType: 'api_key',
          origin: 'https://api.openai.com/v1',
        },
        db,
      );
      assert.ok(openaiCredential?.id);

      await saveProviderCredential(
        USER_A,
        {
          providerId: 'anthropic',
          authType: 'api_key',
          secret: 'sk-ant-revoked-secret',
          keyOrigin: 'https://api.anthropic.com/v1',
          status: 'revoked',
        },
        {
          providerId: 'anthropic',
          authType: 'api_key',
          origin: 'https://api.anthropic.com/v1',
        },
        db,
      );

      const response = await listProvidersRoute(
        new Request('http://localhost/api/ai/providers', {
          headers: { Authorization: `Bearer ${USER_A}` },
        }),
        { db },
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.ok, true);
      assert.equal(body.catalog.source, 'models.dev');
      assert.equal(typeof body.catalog.fetchedAt, 'string');
      assert.equal(body.providers.length, 16);

      const openai = body.providers.find((p) => p.id === 'openai');
      assert.ok(openai);
      assert.equal(openai.configured, true);
      assert.equal(openai.configuredVia, 'credential');
      assert.equal(openai.credentialCount, 1);
      assert.equal(Array.isArray(openai.envVars), true);
      assert.equal(openai.supportsModelDiscovery, true);

      const groq = body.providers.find((p) => p.id === 'groq');
      assert.ok(groq);
      assert.equal(groq.configured, true);
      assert.equal(groq.configuredVia, 'server_env');
      assert.equal(groq.credentialCount, 0);

      const anthropic = body.providers.find((p) => p.id === 'anthropic');
      assert.ok(anthropic);
      assert.equal(anthropic.configured, false);
      assert.equal(anthropic.configuredVia, null);
      assert.equal(anthropic.credentialCount, 0);

      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes('sk-openai-secret-value-never-leak'), false);
      assert.equal(serialized.includes('groq-env-secret-value-never-leak'), false);
      assert.equal(serialized.includes('sk-ant-revoked-secret'), false);
    } finally {
      restoreEnv();
    }
  });

  await t.test('GET /api/ai/providers/[id]/models filters catalog and merges accessibility', async () => {
    const verifiedAt = new Date().toISOString();
    await recordModelAccess(
      USER_A,
      {
        providerId: 'openai',
        modelId: 'gpt-4.1-mini',
        accessibility: 'verified',
        accessibilitySource: 'model_discovery',
        verifiedAt,
      },
      db,
    );

    const response = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/openai/models?q=gpt-4.1-mini', {
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'openai' }), db },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.providerId, 'openai');
    assert.equal(body.discovered, false);
    assert.equal(body.lastDiscoveredAt, null);
    assert.equal(body.lastDiscoveryError, null);
    assert.equal(body.models.length, 1);
    assert.equal(body.models[0].modelId, 'gpt-4.1-mini');
    assert.equal(body.models[0].accessibility, 'verified');
    assert.equal(body.models[0].accessibilitySource, 'model_discovery');
    assert.equal(body.models[0].verifiedAt, verifiedAt);

    const freeResponse = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/lmstudio/models?free=1', {
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'lmstudio' }), db },
    );
    assert.equal(freeResponse.status, 200);
    const freeBody = await freeResponse.json();
    assert.ok(freeBody.models.length > 0);
    for (const model of freeBody.models) {
      assert.equal(
        model.freeEligible || model.free || (model.cost.input === 0 && model.cost.output === 0),
        true,
      );
    }

    const visionResponse = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/openai/models?capability=vision', {
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'openai' }), db },
    );
    assert.equal(visionResponse.status, 200);
    const visionBody = await visionResponse.json();
    assert.ok(visionBody.models.length > 0);
    assert.equal(visionBody.models.every((model) => model.vision === true), true);

    const unknown = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/unknown-provider/models', {
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'unknown-provider' }), db },
    );
    assert.equal(unknown.status, 404);
  });

  await t.test('POST /api/ai/providers/[id]/refresh discovers models and records accessibility', async () => {
    let capturedUrl = '';
    const fetchFn = async (url, init) => {
      capturedUrl = String(url);
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer sk-openai-secret-value-never-leak');
      return Response.json({
        data: [
          { id: 'gpt-4.1-mini' },
          { id: 'openai-discovered-model', name: 'OpenAI Discovered Model' },
        ],
      });
    };

    const response = await refreshProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/openai/refresh', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${USER_A}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ modelId: 'missing-openai-model' }),
      }),
      {
        params: Promise.resolve({ id: 'openai' }),
        db,
        fetchFn,
        dnsLookup: PUBLIC_DNS,
      },
    );
    assert.equal(response.status, 200);
    assert.equal(capturedUrl, 'https://api.openai.com/v1/models');
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.providerId, 'openai');
    assert.equal(body.discovered, true);
    assert.equal(typeof body.lastDiscoveredAt, 'string');
    assert.equal(body.lastDiscoveryError, null);

    const discovered = body.models.find((m) => m.modelId === 'openai-discovered-model');
    assert.ok(discovered);
    assert.equal(discovered.source, 'discovered');
    assert.equal(discovered.accessibility, 'verified');
    assert.equal(discovered.accessibilitySource, 'model_discovery');

    const catalogModel = body.models.find((m) => m.modelId === 'gpt-4.1-mini');
    assert.ok(catalogModel);
    assert.equal(catalogModel.catalogAvailable, true);
    assert.equal(catalogModel.accessibility, 'verified');

    const accessMap = await getModelAccessMap(USER_A, 'openai', db);
    assert.equal(accessMap.get('openai-discovered-model')?.accessibility, 'verified');
    assert.equal(accessMap.get('gpt-4.1-mini')?.accessibility, 'verified');
    assert.equal(accessMap.get('missing-openai-model')?.accessibility, 'verified_denied');
    assert.equal(accessMap.get('missing-openai-model')?.last_error_code, 'MODEL_NOT_LISTED');
  });

  await t.test('custom provider refresh persists discovered_models and models route reads them', async () => {
    const baseUrl = 'https://compat.example.test/v1';
    await db.query(
      `INSERT INTO public.ai_custom_providers (user_id, label, provider_id, api_style, base_url)
       VALUES ($1, 'Compat', 'custom', 'openai-compatible', $2)`,
      [USER_A, baseUrl],
    );
    await saveProviderCredential(
      USER_A,
      {
        providerId: 'custom',
        authType: 'api_key',
        secret: 'custom-provider-secret',
        keyOrigin: 'https://compat.example.test',
      },
      {
        providerId: 'custom',
        authType: 'api_key',
        origin: 'https://compat.example.test',
      },
      db,
    );

    let capturedUrl = '';
    const refreshResponse = await refreshProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/custom/refresh', {
        method: 'POST',
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      {
        params: Promise.resolve({ id: 'custom' }),
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async (url) => {
          capturedUrl = String(url);
          return Response.json({ data: [{ id: 'custom-discovered-model', name: 'Custom Model' }] });
        },
      },
    );
    assert.equal(refreshResponse.status, 200);
    assert.equal(capturedUrl, `${baseUrl}/models`);
    const refreshBody = await refreshResponse.json();
    assert.equal(refreshBody.ok, true);
    assert.equal(refreshBody.discovered, true);
    assert.ok(refreshBody.models.some((m) => m.modelId === 'custom-discovered-model'));

    const row = await db.query(
      `SELECT discovered_models, last_discovered_at, last_discovery_error
       FROM public.ai_custom_providers WHERE user_id = $1 AND provider_id = 'custom'`,
      [USER_A],
    );
    assert.equal(row.rows.length, 1);
    const storedModels = Array.isArray(row.rows[0].discovered_models)
      ? row.rows[0].discovered_models
      : JSON.parse(row.rows[0].discovered_models || '[]');
    assert.equal(storedModels.some((m) => m.modelId === 'custom-discovered-model'), true);
    assert.equal(row.rows[0].last_discovery_error, null);
    assert.ok(row.rows[0].last_discovered_at);

    const modelsResponse = await listProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/custom/models', {
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'custom' }), db },
    );
    assert.equal(modelsResponse.status, 200);
    const modelsBody = await modelsResponse.json();
    assert.equal(modelsBody.ok, true);
    assert.equal(modelsBody.discovered, true);
    assert.equal(typeof modelsBody.lastDiscoveredAt, 'string');
    assert.equal(modelsBody.lastDiscoveryError, null);
    const customModel = modelsBody.models.find((m) => m.modelId === 'custom-discovered-model');
    assert.ok(customModel);
    assert.equal(customModel.source, 'discovered');
    assert.equal(customModel.accessibility, 'verified');
  });

  await t.test('DELETE /api/ai/credentials/[id] deletes owned credentials with 400/404 handling', async () => {
    const credentials = await listProviderCredentials(USER_A, db);
    const openaiCredential = credentials.find(
      (cred) => cred.provider_id === 'openai' && cred.status === 'active',
    );
    assert.ok(openaiCredential);

    const invalid = await deleteCredentialRoute(
      new Request('http://localhost/api/ai/credentials/not-a-uuid', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: 'not-a-uuid' }), db },
    );
    assert.equal(invalid.status, 400);

    const deleted = await deleteCredentialRoute(
      new Request(`http://localhost/api/ai/credentials/${openaiCredential.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: openaiCredential.id }), db },
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { ok: true });

    const missing = await deleteCredentialRoute(
      new Request(`http://localhost/api/ai/credentials/${openaiCredential.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${USER_A}` },
      }),
      { params: Promise.resolve({ id: openaiCredential.id }), db },
    );
    assert.equal(missing.status, 404);

    const after = await listProviderCredentials(USER_A, db);
    assert.equal(after.some((cred) => cred.id === openaiCredential.id), false);
  });

  await t.test('OpenRouter OAuth start/callback saves credential and updates settings', async () => {
    const restoreEnv = saveEnv(['AI_PROVIDER_ENCRYPTION_KEY']);
    try {
      process.env.AI_PROVIDER_ENCRYPTION_KEY = ENCRYPTION_KEY_HEX;
      const startResponse = await startOpenRouterOAuthRoute(
        new Request(
          'http://localhost/api/ai/oauth/openrouter/start?returnTo=/dashboard/candidates',
          { headers: { Authorization: `Bearer ${USER_B}` } },
        ),
        { db },
      );
      assert.equal(startResponse.status, 302);
      const location = startResponse.headers.get('location');
      assert.ok(location);
      const authorizeUrl = new URL(location);
      assert.equal(authorizeUrl.origin, 'https://openrouter.ai');
      assert.equal(authorizeUrl.pathname, '/auth');
      assert.equal(
        authorizeUrl.searchParams.get('callback_url'),
        'http://localhost/api/ai/oauth/openrouter/callback',
      );
      assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(authorizeUrl.searchParams.get('code_challenge'));
      const state = authorizeUrl.searchParams.get('state');
      assert.ok(state);

      const setCookie = startResponse.headers.get('set-cookie');
      assert.ok(setCookie);
      assert.match(setCookie, /ai_oauth_openrouter=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Path=\/api\/ai\/oauth\/openrouter/);
      assert.match(setCookie, /Max-Age=600/);
      assert.equal(setCookie.includes('Secure'), false);
      const cookieToken = /ai_oauth_openrouter=([^;]+)/.exec(setCookie)?.[1];
      assert.ok(cookieToken);
      const savedSession = readOAuthStateCookie(cookieToken);
      assert.ok(savedSession);
      assert.equal(savedSession.state, state);
      assert.equal(savedSession.returnTo, '/dashboard/candidates');

      const secureStart = await startOpenRouterOAuthRoute(
        new Request('https://app.example.com/api/ai/oauth/openrouter/start', {
          headers: { Authorization: `Bearer ${USER_B}` },
        }),
        { db },
      );
      assert.equal(secureStart.status, 302);
      assert.match(secureStart.headers.get('set-cookie'), /; Secure/);

      let exchangeCalls = 0;
      const fetchFn = async (url, init) => {
        exchangeCalls += 1;
        assert.equal(String(url), 'https://openrouter.ai/api/v1/auth/keys');
        assert.equal(init.method, 'POST');
        assert.equal(new Headers(init.headers).get('content-type'), 'application/json');
        const payload = JSON.parse(init.body);
        assert.equal(payload.code, 'openrouter-auth-code');
        assert.equal(payload.code_verifier, savedSession.verifier);
        assert.equal(payload.code_challenge_method, 'S256');
        return Response.json({ key: 'sk-or-v1-route-oauth-key', user_id: 'or-user-42' });
      };

      const callbackResponse = await openRouterOAuthCallbackRoute(
        new Request(
          `http://localhost/api/ai/oauth/openrouter/callback?code=openrouter-auth-code&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: `ai_oauth_openrouter=${cookieToken}` } },
        ),
        { db, fetchFn },
      );
      assert.equal(callbackResponse.status, 302);
      const callbackLocation = new URL(callbackResponse.headers.get('location'));
      assert.equal(callbackLocation.pathname, '/dashboard/candidates');
      assert.equal(callbackLocation.searchParams.get('ai_oauth'), 'connected');
      assert.equal(callbackResponse.headers.get('location').includes('sk-or-v1'), false);
      assert.match(callbackResponse.headers.get('set-cookie'), /Max-Age=0/);
      assert.equal(exchangeCalls, 1);

      const credentials = await listProviderCredentials(USER_B, db);
      const openrouterCredential = credentials.find(
        (cred) => cred.provider_id === 'openrouter' && cred.auth_type === 'oauth_pkce',
      );
      assert.ok(openrouterCredential);
      assert.equal(openrouterCredential.status, 'active');
      assert.equal(openrouterCredential.key_origin, OPENROUTER_ORIGIN);
      assert.equal(
        decryptProviderCredentialSecret(openrouterCredential, USER_B),
        'sk-or-v1-route-oauth-key',
      );

      const settings = await getProviderSettings(USER_B, db);
      assert.ok(settings);
      assert.equal(settings.mode, 'portal_byok');
      assert.equal(settings.default_language_provider_id, 'openrouter');
      assert.equal(settings.default_language_model_id, null);

      const mismatchResponse = await openRouterOAuthCallbackRoute(
        new Request(
          'http://localhost/api/ai/oauth/openrouter/callback?code=openrouter-auth-code&state=wrong-state',
          { headers: { Cookie: `ai_oauth_openrouter=${cookieToken}` } },
        ),
        {
          db,
          fetchFn: async () => {
            exchangeCalls += 1;
            return Response.json({ key: 'should-not-be-called' });
          },
        },
      );
      assert.equal(mismatchResponse.status, 302);
      const mismatchLocation = new URL(mismatchResponse.headers.get('location'));
      assert.equal(mismatchLocation.pathname, '/dashboard/candidates');
      assert.equal(mismatchLocation.searchParams.get('ai_oauth'), 'error');
      assert.equal(mismatchLocation.searchParams.get('message'), 'state_mismatch');
      assert.equal(exchangeCalls, 1);

      const invalidCookieResponse = await openRouterOAuthCallbackRoute(
        new Request(
          'http://localhost/api/ai/oauth/openrouter/callback?code=x',
          { headers: { Cookie: 'ai_oauth_openrouter=tampered-cookie-value' } },
        ),
        { db },
      );
      assert.equal(invalidCookieResponse.status, 302);
      const invalidLocation = new URL(invalidCookieResponse.headers.get('location'));
      assert.equal(invalidLocation.pathname, '/');
      assert.equal(invalidLocation.searchParams.get('ai_oauth'), 'error');
      assert.equal(invalidLocation.searchParams.get('message'), 'invalid_state_cookie');
      assert.match(invalidCookieResponse.headers.get('set-cookie'), /Max-Age=0/);

      const expiredToken = createOAuthStateCookie({
        state: 'expired-state',
        verifier: 'expired-verifier',
        userId: USER_B,
        returnTo: '/dashboard/candidates',
        expires: Date.now() - 1_000,
      });
      const expiredResponse = await openRouterOAuthCallbackRoute(
        new Request(
          `http://localhost/api/ai/oauth/openrouter/callback?code=x&state=expired-state`,
          { headers: { Cookie: `ai_oauth_openrouter=${expiredToken}` } },
        ),
        { db },
      );
      assert.equal(expiredResponse.status, 302);
      const expiredLocation = new URL(expiredResponse.headers.get('location'));
      assert.equal(expiredLocation.searchParams.get('message'), 'invalid_state_cookie');
    } finally {
      restoreEnv();
    }
  });

  await t.test('custom refresh accepts unsaved baseUrl/apiKey and recognizes unbilled models as free', async () => {
    const unsavedKey = 'hub_unsaved_test_key_1234567890';
    const baseUrl = 'https://api.hub.sybil.com/v1';
    let capturedUrl = '';
    let capturedAuth = '';
    const response = await refreshProviderModelsRoute(
      new Request('http://localhost/api/ai/providers/custom/refresh?free=1', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${USER_B}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ baseUrl, apiKey: unsavedKey }),
      }),
      {
        params: Promise.resolve({ id: 'custom' }),
        db,
        dnsLookup: PUBLIC_DNS,
        fetchFn: async (url, init) => {
          capturedUrl = String(url);
          capturedAuth = new Headers(init?.headers).get('authorization') || '';
          return Response.json({
            data: [
              { id: 'meta-llama/Llama-3.1-8B-Instruct', unbilled: true, context_length: 131072 },
              { id: 'paid-model', unbilled: false, pricing: { input: 1, output: 2 } },
            ],
          });
        },
      },
    );
    assert.equal(response.status, 200);
    assert.equal(capturedUrl, `${baseUrl}/models`);
    assert.equal(capturedAuth, `Bearer ${unsavedKey}`);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.models.length, 1);
    assert.equal(body.models[0].modelId, 'meta-llama/Llama-3.1-8B-Instruct');
    assert.equal(body.models[0].free, true);
    assert.equal(JSON.stringify(body).includes(unsavedKey), false);
    const creds = await listProviderCredentials(USER_B, db);
    assert.equal(creds.some((cred) => cred.provider_id === 'custom'), false);
  });
});
