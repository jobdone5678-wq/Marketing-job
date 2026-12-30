import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkProviderCircuit,
  recordProviderCircuit,
} from '../src/lib/ai/providers/circuit-breaker.ts';
import {
  isDeadLetterEnvelope,
  listDeadLetters,
  replayDeadLetter,
} from '../src/lib/tasks/dead-letter.ts';
import { enqueueOutboxEvent } from '../src/lib/outbox/emit.ts';
import {
  claimWebhookDelivery,
  markWebhookProcessed,
} from '../src/lib/webhooks/inbox.ts';
import { writeAuditLog } from '../src/lib/audit/log.ts';
import { isAuthorizedWebhookRequest } from '../src/lib/webhooks/auth.ts';
import { FallbackProviderClient } from '../src/lib/ai/providers/fallback-client.ts';
import { ProviderClient, ProviderError } from '../src/lib/ai/provider-client.ts';

function createStrictRpcMock(handler) {
  const calls = [];
  const client = {
    marker: 'bound',
    async rpc(fnName, args) {
      assert.equal(this, client, `rpc('${fnName}') must preserve 'this' binding`);
      assert.equal(typeof fnName, 'string', 'rpc first arg must be function name');
      calls.push({ fnName, args });
      return handler(fnName, args);
    },
  };
  return { client, calls };
}

test('circuit-breaker wrappers bind this, pass RPC names, and sanitize nulls/NaN', async () => {
  const { client, calls } = createStrictRpcMock(async (fn) => {
    if (fn === 'provider_circuit_check') {
      return { data: { allowed: false, state: 'open', failures: 'not-a-number' }, error: null };
    }
    return { data: { state: 'closed', failures: 0 }, error: null };
  });

  const check = await checkProviderCircuit(client, {
    userId: 'u-1',
    providerId: 'openai',
    credentialId: 'c-1',
    probeSeconds: null,
  });
  assert.deepEqual(check, {
    allowed: false,
    state: 'open',
    failures: 0,
    cooldown_until: undefined,
  });
  assert.equal(calls[0].fnName, 'provider_circuit_check');
  assert.equal(calls[0].args.p_probe_seconds, 10);

  await recordProviderCircuit(client, {
    userId: 'u-1',
    providerId: 'openai',
    credentialId: null,
    ok: false,
    errorCode: 'rate_limit',
    cooldownSeconds: null,
    threshold: null,
  });
  assert.equal(calls[1].fnName, 'provider_circuit_record');
  assert.equal(calls[1].args.p_cooldown_seconds, 60);
  assert.equal(calls[1].args.p_threshold, 3);

  // Fail-open when db.rpc is absent
  const fallback = await checkProviderCircuit({}, {
    userId: 'u-1',
    providerId: 'openai',
    credentialId: null,
  });
  assert.equal(fallback.allowed, true);
});

test('dead-letter wrappers bind this, report false accurately, and allow nulls in envelope', async () => {
  const { client, calls } = createStrictRpcMock(async (fn, args) => {
    if (fn === 'list_dead_letters') {
      return {
        data: [
          {
            task_id: 't-1',
            kind: 'resume_extract',
            attempts: 3,
            error: null,
            failed_at: '2026-12-29T00:00:00Z',
            replayed_at: null,
          },
        ],
        error: null,
      };
    }
    if (fn === 'replay_dead_letter') {
      return { data: args.p_task_id === 't-exists', error: null };
    }
    return { data: null, error: null };
  });

  const rows = await listDeadLetters(client, { limit: 15 });
  assert.equal(rows.length, 1);
  assert.equal(isDeadLetterEnvelope(rows[0]), true);
  assert.equal(calls[0].fnName, 'list_dead_letters');
  assert.deepEqual(calls[0].args, {
    p_limit: 15,
    p_cursor_failed_at: null,
    p_cursor_id: null,
    p_only_unreplayed: false,
  });

  assert.equal(await replayDeadLetter(client, 't-exists'), true);
  assert.equal(await replayDeadLetter(client, 't-missing'), false);
  assert.equal(await replayDeadLetter({}, 't-exists'), false);
});

test('outbox emit passes jsonb object directly (not JSON string)', async () => {
  const { client, calls } = createStrictRpcMock(async () => ({ data: 42, error: null }));
  const payload = { submissionId: 's-1', nested: { ok: true } };
  const result = await enqueueOutboxEvent(client, 'application.submitted', payload);

  assert.deepEqual(result, { success: true, id: 42 });
  assert.equal(calls[0].fnName, 'outbox_enqueue');
  assert.deepEqual(calls[0].args, {
    p_event_type: 'application.submitted',
    p_payload: payload,
  });
  assert.equal(typeof calls[0].args.p_payload, 'object');
});

test('webhook inbox wrappers bind this and invert firstTime boolean', async () => {
  let first = true;
  const { client, calls } = createStrictRpcMock(async (fn) => {
    if (fn === 'webhook_inbox_claim') {
      const value = first;
      first = false;
      return { data: value, error: null };
    }
    return { data: null, error: null };
  });

  assert.deepEqual(await claimWebhookDelivery(client, 'process-task', 'del-1', null), {
    ok: true,
    duplicate: false,
  });
  assert.deepEqual(await claimWebhookDelivery(client, 'process-task', 'del-1', null), {
    ok: true,
    duplicate: true,
  });
  await markWebhookProcessed(client, 'process-task', 'del-1');

  assert.equal(calls[0].fnName, 'webhook_inbox_claim');
  assert.equal(calls[0].args.p_payload_hash, null);
  assert.equal(calls[2].fnName, 'webhook_inbox_mark_processed');
});

