import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  encryptSecret,
  decryptSecret,
  encryptSecretVersioned,
  decryptSecretVersioned,
  buildVersionedSecretAad,
  AuthenticationError,
} from '../../src/lib/ai/encryption.ts';
import {
  maskSecretHint,
  isMissingTableError,
  getProviderSettings,
  upsertProviderSettings,
  listProviderCredentials,
  getProviderCredential,
  saveProviderCredential,
  decryptProviderCredentialSecret,
  deleteProviderCredential,
  getTaskOverrides,
  saveTaskOverride,
  getFallbackPolicy,
  saveFallbackPolicy,
  recordModelAccess,
  getModelAccessMap,
  recordAiRequestEvent,
  recordProviderHealth,
  getProviderHealth,
} from '../../src/lib/ai/providers/store.ts';

const VALID_KEY_HEX = crypto.randomBytes(32).toString('hex');
process.env.AI_PROVIDER_ENCRYPTION_KEY = VALID_KEY_HEX;

const MIGRATION_PATH = new URL(
  '../../supabase/migrations/20261222090000_ai_provider_registry.sql',
  import.meta.url,
);
const migrationSql = readFileSync(MIGRATION_PATH, 'utf8');

const USER_1 = '11111111-1111-4000-8000-111111111111';
const USER_2 = '22222222-2222-4000-8000-222222222222';
const ORIGIN = 'https://api.openai.com/v1';

