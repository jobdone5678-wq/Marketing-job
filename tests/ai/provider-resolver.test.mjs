import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

process.env.AI_PROVIDER_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const {
  resolveProviderSelection,
  hasFallbackConsent,
  isLocalProviderId,
} = await import('../../src/lib/ai/providers/resolver.ts');
const { FallbackProviderClient } = await import('../../src/lib/ai/providers/fallback-client.ts');
const { ProviderClient, ProviderError } = await import('../../src/lib/ai/provider-client.ts');
const { getCatalogModels } = await import('../../src/lib/ai/providers/catalog.ts');
const {
  upsertProviderSettings,
  saveProviderCredential,
  saveTaskOverride,
  getFallbackPolicy,
  saveFallbackPolicy,
} = await import('../../src/lib/ai/providers/store.ts');
const { estimateUsageCost } = await import('../../src/lib/ai/providers/usage.ts');
const { encryptSecret } = await import('../../src/lib/ai/encryption.ts');

const USER = '11111111-1111-4000-8000-111111111111';
const PUBLIC_DNS = async () => [{ address: '104.18.6.192', family: 4 }];
const legacySql = readFileSync(
  new URL('../fixtures/supabase-legacy/20261124000200_user_ai_provider_configs.sql', import.meta.url),
  'utf8'
);
const newSql = readFileSync(
  new URL('../../supabase/migrations/20261222090000_ai_provider_registry.sql', import.meta.url),
  'utf8'
);