test('audit log wrapper binds this, rejects empty fields, and handles explicit null db', async () => {
  const { client, calls } = createStrictRpcMock(async () => ({ data: 99, error: null }));
  const res = await writeAuditLog(client, {
    actor: 'u-1',
    action: 'credential.deleted',
    entity: 'ai_provider_credentials',
    entityId: 'cred-1',
  });
  assert.deepEqual(res, { success: true, id: 99 });
  assert.equal(calls[0].fnName, 'audit_log_write');
  assert.deepEqual(calls[0].args.p_metadata, {});

  assert.deepEqual(
    await writeAuditLog(client, { actor: 'u-1', action: '', entity: 'e' }),
    { success: false }
  );
  assert.deepEqual(
    await writeAuditLog(null, { actor: 'u-1', action: 'a', entity: 'e' }),
    { success: false }
  );
});

test('isAuthorizedWebhookRequest compares sha256 digests safely', () => {
  const secret = 'super-secret-webhook-value-123456';
  const reqBearer = new Request('https://example.test/hook', {
    headers: { authorization: `Bearer ${secret}` },
  });
  const reqHeader = new Request('https://example.test/hook', {
    headers: { 'x-webhook-secret': secret },
  });
  const reqBad = new Request('https://example.test/hook', {
    headers: { authorization: 'Bearer wrong' },
  });
  const reqEmpty = new Request('https://example.test/hook');

  assert.equal(isAuthorizedWebhookRequest(reqBearer, [secret]), true);
  assert.equal(isAuthorizedWebhookRequest(reqHeader, [secret]), true);
  assert.equal(isAuthorizedWebhookRequest(reqBad, [secret]), false);
  assert.equal(isAuthorizedWebhookRequest(reqEmpty, [secret]), false);
});

test('FallbackProviderClient skips open circuit without consuming maxAttempts and records outcomes', async () => {
  const { client, calls } = createStrictRpcMock(async (fn, args) => {
    if (fn === 'provider_circuit_check') {
      if (args.p_provider_id === 'open-provider') {
        return { data: { allowed: false, state: 'open', failures: 3 }, error: null };
      }
      return { data: { allowed: true, state: 'closed', failures: 0 }, error: null };
    }
    return { data: { state: 'closed', failures: 0 }, error: null };
  });

  let openCalled = false;
  let healthyCalled = false;

  const openProvider = new ProviderClient({
    baseUrl: 'https://open.example/v1',
    apiKey: 'k1',
    model: 'm1',
  });
  openProvider.generateChatCompletion = async () => {
    openCalled = true;
    throw new Error('must not be called when circuit is open');
  };

  const healthyProvider = new ProviderClient({
    baseUrl: 'https://healthy.example/v1',
    apiKey: 'k2',
    model: 'm2',
  });
  healthyProvider.generateChatCompletion = async () => {
    healthyCalled = true;
    return {
      content: 'ok',
      model: 'm2',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    };
  };

  const fallback = new FallbackProviderClient({
    chain: [
      { providerId: 'open-provider', modelId: 'm1', credentialId: 'cred-1', client: openProvider },
      { providerId: 'healthy-provider', modelId: 'm2', credentialId: 'cred-2', client: healthyProvider },
    ],
    policy: {
      enabled: true,
      consent_version: 1,
      consented_provider_ids: ['healthy-provider'],
      max_attempts: 1,
      cooldown_seconds: 60,
    },
    userId: 'u-1',
    task: 'autofill_plan',
    db: client,
  });

  const res = await fallback.generateChatCompletion([{ role: 'user', content: 'hi' }]);
  assert.equal(res.content, 'ok');
  assert.equal(openCalled, false);
  assert.equal(healthyCalled, true);

  const checkCall = calls.find((c) => c.fnName === 'provider_circuit_check' && c.args.p_provider_id === 'open-provider');
  assert.equal(checkCall.args.p_probe_seconds, 10);

  const recordCall = calls.find((c) => c.fnName === 'provider_circuit_record');
  assert.equal(recordCall.args.p_provider_id, 'healthy-provider');
  assert.equal(recordCall.args.p_credential_id, 'cred-2');
  assert.equal(recordCall.args.p_ok, true);

  // Validation (400) errors should not trip provider_circuit_record
  const validationCalls = [];
  const valMock = {
    async rpc(fn, args) {
      validationCalls.push({ fn, args });
      if (fn === 'provider_circuit_check') {
        return { data: { allowed: true, state: 'closed', failures: 0 }, error: null };
      }
      return { data: null, error: null };
    },
  };
  const badClient = new ProviderClient({
    baseUrl: 'https://bad.example/v1',
    apiKey: 'k3',
    model: 'm3',
  });
  badClient.generateChatCompletion = async () => {
    throw new ProviderError('bad request', 400, 'BAD_REQUEST', undefined, 'INVALID_REQUEST');
  };
  const valFallback = new FallbackProviderClient({
    chain: [{ providerId: 'bad-provider', modelId: 'm3', client: badClient }],
    userId: 'u-1',
    task: 'autofill_plan',
    db: valMock,
  });
  await assert.rejects(() => valFallback.generateChatCompletion([{ role: 'user', content: 'hi' }]));
  assert.equal(validationCalls.filter((c) => c.fn === 'provider_circuit_record').length, 0);
});
