import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

process.env.AI_PROVIDER_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const { getExtensionAiSettings, putExtensionAiSettings } = await import(
  '../../src/lib/ai/extension-settings-service.ts'
);
const {
  listProviderCredentials,
  getProviderCredential,
  decryptProviderCredentialSecret,
  getProviderSettings,
  getTaskOverrides,
  getFallbackPolicy,
} = await import('../../src/lib/ai/providers/store.ts');

const USER = '11111111-1111-4000-8000-111111111111';
const OTHER = '22222222-2222-4000-8000-222222222222';
const legacySql = readFileSync(
  new URL('../fixtures/supabase-legacy/20261124000200_user_ai_provider_configs.sql', import.meta.url),
  'utf8'
);
const newSql = readFileSync(
  new URL('../../supabase/migrations/20261222090000_ai_provider_registry.sql', import.meta.url),
  'utf8'
);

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
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)`, [
    USER,
    'one@example.com',
    OTHER,
    'two@example.com',
  ]);
  return db;
}

function req(method, body, user = USER) {
  return new Request('http://localhost/api/extension/ai/settings', {
    method,
    headers: {
      Authorization: `Bearer ${user}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('provider settings v2: saves encrypted credential, defaults, overrides and consent policy', async () => {
  const db = await setupDb();
  const secret = 'qa-test-key-12345';

  const initial = await (await getExtensionAiSettings(req('GET'), { db })).json();
  assert.equal(initial.mode, 'server');
  assert.equal(initial.configVersion, 1);
  assert.ok(Array.isArray(initial.credentials));
  assert.ok(Array.isArray(initial.taskOverrides));
  assert.ok(initial.serverManaged);

  const save = await putExtensionAiSettings(
    req('PUT', {
      mode: 'portal_byok',
      providerId: 'openrouter',
      authType: 'api_key',
      credential: { apiKey: secret },
      baseUrl: 'https://openrouter.ai/api/v1',
      modelId: 'openai/gpt-4o-mini',
      configVersion: 1,
      defaultLanguage: { providerId: 'openrouter', modelId: 'openai/gpt-4o-mini' },
      taskOverrides: [
        {
          task: 'cover_letter',
          capability: 'language',
          providerId: 'openrouter',
          modelId: 'openai/gpt-4o-mini',
        },
      ],
      fallbackPolicy: {
        enabled: true,
        consentVersion: 1,
        consentedProviderIds: ['openrouter'],
        maxAttempts: 2,
        cooldownSeconds: 30,
        chain: [{ providerId: 'openrouter', modelId: 'openai/gpt-4o-mini' }],
      },
    }),
    { db }
  );
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.configVersion, 2);
  assert.equal(saved.providerId, 'openrouter');
  assert.equal(saved.authType, 'api_key');
  assert.equal(saved.hasApiKey, true);
  assert.equal(JSON.stringify(saved).includes(secret), false);
  assert.ok(saved.maskedApiKey);
  assert.equal(saved.credentials.length, 1);
  assert.equal(saved.credentials[0].providerId, 'openrouter');
  assert.equal(saved.credentials[0].authType, 'api_key');
  assert.equal(JSON.stringify(saved.credentials).includes(secret), false);
  assert.deepEqual(saved.defaultLanguage, {
    providerId: 'openrouter',
    modelId: 'openai/gpt-4o-mini',
  });
  assert.equal(saved.taskOverrides.length, 1);
  assert.equal(saved.taskOverrides[0].task, 'cover_letter');
  assert.equal(saved.fallbackPolicy.enabled, true);
  assert.deepEqual(saved.fallbackPolicy.consentedProviderIds, ['openrouter']);

  // Stored v2 credential decrypts with AAD bound to user/provider/auth/origin.
  const credential = await getProviderCredential(USER, 'openrouter', 'api_key', db);
  assert.ok(credential);
  assert.equal(decryptProviderCredentialSecret(credential, USER), secret);
  assert.equal(credential.encryption_version, 2);
  const dbSettings = await getProviderSettings(USER, db);
  assert.equal(dbSettings?.default_language_provider_id, 'openrouter');
  assert.equal((await getTaskOverrides(USER, db)).length, 1);
  assert.equal((await getFallbackPolicy(USER, db))?.enabled, true);

  // Another user cannot see any of these rows.
  const otherSettings = await (await getExtensionAiSettings(req('GET', null, OTHER), { db })).json();
  assert.equal(otherSettings.providerId, null);
  assert.equal(otherSettings.credentials.length, 0);

  const conflict = await putExtensionAiSettings(
    req('PUT', { mode: 'server', configVersion: 1 }),
    { db }
  );
  assert.equal(conflict.status, 409);

  const traversal = await putExtensionAiSettings(
    req('PUT', {
      providerId: 'not-a-provider',
      credential: { apiKey: 'x' },
      configVersion: 2,
    }),
    { db }
  );
  assert.equal(traversal.status, 400);

  const badAuth = await putExtensionAiSettings(
    req('PUT', {
      providerId: 'openai',
      authType: 'oauth_pkce',
      credential: { apiKey: 'sk-test' },
      configVersion: 2,
    }),
    { db }
  );
  assert.equal(badAuth.status, 400);

  const missingConsent = await putExtensionAiSettings(
    req('PUT', {
      mode: 'portal_byok',
      providerId: 'openrouter',
      modelId: 'openai/gpt-4o-mini',
      configVersion: 2,
      fallbackPolicy: {
        enabled: true,
        consentVersion: 0,
        consentedProviderIds: [],
        maxAttempts: 2,
        chain: [{ providerId: 'anthropic', modelId: 'claude-sonnet-5' }],
      },
    }),
    { db }
  );
  assert.equal(missingConsent.status, 400);

  const badVision = await putExtensionAiSettings(
    req('PUT', {
      mode: 'portal_byok',
      providerId: 'openrouter',
      modelId: 'openai/gpt-4o-mini',
      configVersion: 2,
      defaultVision: { providerId: 'openrouter', modelId: 'text-only-nonexistent-model' },
    }),
    { db }
  );
  assert.equal(badVision.status, 400);

  const removeKey = await putExtensionAiSettings(
    req('PUT', {
      mode: 'server',
      providerId: 'openrouter',
      credential: null,
      configVersion: 2,
    }),
    { db }
  );
  assert.equal(removeKey.status, 200);
  assert.equal((await listProviderCredentials(USER, db)).length, 0);
});