const REGISTRY_TABLES = [
  'ai_provider_settings',
  'ai_provider_credentials',
  'ai_task_overrides',
  'ai_fallback_policies',
  'ai_custom_providers',
  'ai_model_access',
  'ai_request_events',
  'ai_provider_health',
];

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
  // Migration must be safe to replay idempotently.
  await db.exec(migrationSql);
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)`, [
    USER_1,
    'one@example.com',
    USER_2,
    'two@example.com',
  ]);
  return db;
}

function createMissingTableRestClient() {
  const error = { code: 'PGRST205', message: 'Could not find the table in the schema cache' };
  const builder = {
    select() {
      return builder;
    },
    eq() {
      return builder;
    },
    is() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    insert() {
      return builder;
    },
    upsert() {
      return builder;
    },
    delete() {
      return builder;
    },
    maybeSingle() {
      return Promise.resolve({ data: null, error });
    },
    single() {
      return Promise.resolve({ data: null, error });
    },
    then(resolve, reject) {
      return Promise.resolve({ data: null, error }).then(resolve, reject);
    },
  };
  return {
    from() {
      return builder;
    },
  };
}

test('versioned encryption: v2 roundtrip and AAD binding', async (t) => {
  t.beforeEach(() => {
    process.env.AI_PROVIDER_ENCRYPTION_KEY = VALID_KEY_HEX;
  });

  await t.test('encryptSecretVersioned roundtrips through record-shaped fields', () => {
    const plaintext = 'sk-proj-versioned-secret-value-9876';
    const encrypted = encryptSecretVersioned(
      plaintext,
      USER_1,
      'openai',
      'api_key',
      ORIGIN,
    );

    assert.equal(encrypted.encryptionVersion, 2);
    assert.equal(
      encrypted.aad,
      buildVersionedSecretAad(USER_1, 'openai', 'api_key', ORIGIN),
    );
    assert.notEqual(encrypted.encrypted, plaintext);

    const record = {
      encrypted_payload: encrypted.encrypted,
      iv: encrypted.iv,
      auth_tag: encrypted.authTag,
      key_origin: ORIGIN,
      encryption_version: encrypted.encryptionVersion,
    };

    assert.equal(
      decryptSecretVersioned(record, USER_1, 'openai', 'api_key', ORIGIN),
      plaintext,
    );
  });

  await t.test('v2 rejects userId, providerId, authType, and origin AAD mismatches', () => {
    const plaintext = 'sk-ant-versioned-mismatch-test-4321';
    const record = {
      encrypted_payload: 'placeholder',
      iv: 'placeholder',
      auth_tag: 'placeholder',
      key_origin: ORIGIN,
      encryption_version: 2,
    };
    const encrypted = encryptSecretVersioned(plaintext, USER_1, 'anthropic', 'api_key', ORIGIN);
    record.encrypted_payload = encrypted.encrypted;
    record.iv = encrypted.iv;
    record.auth_tag = encrypted.authTag;

    const mismatches = [
      [USER_2, 'anthropic', 'api_key', ORIGIN],
      [USER_1, 'openai', 'api_key', ORIGIN],
      [USER_1, 'anthropic', 'oauth_pkce', ORIGIN],
      [USER_1, 'anthropic', 'api_key', 'https://api.anthropic.com/v1'],
    ];
    for (const [userId, providerId, authType, origin] of mismatches) {
      assert.throws(
        () => decryptSecretVersioned(record, userId, providerId, authType, origin),
        (err) => err instanceof AuthenticationError || err.name === 'AuthenticationError',
      );
    }

    assert.throws(
      () => decryptSecretVersioned(record, USER_1, null, null, ORIGIN),
      (err) => err instanceof AuthenticationError || err.name === 'AuthenticationError',
    );
  });

  await t.test('decryptSecretVersioned supports legacy v1 records', () => {
    const plaintext = 'sk-legacy-v1-secret-value-1234';
    const legacy = encryptSecret(plaintext, USER_1, ORIGIN);
    assert.equal(decryptSecret(legacy, USER_1, ORIGIN), plaintext);

    const legacyRecord = {
      encrypted_payload: legacy.encrypted,
      iv: legacy.iv,
      auth_tag: legacy.authTag,
      key_origin: ORIGIN,
      encryption_version: 1,
    };
    assert.equal(decryptSecretVersioned(legacyRecord, USER_1, null, null, ORIGIN), plaintext);
    assert.throws(
      () => decryptSecretVersioned(legacyRecord, USER_2, null, null, ORIGIN),
      (err) => err instanceof AuthenticationError || err.name === 'AuthenticationError',
    );
  });
});

test('maskSecretHint reveals at most the last 4 characters', () => {
  assert.equal(maskSecretHint(''), '');
  assert.equal(maskSecretHint('abcd'), '••••');
  assert.equal(maskSecretHint('sk-or-abcdefghijklmnop'), 'sk-or-••••mnop');
  assert.equal(maskSecretHint('sk-proj-abcdefghijklmnop'), 'sk-pro••••mnop');
  assert.equal(maskSecretHint('short1234'), '••••1234');

  for (const value of ['sk-or-abcdefghijklmnop', 'sk-proj-abcdefghijklmnop', '1234567890abcdef']) {
    const masked = maskSecretHint(value);
    assert.ok(masked.endsWith(value.slice(-4)));
    assert.ok(!masked.includes(value.slice(4, -4)));
  }
});

test('migration defines RLS, owner policies, triggers, grants, and secret column protection', async () => {
  for (const table of REGISTRY_TABLES) {
    assert.match(
      migrationSql,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`),
      `missing idempotent table ${table}`,
    );
    assert.match(
      migrationSql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`),
      `missing RLS enable for ${table}`,
    );
  }
  assert.match(migrationSql, /auth\.uid\(\)/);
  assert.match(migrationSql, /FUNCTION public\.handle_updated_at\(\)/);
  assert.match(migrationSql, /BETWEEN 1 AND 4/);
  assert.match(migrationSql, /UNIQUE \(scope_key\)/);

  const db = await createRegistryDb();
  try {
    const rls = await db.query(
      `SELECT c.relname, c.relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [REGISTRY_TABLES],
    );
    assert.equal(rls.rows.length, REGISTRY_TABLES.length);
    for (const row of rls.rows) {
      assert.equal(row.relrowsecurity, true, `RLS must be enabled on ${row.relname}`);
    }

    const policies = await db.query(
      `SELECT tablename, policyname, roles, cmd
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [REGISTRY_TABLES],
    );
    for (const table of REGISTRY_TABLES) {
      const tablePolicies = policies.rows.filter((row) => row.tablename === table);
      assert.ok(tablePolicies.length > 0, `no policies for ${table}`);
      assert.ok(
        tablePolicies.some((row) => row.policyname.includes('service_role')),
        `missing service_role policy for ${table}`,
      );
    }
    assert.ok(
      policies.rows.some(
        (row) => row.tablename === 'ai_provider_settings' && row.policyname.includes('owner'),
      ),
    );
    assert.ok(
      policies.rows.some(
        (row) => row.tablename === 'ai_request_events' && row.policyname.includes('owner_select'),
      ),
    );

    const credentialPrivileges = await db.query(
      `SELECT
         has_column_privilege('authenticated', 'public.ai_provider_credentials', 'encrypted_payload', 'SELECT') AS auth_can_read_ciphertext,
         has_column_privilege('authenticated', 'public.ai_provider_credentials', 'masked_hint', 'SELECT') AS auth_can_read_metadata,
         has_column_privilege('service_role', 'public.ai_provider_credentials', 'encrypted_payload', 'SELECT') AS service_can_read_ciphertext`,
    );
    const priv = credentialPrivileges.rows[0];
    assert.equal(priv.auth_can_read_ciphertext, false);
    assert.equal(priv.auth_can_read_metadata, true);
    assert.equal(priv.service_can_read_ciphertext, true);

    const triggers = await db.query(
      `SELECT event_object_table, trigger_name
       FROM information_schema.triggers
       WHERE trigger_schema = 'public' AND event_object_table = ANY($1::text[])`,
      [REGISTRY_TABLES],
    );
    for (const table of [
      'ai_provider_settings',
      'ai_provider_credentials',
      'ai_task_overrides',
      'ai_fallback_policies',
      'ai_custom_providers',
      'ai_model_access',
      'ai_provider_health',
    ]) {
      assert.ok(
        triggers.rows.some((row) => row.event_object_table === table && row.trigger_name.includes('updated_at')),
        `missing updated_at trigger for ${table}`,
      );
    }
  } finally {
    await db.close();
  }
});

test('store: provider settings, credentials, overrides, fallback, model access, events, health', async () => {
  const db = await createRegistryDb();
  try {
    // Settings: insert defaults, partial patch preserves other columns.
    assert.equal(await getProviderSettings(USER_1, db), null);
    const created = await upsertProviderSettings(
      USER_1,
      {
        mode: 'portal_byok',
        default_language_provider_id: 'openai',
        default_language_model_id: 'gpt-4o',
        config_version: 2,
      },
      db,
    );
    assert.equal(created.mode, 'portal_byok');
    assert.equal(created.default_language_provider_id, 'openai');
    assert.equal(created.embedding_profile_id, 'server-default');
    assert.equal(created.legacy_imported, false);

    const patched = await upsertProviderSettings(USER_1, { default_vision_provider_id: 'anthropic' }, db);
    assert.equal(patched.default_vision_provider_id, 'anthropic');
    assert.equal(patched.mode, 'portal_byok');
    assert.equal(patched.default_language_model_id, 'gpt-4o');
    assert.equal((await getProviderSettings(USER_1, db)).config_version, 2);
    assert.equal(await getProviderSettings(USER_2, db), null);

    // Credentials: encrypt v2, mask, upsert by label, decrypt, delete.
    const plaintext = 'sk-proj-credential-secret-abcd9876';
    const saved = await saveProviderCredential(
      USER_1,
      {
        provider_id: 'openai',
        auth_type: 'api_key',
        label: 'default',
        non_secret_metadata: { project: 'demo' },
        secret: plaintext,
        expires_at: '2027-01-01T00:00:00.000Z',
      },
      { origin: ORIGIN, provider_id: 'openai', auth_type: 'api_key' },
      db,
    );
    assert.equal(saved.encryption_version, 2);
    assert.equal(saved.status, 'active');
    assert.equal(saved.masked_hint, 'sk-pro••••9876');
    assert.notEqual(saved.encrypted_payload, plaintext);
    assert.deepEqual(saved.non_secret_metadata, { project: 'demo' });
    assert.equal(saved.key_origin, ORIGIN);
    assert.equal(
      decryptProviderCredentialSecret(saved, USER_1),
      plaintext,
    );

    const fetched = await getProviderCredential(USER_1, 'openai', 'api_key', db);
    assert.equal(fetched.id, saved.id);
    assert.equal(decryptProviderCredentialSecret(fetched, USER_1), plaintext);
    assert.equal(await getProviderCredential(USER_2, 'openai', 'api_key', db), null);

    // Updating the same (user, provider, auth_type, label) replaces the secret, not adds a row.
    const rotated = await saveProviderCredential(
      USER_1,
      { provider_id: 'openai', auth_type: 'api_key', secret: 'sk-proj-rotated-secret-5555' },
      ORIGIN,
      db,
    );
    assert.equal(rotated.id, saved.id);
    assert.equal(rotated.masked_hint, 'sk-pro••••5555');
    assert.equal((await listProviderCredentials(USER_1, db)).length, 1);
    assert.equal(
      decryptProviderCredentialSecret(rotated, USER_1),
      'sk-proj-rotated-secret-5555',
    );

    const secondLabel = await saveProviderCredential(
      USER_1,
      {
        provider_id: 'openai',
        auth_type: 'api_key',
        label: 'backup',
        secret: 'sk-proj-backup-secret-7777',
      },
      ORIGIN,
      db,
    );
    assert.equal(secondLabel.label, 'backup');
    assert.equal((await listProviderCredentials(USER_1, db)).length, 2);

    await assert.rejects(
      saveProviderCredential(
        USER_1,
        { provider_id: 'openai', auth_type: 'api_key', secret: 'sk-x' },
        { origin: ORIGIN, provider_id: 'anthropic' },
        db,
      ),
      /aadContext providerId does not match/,
    );

    // Task overrides: composite upsert.
    assert.deepEqual(await getTaskOverrides(USER_1, db), []);
    await saveTaskOverride(
      USER_1,
      {
        task: 'autofill_plan',
        capability: 'language',
        provider_id: 'openai',
        model_id: 'gpt-4o-mini',
        model_options: { temperature: 0 },
      },
      db,
    );
    const updatedOverride = await saveTaskOverride(
      USER_1,
      {
        task: 'autofill_plan',
        capability: 'language',
        provider_id: 'anthropic',
        model_id: 'claude-3-5-haiku',
      },
      db,
    );
    assert.equal(updatedOverride.provider_id, 'anthropic');
    assert.deepEqual(updatedOverride.model_options, {});
    const overrides = await getTaskOverrides(USER_1, db);
    assert.equal(overrides.length, 1);

    // Fallback policy: defaults on insert, partial patch preserves prior values.
    assert.equal(await getFallbackPolicy(USER_1, db), null);
    const fallback = await saveFallbackPolicy(
      USER_1,
      {
        enabled: true,
        consent_version: 1,
        consent_at: '2026-12-22T00:00:00.000Z',
        consented_provider_ids: ['openai', 'anthropic'],
        max_attempts: 3,
        chain: [{ provider_id: 'anthropic', model_id: 'claude-3-5-haiku' }],
      },
      db,
    );
    assert.equal(fallback.enabled, true);
    assert.equal(fallback.max_attempts, 3);
    assert.deepEqual(fallback.retry_on, ['rate_limit', 'timeout', 'network', 'server_error']);
    assert.deepEqual(fallback.consented_provider_ids, ['openai', 'anthropic']);
    assert.equal(fallback.cooldown_seconds, 60);

    const fallbackPatched = await saveFallbackPolicy(USER_1, { cooldown_seconds: 90 }, db);
    assert.equal(fallbackPatched.cooldown_seconds, 90);
    assert.equal(fallbackPatched.enabled, true);
    assert.equal(fallbackPatched.max_attempts, 3);
    assert.deepEqual(fallbackPatched.consented_provider_ids, ['openai', 'anthropic']);

    // Model access cache keyed by model_id.
    assert.equal((await getModelAccessMap(USER_1, 'openai', db)).size, 0);
    const access1 = await recordModelAccess(
      USER_1,
      {
        provider_id: 'openai',
        model_id: 'gpt-4o',
        credential_id: saved.id,
        accessibility: 'verified',
        accessibility_source: 'probe',
        verified_at: '2026-12-22T01:00:00.000Z',
      },
      db,
    );
    assert.equal(access1.accessibility, 'verified');
    const access2 = await recordModelAccess(
      USER_1,
      {
        provider_id: 'openai',
        model_id: 'gpt-4o-mini',
        accessibility: 'verified_denied',
        last_error_code: 'model_not_found',
      },
      db,
    );
    assert.equal(access2.accessibility, 'verified_denied');
    const accessMap = await getModelAccessMap(USER_1, 'openai', db);
    assert.equal(accessMap.size, 2);
    assert.equal(accessMap.get('gpt-4o').credential_id, saved.id);
    assert.equal(accessMap.get('gpt-4o-mini').last_error_code, 'model_not_found');
    assert.equal((await getModelAccessMap(USER_2, 'openai', db)).size, 0);

    // Request telemetry.
    const event = await recordAiRequestEvent(
      USER_1,
      {
        task: 'autofill_plan',
        capability: 'language',
        selected_provider_id: 'anthropic',
        selected_model_id: 'claude-3-5-haiku',
        attempt_index: 1,
        attempt_provider_id: 'anthropic',
        attempt_model_id: 'claude-3-5-haiku',
        status: 'success',
        input_tokens: 123,
        output_tokens: 45,
        cache_read_tokens: 10,
        cache_write_tokens: 5,
        estimated_cost_usd: 0.00123456,
        price_snapshot: { input: 3, output: 15 },
        latency_ms: 820,
        time_to_first_token_ms: 210,
        fallback_used: true,
        consent_version: 1,
      },
      db,
    );
    assert.ok(event.id);
    assert.equal(event.task, 'autofill_plan');
    assert.equal(event.fallback_used, true);
    assert.equal(String(event.input_tokens), '123');
    assert.equal(String(event.output_tokens), '45');
    assert.deepEqual(event.price_snapshot, { input: 3, output: 15 });

    // Provider health: global + user-scoped upserts and partial updates.
    assert.equal(await getProviderHealth(null, 'openai', db), null);
    const globalHealth = await recordProviderHealth(
      null,
      {
        provider_id: 'openai',
        status: 'degraded',
        consecutive_failures: 2,
        cooldown_until: '2026-12-22T02:00:00.000Z',
        last_error_code: 'rate_limit',
        last_failure_at: '2026-12-22T01:00:00.000Z',
      },
      db,
    );
    assert.equal(globalHealth.status, 'degraded');
    assert.equal(globalHealth.user_id, null);
    assert.equal(globalHealth.consecutive_failures, 2);

    const globalHealthUpdated = await recordProviderHealth(
      null,
      {
        provider_id: 'openai',
        status: 'healthy',
        consecutive_failures: 0,
        last_success_at: '2026-12-22T01:05:00.000Z',
      },
      db,
    );
    assert.equal(globalHealthUpdated.id, globalHealth.id);
    assert.equal(globalHealthUpdated.status, 'healthy');
    assert.equal(globalHealthUpdated.last_error_code, 'rate_limit');
    assert.equal(
      (await getProviderHealth(null, 'openai', db)).id,
      globalHealth.id,
    );

    const userHealth = await recordProviderHealth(
      USER_1,
      {
        provider_id: 'openai',
        credential_id: saved.id,
        status: 'cooldown',
        consecutive_failures: 1,
        cooldown_until: '2026-12-22T02:00:00.000Z',
      },
      db,
    );
    assert.notEqual(userHealth.id, globalHealth.id);
    assert.equal(userHealth.user_id, USER_1);
    assert.equal(
      (await getProviderHealth(USER_1, 'openai', saved.id, db)).status,
      'cooldown',
    );
    const healthCount = await db.query(
      `SELECT count(*)::int AS count FROM public.ai_provider_health WHERE provider_id = 'openai'`,
    );
    assert.equal(healthCount.rows[0].count, 2);

    // Deleting a credential sets model_access.credential_id to null (FK ON DELETE SET NULL).
    assert.equal(await deleteProviderCredential(USER_1, saved.id, db), true);
    const remainingCredentials = await listProviderCredentials(USER_1, db);
    assert.equal(remainingCredentials.length, 1);
    assert.equal(remainingCredentials[0].label, 'backup');
    assert.equal(
      (await getProviderCredential(USER_1, 'openai', 'api_key', db)).id,
      secondLabel.id,
    );
    const updatedAccessMap = await getModelAccessMap(USER_1, 'openai', db);
    assert.equal(updatedAccessMap.get('gpt-4o').credential_id, null);
    assert.equal(await deleteProviderCredential(USER_1, secondLabel.id, db), true);
    assert.equal(await getProviderCredential(USER_1, 'openai', 'api_key', db), null);
    assert.equal(await deleteProviderCredential(USER_1, '00000000-0000-0000-0000-000000000000', db), false);
  } finally {
    await db.close();
  }
});

test('store gracefully treats missing registry tables as absent', async () => {
  const db = createMissingTableRestClient();

  assert.equal(isMissingTableError({ code: '42P01' }), true);
  assert.equal(isMissingTableError({ code: 'PGRST205' }), true);

  assert.equal(await getProviderSettings(USER_1, db), null);
  assert.deepEqual(await listProviderCredentials(USER_1, db), []);
  assert.equal(await getProviderCredential(USER_1, 'openai', db), null);
  assert.deepEqual(await getTaskOverrides(USER_1, db), []);
  assert.equal(await getFallbackPolicy(USER_1, db), null);
  assert.equal((await getModelAccessMap(USER_1, 'openai', db)).size, 0);
  assert.equal(await getProviderHealth(USER_1, 'openai', db), null);

  assert.equal(await upsertProviderSettings(USER_1, { mode: 'server' }, db), null);
  assert.equal(
    await saveProviderCredential(
      USER_1,
      { provider_id: 'openai', auth_type: 'api_key', secret: 'sk-test-secret-1234' },
      ORIGIN,
      db,
    ),
    null,
  );
  assert.equal(await deleteProviderCredential(USER_1, 'cred-1', db), false);

  const override = await saveTaskOverride(
    USER_1,
    { task: 'autofill_plan', capability: 'language', provider_id: 'openai', model_id: 'gpt-4o' },
    db,
  );
  assert.equal(override, null);

  const fallback = await saveFallbackPolicy(USER_1, { enabled: true }, db);
  assert.equal(fallback, null);

  const access = await recordModelAccess(
    USER_1,
    { provider_id: 'openai', model_id: 'gpt-4o', accessibility: 'verified' },
    db,
  );
  assert.equal(access, null);

  const event = await recordAiRequestEvent(USER_1, { task: 'autofill_plan' }, db);
  assert.equal(event, null);

  const health = await recordProviderHealth(
    USER_1,
    { provider_id: 'openai', status: 'healthy' },
    db,
  );
  assert.equal(health, null);
});