const ENV_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_BASE_URL',
  'AI_PROVIDER_DEFAULT_API_KEY',
  'AI_PROVIDER_DEFAULT_BASE_URL',
  'AI_PROVIDER_DEFAULT_MODEL',
  'AI_PROVIDER',
  'AI_GATEWAY_API_KEY',
  'AI_ALLOW_LOCAL_ENDPOINTS',
];
function saveEnv() {
  const prev = {};
  for (const k of ENV_KEYS) prev[k] = process.env[k];
  return () => {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
}

async function setupDb() {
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
    CREATE OR REPLACE FUNCTION public.handle_updated_at() RETURNS trigger AS $$
    BEGIN NEW.updated_at = timezone('utc'::text, now()); RETURN NEW; END;
    $$ LANGUAGE plpgsql;
  `);
  await db.exec(legacySql);
  await db.exec(newSql);
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [USER, 'one@example.com']);
  return db;
}

async function saveCredential(db, providerId, origin, secret, authType = 'api_key') {
  return saveProviderCredential(
    USER,
    { providerId, authType, secret, keyOrigin: origin },
    { providerId, authType, origin },
    db
  );
}

test('resolver: server env default, global default, task override, and vision capability order', async () => {
  const restoreEnv = saveEnv();
  const db = await setupDb();
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.AI_PROVIDER_DEFAULT_API_KEY = 'qa-server-key';
    process.env.AI_PROVIDER_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
    process.env.AI_PROVIDER_DEFAULT_MODEL = getCatalogModels('openai')[0].modelId;

    const server = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(server.providerId, 'openai');
    assert.equal(server.source, 'server_default');
    assert.ok(server.apiKey);

    const groqModel = getCatalogModels('groq')[0].modelId;
    const anthropicModel = getCatalogModels('anthropic')[0].modelId;
    const openaiVision = getCatalogModels('openai').find((m) => m.vision);
    assert.ok(openaiVision, 'catalog should include a vision-capable OpenAI model');

    await saveCredential(db, 'groq', 'https://api.groq.com', 'qa-groq-key');
    await saveCredential(db, 'anthropic', 'https://api.anthropic.com', 'qa-anthropic-key');
    await saveCredential(db, 'openai', 'https://api.openai.com', 'qa-openai-key');

    await upsertProviderSettings(
      USER,
      {
        mode: 'portal_byok',
        default_language_provider_id: 'groq',
        default_language_model_id: groqModel,
        default_vision_provider_id: 'openai',
        default_vision_model_id: openaiVision.modelId,
      },
      db
    );

    const globalDefault = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(globalDefault.providerId, 'groq');
    assert.equal(globalDefault.modelId, groqModel);
    assert.equal(globalDefault.source, 'provider_settings');
    assert.equal(globalDefault.apiKey, 'qa-groq-key');

    const vision = await resolveProviderSelection({
      userId: USER,
      task: 'ocr_extract',
      capability: 'vision',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(vision.providerId, 'openai');
    assert.equal(vision.modelId, openaiVision.modelId);
    assert.equal(vision.capability, 'vision');

    await saveTaskOverride(
      USER,
      {
        task: 'cover_letter',
        capability: 'language',
        provider_id: 'anthropic',
        model_id: anthropicModel,
      },
      db
    );
    const overridden = await resolveProviderSelection({
      userId: USER,
      task: 'cover_letter',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(overridden.providerId, 'anthropic');
    assert.equal(overridden.modelId, anthropicModel);
    assert.equal(overridden.source, 'task_override');

    await assert.rejects(
      () =>
        resolveProviderSelection({
          userId: USER,
          task: 'autofill_plan',
          capability: 'embedding',
          db,
        }),
      (err) => err?.code === 'EMBEDDING_SEPARATE_PROFILE' || /embedding/i.test(err?.message)
    );
  } finally {
    restoreEnv();
    await db.close?.();
  }
});

test('resolver: legacy portal config decrypts v1 secret and missing secret never falls back to server key', async () => {
  const restoreEnv = saveEnv();
  const db = await setupDb();
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.AI_PROVIDER_DEFAULT_API_KEY = 'qa-server-key';
    process.env.AI_PROVIDER_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
    process.env.AI_PROVIDER_DEFAULT_MODEL = getCatalogModels('openai')[0].modelId;

    const origin = 'https://openrouter.ai/api/v1';
    const secret = 'qa-legacy-openrouter-key';
    const enc = encryptSecret(secret, USER, origin);
    await db.query(
      `INSERT INTO public.user_ai_provider_configs (user_id, mode, provider, base_url, model_id, routing, credential_source, config_version)
       VALUES ($1,'portal_byok','openrouter',$2,'openai/gpt-4o-mini','proxy','portal',3)`,
      [USER, origin]
    );
    await db.query(
      `INSERT INTO private.user_ai_provider_secrets (user_id, encrypted_api_key, iv, auth_tag, key_origin, encryption_version)
       VALUES ($1,$2,$3,$4,$5,1)`,
      [USER, enc.encrypted, enc.iv, enc.authTag, origin]
    );

    const legacy = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(legacy.providerId, 'openrouter');
    assert.equal(legacy.modelId, 'openai/gpt-4o-mini');
    assert.equal(legacy.apiKey, secret);

    await db.query(`DELETE FROM private.user_ai_provider_secrets WHERE user_id = $1`, [USER]);
    await assert.rejects(
      () =>
        resolveProviderSelection({
          userId: USER,
          task: 'autofill_plan',
          db,
          dnsLookup: PUBLIC_DNS,
        }),
      (err) => err?.code === 'AUTH_FAILED' || err?.status === 401
    );
  } finally {
    restoreEnv();
    await db.close?.();
  }
});

test('resolver: local endpoints require explicit allowlist and valid loopback port', async () => {
  const restoreEnv = saveEnv();
  const db = await setupDb();
  try {
    const localModel = 'qa-local-model';
    await upsertProviderSettings(
      USER,
      { mode: 'local', default_language_provider_id: 'ollama', default_language_model_id: localModel },
      db
    );
    assert.equal(isLocalProviderId('ollama'), true);
    delete process.env.AI_ALLOW_LOCAL_ENDPOINTS;

    await assert.rejects(
      () =>
        resolveProviderSelection({
          userId: USER,
          task: 'autofill_plan',
          db,
          dnsLookup: PUBLIC_DNS,
        }),
      (err) => /LOCAL_ENDPOINT_BLOCKED|SSRF_BLOCKED/i.test(String(err?.code)) || /local|loopback|blocked/i.test(String(err?.message))
    );

    process.env.AI_ALLOW_LOCAL_ENDPOINTS = '1';
    const allowed = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(allowed.providerId, 'ollama');
    assert.equal(allowed.localEndpointAllowed, true);
  } finally {
    restoreEnv();
    await db.close?.();
  }
});

class FakeClient extends ProviderClient {
  constructor(model, handler) {
    super({ baseUrl: 'https://example.test/v1', model, timeoutMs: 1000 });
    this.handler = handler;
    this.calls = 0;
  }
  async generateChatCompletion() {
    this.calls++;
    return this.handler();
  }
}

test('fallback client: consent gating, retry classification, bounded attempts, and no silent switch', async () => {
  const restoreEnv = saveEnv();
  const db = await setupDb();
  try {
    const primary = new FakeClient('primary-model', () => {
      throw new ProviderError('rate limited', 429, 'RATE_LIMIT', undefined, 'RATE_LIMITED');
    });
    const secondary = new FakeClient('fallback-model', () => ({ text: 'fallback ok', status: 'OK' }));

    const chain = [
      { providerId: 'openai', modelId: 'primary-model', client: primary },
      { providerId: 'anthropic', modelId: 'fallback-model', client: secondary },
    ];

    const noPolicy = new FallbackProviderClient({ chain, db, userId: USER, task: 'autofill_plan' });
    await assert.rejects(() => noPolicy.generateChatCompletion([{ role: 'user', content: 'hi' }]));
    assert.equal(primary.calls, 1);
    assert.equal(secondary.calls, 0, 'fallback disabled must not call secondary');

    primary.calls = 0;
    const noConsent = new FallbackProviderClient({
      chain,
      policy: {
        user_id: USER,
        enabled: true,
        consent_version: null,
        consent_at: null,
        consented_provider_ids: [],
        max_attempts: 2,
        retry_on: ['rate_limit'],
        cooldown_seconds: 60,
        chain: [],
        updated_at: new Date().toISOString(),
      },
      db,
      userId: USER,
      task: 'autofill_plan',
    });
    await assert.rejects(() => noConsent.generateChatCompletion([{ role: 'user', content: 'hi' }]));
    assert.equal(primary.calls, 1);
    assert.equal(secondary.calls, 0, 'fallback without consentVersion must not call secondary');

    primary.calls = 0;
    const consented = new FallbackProviderClient({
      chain,
      policy: {
        user_id: USER,
        enabled: true,
        consent_version: 1,
        consent_at: new Date().toISOString(),
        consented_provider_ids: ['anthropic'],
        max_attempts: 2,
        retry_on: ['rate_limit'],
        cooldown_seconds: 60,
        chain: [],
        updated_at: new Date().toISOString(),
      },
      db,
      userId: USER,
      task: 'autofill_plan',
    });
    const ok = await consented.generateChatCompletion([{ role: 'user', content: 'hi' }]);
    assert.equal(ok.text, 'fallback ok');
    assert.equal(primary.calls, 1);
    assert.equal(secondary.calls, 1);

    primary.calls = 0;
    secondary.calls = 0;
    const authFail = new FakeClient('primary-model', () => {
      throw new ProviderError('unauthorized', 401, 'AUTH_ERROR', undefined, 'NETWORK_ERROR');
    });
    const authChain = [
      { providerId: 'openai', modelId: 'primary-model', client: authFail },
      { providerId: 'anthropic', modelId: 'fallback-model', client: secondary },
    ];
    const authClient = new FallbackProviderClient({
      chain: authChain,
      policy: {
        user_id: USER,
        enabled: true,
        consent_version: 1,
        consent_at: new Date().toISOString(),
        consented_provider_ids: ['anthropic'],
        max_attempts: 2,
        retry_on: ['rate_limit', 'timeout', 'network', 'server_error'],
        cooldown_seconds: 60,
        chain: [],
        updated_at: new Date().toISOString(),
      },
      db,
      userId: USER,
      task: 'autofill_plan',
    });
    await assert.rejects(() => authClient.generateChatCompletion([{ role: 'user', content: 'hi' }]));
    assert.equal(authFail.calls, 1);
    assert.equal(secondary.calls, 0, 'auth errors must never be retried or cross-provider switched');

    const policy = {
      user_id: USER,
      enabled: true,
      consent_version: 1,
      consent_at: null,
      consented_provider_ids: ['anthropic'],
      max_attempts: 2,
      retry_on: ['rate_limit'],
      cooldown_seconds: 60,
      chain: [],
      updated_at: new Date().toISOString(),
    };
    assert.equal(hasFallbackConsent(policy, 'anthropic'), true);
    assert.equal(hasFallbackConsent(policy, 'groq'), false);
    assert.equal(hasFallbackConsent({ ...policy, enabled: false }, 'anthropic'), false);
    await saveFallbackPolicy(
      USER,
      {
        enabled: true,
        consentVersion: 1,
        consentedProviderIds: ['anthropic'],
        maxAttempts: 2,
        retryOn: ['rate_limit'],
        cooldownSeconds: 60,
        chain: [{ providerId: 'anthropic', modelId: 'fallback-model' }],
      },
      db
    );
    const stored = await getFallbackPolicy(USER, db);
    assert.ok(stored);
    assert.equal(stored.enabled, true);
    assert.equal(stored.consent_version, 1);
  } finally {
    restoreEnv();
    await db.close?.();
  }
});

test('usage cost: known catalog pricing calculates USD, unknown pricing stays null', () => {
  const model = getCatalogModels('openai').find(
    (m) => typeof m.cost.input === 'number' && typeof m.cost.output === 'number'
  );
  assert.ok(model, 'catalog should include priced OpenAI model');
  const estimate = estimateUsageCost({
    providerId: 'openai',
    modelId: model.modelId,
    inputTokens: 1000,
    outputTokens: 500,
  });
  const expected = (1000 * model.cost.input + 500 * model.cost.output) / 1_000_000;
  assert.ok(Math.abs(estimate.estimatedCostUsd - expected) < 1e-12);
  assert.deepEqual(estimate.priceSnapshot, model.cost);

  const unknown = estimateUsageCost({
    providerId: 'openai',
    modelId: 'not-a-real-model-xyz',
    inputTokens: 1000,
    outputTokens: 500,
  });
  assert.equal(unknown.estimatedCostUsd, null);
  assert.equal(unknown.modelFound, false);
});

test('resolver: server mode ignores stale overrides/defaults and custom overrides fall back to stored baseUrl', async () => {
  const restoreEnv = saveEnv();
  const db = await setupDb();
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.AI_PROVIDER = 'openrouter';
    process.env.OPENAI_BASE_URL = 'https://openrouter.ai/api/v1';
    process.env.OPENAI_API_KEY = 'sk-or-v1-server-env-test-key';
    process.env.OPENAI_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

    const customBase = 'https://custom-compat.example.test/v1';
    await saveCredential(db, 'custom', 'https://custom-compat.example.test', 'custom-secret-key');
    await db.query(
      `INSERT INTO public.ai_custom_providers (user_id, label, provider_id, api_style, base_url)
       VALUES ($1, 'Custom', 'custom', 'openai-compatible', $2)`,
      [USER, customBase]
    );
    await upsertProviderSettings(
      USER,
      {
        mode: 'portal_byok',
        default_language_provider_id: 'custom',
        default_language_model_id: 'custom-model-id',
      },
      db
    );
    await saveTaskOverride(
      USER,
      {
        task: 'autofill_plan',
        capability: 'language',
        provider_id: 'custom',
        model_id: 'custom-override-model',
      },
      db
    );

    const byokCustom = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(byokCustom.source, 'task_override');
    assert.equal(byokCustom.providerId, 'custom');
    assert.equal(byokCustom.modelId, 'custom-override-model');
    assert.equal(byokCustom.baseUrl, customBase);
    assert.equal(byokCustom.apiKey, 'custom-secret-key');

    await upsertProviderSettings(
      USER,
      {
        mode: 'server',
        default_language_provider_id: 'custom',
        default_language_model_id: 'custom-model-id',
      },
      db
    );

    const serverSelection = await resolveProviderSelection({
      userId: USER,
      task: 'autofill_plan',
      db,
      dnsLookup: PUBLIC_DNS,
    });
    assert.equal(serverSelection.source, 'server_default');
    assert.equal(serverSelection.providerId, 'openrouter');
    assert.equal(serverSelection.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(serverSelection.modelId, 'nvidia/nemotron-3-ultra-550b-a55b:free');
    assert.equal(serverSelection.apiKey, 'sk-or-v1-server-env-test-key');
    assert.deepEqual(serverSelection.fallbackChain, []);
  } finally {
    restoreEnv();
    await db.close?.();
  }
});