test('provider settings v2: custom provider persists baseUrl in metadata and upserts ai_custom_providers', async () => {
  const db = await setupDb();
  const baseUrl = 'https://api.hub.sybil.com/v1';
  const apiKey = 'hub_test_secret_value_1234567890';
  const save = await putExtensionAiSettings(
    req('PUT', {
      mode: 'portal_byok',
      providerId: 'custom',
      authType: 'api_key',
      baseUrl,
      modelId: 'meta-llama/Llama-3.1-8B-Instruct',
      apiKey,
      credential: { authType: 'api_key', apiKey },
      configVersion: 1,
    }),
    { db }
  );
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.baseUrl, baseUrl);
  assert.equal(JSON.stringify(saved).includes(apiKey), false);

  const credential = await getProviderCredential(USER, 'custom', 'api_key', db);
  assert.ok(credential);
  const metadata =
    typeof credential.non_secret_metadata === 'string'
      ? JSON.parse(credential.non_secret_metadata)
      : credential.non_secret_metadata;
  assert.equal(metadata.baseUrl, baseUrl);

  const customRows = await db.query(
    `SELECT provider_id, base_url FROM public.ai_custom_providers WHERE user_id = $1 AND provider_id = 'custom'`,
    [USER]
  );
  assert.equal(customRows.rows.length, 1);
  assert.equal(customRows.rows[0].base_url, baseUrl);
});
