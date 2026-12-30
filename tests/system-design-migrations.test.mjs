import assert from 'node:assert/strict';
import test from 'node:test';
import { replayLocalMigrations } from '../scripts/testing/apply-all-migrations.mjs';

const U1 = '11111111-1111-4111-8111-111111111111';
const LEASE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function seedUser(db, id = U1, email = 's@test.dev') {
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [id, email]);
  await db.query(`UPDATE public.profiles SET status = 'active' WHERE id = $1`, [id]);
}

async function seedRunningTask(db, { id, kind = 'resume_extract', attempts = 3, lease = LEASE }) {
  await db.query(
    `INSERT INTO public.background_tasks
       (id, actor_id, kind, payload, idempotency_key, status, attempts, lease_token, lease_until)
     VALUES ($1, $2, $3, '{"k":1}'::jsonb, $4, 'running', $5, $6, now() + interval '5 minutes')`,
    [id, U1, kind, `key-${id}`, attempts, lease]
  );
}

test('system design migrations: circuit breaker, DLQ, outbox, inbox, audit, health snapshot', async (t) => {
  const db = await replayLocalMigrations();
  t.after(() => db.close());
  await seedUser(db);

  // --- 1. AI circuit breaker ------------------------------------------------
  const noRow = await db.query(
    `SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`,
    [U1]
  );
  assert.equal(noRow.rows[0].r.allowed, true);
  assert.equal(noRow.rows[0].r.state, 'closed');

  // Two failures stay closed; the third opens the circuit.
  await db.query(`SELECT public.provider_circuit_record($1, 'openai', NULL, false, 'rate_limit', 60, 3)`, [U1]);
  await db.query(`SELECT public.provider_circuit_record($1, 'openai', NULL, false, 'rate_limit', 60, 3)`, [U1]);
  const second = await db.query(`SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`, [U1]);
  assert.equal(second.rows[0].r.allowed, true, 'degraded provider is still tried');

  const opened = await db.query(
    `SELECT public.provider_circuit_record($1, 'openai', NULL, false, 'rate_limit', 60, 3) AS r`,
    [U1]
  );
  assert.equal(opened.rows[0].r.state, 'open');
  const blocked = await db.query(`SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`, [U1]);
  assert.equal(blocked.rows[0].r.allowed, false);
  assert.equal(blocked.rows[0].r.state, 'open');

  // Cooldown elapsed: exactly one half-open probe is admitted.
  await db.query(
    `UPDATE public.ai_provider_health SET cooldown_until = now() - interval '1 second' WHERE user_id = $1`,
    [U1]
  );
  const probe = await db.query(`SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`, [U1]);
  assert.equal(probe.rows[0].r.allowed, true);
  assert.equal(probe.rows[0].r.state, 'half_open');
  const concurrent = await db.query(`SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`, [U1]);
  assert.equal(concurrent.rows[0].r.allowed, false, 'second concurrent instance is blocked during the probe');

  // Probe succeeds: circuit closes.
  const closed = await db.query(
    `SELECT public.provider_circuit_record($1, 'openai', NULL, true, NULL, 60, 3) AS r`,
    [U1]
  );
  assert.equal(closed.rows[0].r.state, 'closed');
  const afterSuccess = await db.query(`SELECT public.provider_circuit_check($1, 'openai', NULL) AS r`, [U1]);
  assert.equal(afterSuccess.rows[0].r.allowed, true);

  // Scoped by credential: a different credential has independent state.
  const otherCred = await db.query(
    `SELECT public.provider_circuit_check($1, 'openai', '99999999-9999-4999-8999-999999999999') AS r`,
    [U1]
  );
  assert.equal(otherCred.rows[0].r.allowed, true);

  // --- 2. Dead letters ------------------------------------------------------
  const T1 = '12121212-1212-4121-8121-121212121212';
  await seedRunningTask(db, { id: T1, attempts: 3 });
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'boom', false)`, [T1, LEASE]);

  const dlq = await db.query(`SELECT task_id, kind, attempts, error, replayed_at FROM public.task_dead_letters WHERE task_id = $1`, [T1]);
  assert.equal(dlq.rows.length, 1);
  assert.equal(dlq.rows[0].error, 'boom');
  assert.equal(dlq.rows[0].replayed_at, null);

  const replayed = await db.query(`SELECT public.replay_dead_letter($1) AS ok`, [T1]);
  assert.equal(replayed.rows[0].ok, true);
  const task = await db.query(`SELECT status, attempts, error FROM public.background_tasks WHERE id = $1`, [T1]);
  assert.equal(task.rows[0].status, 'queued');
  assert.equal(task.rows[0].attempts, 0);
  assert.equal(task.rows[0].error, null);
  const dlqAfter = await db.query(`SELECT replayed_at FROM public.task_dead_letters WHERE task_id = $1`, [T1]);
  assert.ok(dlqAfter.rows[0].replayed_at, 'replay stamps replayed_at');

  const missing = await db.query(`SELECT public.replay_dead_letter($1) AS ok`, ['13131313-1313-4131-8131-131313131313']);
  assert.equal(missing.rows[0].ok, false);

  // Transient failure below the limit does not write a dead letter.
  const T2 = '14141414-1414-4141-8141-141414141414';
  await seedRunningTask(db, { id: T2, attempts: 1 });
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'slow', true)`, [T2, LEASE]);
  const t2 = await db.query(`SELECT status FROM public.background_tasks WHERE id = $1`, [T2]);
  assert.equal(t2.rows[0].status, 'queued');
  const dlq2 = await db.query(`SELECT count(*)::int AS n FROM public.task_dead_letters WHERE task_id = $1`, [T2]);
  assert.equal(dlq2.rows[0].n, 0);

  // Stuck-lease recovery writes a dead letter for attempts >= 3.
  const T3 = '15151515-1515-4151-8151-151515151515';
  await seedRunningTask(db, { id: T3, attempts: 3 });
  await db.query(`UPDATE public.background_tasks SET lease_until = now() - interval '1 minute' WHERE id = $1`, [T3]);
  await db.query(`UPDATE app_private.worker_settings SET enabled = true WHERE id = true`);
  await db.query(`SELECT public.cron_recover_stuck_background_tasks()`);
  const dlq3 = await db.query(`SELECT task_id FROM public.task_dead_letters WHERE task_id = $1`, [T3]);
  assert.equal(dlq3.rows.length, 1);

  // --- 3. Outbox ------------------------------------------------------------
  const env = await db.query(`SELECT public.outbox_enqueue('application.submitted', '{"job":1}'::jsonb) AS id`);
  const outboxId = Number(env.rows[0].id);
  assert.ok(Number.isInteger(outboxId) && outboxId > 0);

  const claim1 = await db.query(`SELECT id, status, attempts FROM public.outbox_claim_batch(10)`);
  assert.equal(claim1.rows.length, 1);
  assert.equal(claim1.rows[0].status, 'processing');
  assert.equal(claim1.rows[0].attempts, 1);

  const claim2 = await db.query(`SELECT id FROM public.outbox_claim_batch(10)`);
  assert.equal(claim2.rows.length, 0, 'leased row is not claimed twice');

  // Expired lease is reclaimable and increments attempts.
  await db.query(`UPDATE public.outbox_events SET lease_until = now() - interval '1 minute' WHERE id = $1`, [outboxId]);
  const claim3 = await db.query(`SELECT id, attempts, lease_token FROM public.outbox_claim_batch(10)`);
  assert.equal(claim3.rows.length, 1);
  assert.equal(claim3.rows[0].attempts, 2);

  // Failure re-pends with future available_at and records the error.
  await db.query(`SELECT public.outbox_complete($1, false, 'downstream 500', $2)`, [outboxId, claim3.rows[0].lease_token]);
  const failed = await db.query(`SELECT status, available_at > now() AS later, last_error FROM public.outbox_events WHERE id = $1`, [outboxId]);
  assert.equal(failed.rows[0].status, 'pending');
  assert.equal(failed.rows[0].later, true);
  assert.equal(failed.rows[0].last_error, 'downstream 500');

  // Success marks done with published_at.
  await db.query(`UPDATE public.outbox_events SET available_at = now() - interval '1 second' WHERE id = $1`, [outboxId]);
  const claim4 = await db.query(`SELECT id, lease_token FROM public.outbox_claim_batch(10)`);
  assert.equal(claim4.rows.length, 1);
  await db.query(`SELECT public.outbox_complete($1, true, NULL, $2)`, [outboxId, claim4.rows[0].lease_token]);
  const done = await db.query(`SELECT status, published_at FROM public.outbox_events WHERE id = $1`, [outboxId]);
  assert.equal(done.rows[0].status, 'done');
  assert.ok(done.rows[0].published_at);

  // Fifth failure (attempts already incremented to 5 by the claim) marks failed permanently.
  const env2 = await db.query(`SELECT public.outbox_enqueue('test.event', '{}'::jsonb) AS id`);
  const id2 = Number(env2.rows[0].id);
  await db.query(`UPDATE public.outbox_events SET attempts = 4 WHERE id = $1`, [id2]);
  const claim5 = await db.query(`SELECT id, attempts, lease_token FROM public.outbox_claim_batch(10)`);
  assert.equal(claim5.rows.length, 1);
  assert.equal(claim5.rows[0].attempts, 5);
  await db.query(`SELECT public.outbox_complete($1, false, 'still down', $2)`, [id2, claim5.rows[0].lease_token]);
  const dead = await db.query(`SELECT status FROM public.outbox_events WHERE id = $1`, [id2]);
  assert.equal(dead.rows[0].status, 'failed');

  // Empty event_type is rejected.
  await assert.rejects(() => db.query(`SELECT public.outbox_enqueue('  ', '{}'::jsonb)`));

  // --- 4. Webhook inbox -----------------------------------------------------
  const first = await db.query(`SELECT public.webhook_inbox_claim('stripe', 'evt_1', 'hash') AS ok`);
  assert.equal(first.rows[0].ok, true);
  const replay = await db.query(`SELECT public.webhook_inbox_claim('stripe', 'evt_1', 'hash') AS ok`);
  assert.equal(replay.rows[0].ok, false, 'duplicate delivery id is rejected');
  const otherSource = await db.query(`SELECT public.webhook_inbox_claim('shopify', 'evt_1', 'hash') AS ok`);
  assert.equal(otherSource.rows[0].ok, true, 'same delivery id from another source is independent');

  await db.query(`SELECT public.webhook_inbox_mark_processed('stripe', 'evt_1')`);
  const processed = await db.query(`SELECT processed_at FROM public.webhook_inbox WHERE source = 'stripe' AND delivery_id = 'evt_1'`);
  assert.ok(processed.rows[0].processed_at);

  await db.query(`UPDATE public.webhook_inbox SET received_at = now() - interval '30 days' WHERE source = 'stripe'`);
  const purged = await db.query(`SELECT public.webhook_inbox_purge(7) AS n`);
  assert.equal(purged.rows[0].n, 1);
  const left = await db.query(`SELECT count(*)::int AS n FROM public.webhook_inbox WHERE source = 'stripe'`);
  assert.equal(left.rows[0].n, 0);

  // --- 5. Audit log ---------------------------------------------------------
  const audit = await db.query(
    `SELECT public.audit_log_write($1, 'credential.created', 'ai_provider_credentials', 'cred-1', '{"provider":"openai"}'::jsonb) AS id`,
    [U1]
  );
  assert.ok(Number(audit.rows[0].id) > 0);
  const auditRow = await db.query(
    `SELECT actor_profile_id, action, entity, entity_id, metadata FROM public.audit_log WHERE id = $1`,
    [Number(audit.rows[0].id)]
  );
  assert.equal(auditRow.rows[0].actor_profile_id, U1);
  assert.deepEqual(auditRow.rows[0].metadata, { provider: 'openai' });
  await assert.rejects(() => db.query(`SELECT public.audit_log_write($1, '', 'entity', NULL, '{}'::jsonb)`, [U1]));

  // --- 6. Health snapshot ---------------------------------------------------
  const snap = await db.query(`SELECT public.health_snapshot() AS s`);
  const s = snap.rows[0].s;
  assert.ok(s.checked_at);
  assert.ok(s.background_tasks && typeof s.background_tasks === 'object');
  assert.equal(typeof s.stale_leases, 'number');
  assert.equal(s.stale_leases, 0, 'cron recovery cleared the stale running lease');
  assert.equal(s.dead_letters, 1, 'only the unreplayed dead task counts (replayed T1 is excluded)');
  assert.equal(typeof s.outbox, 'object');
  assert.equal(s.outbox.failed, 1);
  assert.equal(typeof s.request_cache_rows, 'number');
  assert.equal(typeof s.rate_limit_rows, 'number');
  assert.ok(Array.isArray(s.cron));
});

test('slice 0B: circuit breaker recovery, outbox fencing, DLQ pagination/replay, audit immutability & grants', async (t) => {
  const db = await replayLocalMigrations();
  t.after(() => db.close());

  const U2 = '22222222-2222-4222-8222-222222222222';
  await seedUser(db, U1, 'u1@test.dev');
  await seedUser(db, U2, 'u2@test.dev');

  // --- 1. Circuit breaker: crashed HALF_OPEN probe MUST recover -------------
  await db.query(`SELECT public.provider_circuit_record($1, 'anthropic', NULL, false, 'timeout', 60, 2)`, [U1]);
  await db.query(`SELECT public.provider_circuit_record($1, 'anthropic', NULL, false, 'timeout', 60, 2)`, [U1]);

  // Move cooldown into the past and acquire half-open probe
  await db.query(
    `UPDATE public.ai_provider_health SET cooldown_until = now() - interval '1 second' WHERE user_id = $1 AND provider_id = 'anthropic'`,
    [U1]
  );
  const probe1 = await db.query(`SELECT public.provider_circuit_check($1, 'anthropic', NULL, 5) AS r`, [U1]);
  assert.equal(probe1.rows[0].r.allowed, true);
  assert.equal(probe1.rows[0].r.state, 'half_open');

  // Active probe blocks a second concurrent caller
  const probeBlocked = await db.query(`SELECT public.provider_circuit_check($1, 'anthropic', NULL, 5) AS r`, [U1]);
  assert.equal(probeBlocked.rows[0].r.allowed, false);
  assert.equal(probeBlocked.rows[0].r.state, 'open');

  // Simulate crashed probe: probe lease expired while half_open is STILL true
  await db.query(
    `UPDATE public.ai_provider_health SET cooldown_until = now() - interval '1 second' WHERE user_id = $1 AND provider_id = 'anthropic'`,
    [U1]
  );
  const probe2 = await db.query(`SELECT public.provider_circuit_check($1, 'anthropic', NULL, 5) AS r`, [U1]);
  assert.equal(probe2.rows[0].r.allowed, true, 'expired half-open probe lease must allow a new probe');
  assert.equal(probe2.rows[0].r.state, 'half_open');

  // Failed half-open probe MUST immediately re-open cooldown even with high threshold
  const probeFailed = await db.query(
    `SELECT public.provider_circuit_record($1, 'anthropic', NULL, false, 'server_error', 60, 10) AS r`,
    [U1]
  );
  assert.equal(probeFailed.rows[0].r.state, 'open', 'failed half-open probe must re-open circuit');
  const blockedAgain = await db.query(`SELECT public.provider_circuit_check($1, 'anthropic', NULL, 5) AS r`, [U1]);
  assert.equal(blockedAgain.rows[0].r.allowed, false);

  // Cooldown is bounded to 3600s max
  await db.query(
    `SELECT public.provider_circuit_record($1, 'groq', NULL, false, 'rate_limit', 999999, 1)`,
    [U1]
  );
  const groqRow = await db.query(
    `SELECT EXTRACT(EPOCH FROM (cooldown_until - now())) AS secs FROM public.ai_provider_health WHERE user_id = $1 AND provider_id = 'groq'`,
    [U1]
  );
  assert.ok(Number(groqRow.rows[0].secs) <= 3605, 'circuit cooldown must be bounded');

  // --- 2. Outbox: bounded attempts, lease-token fencing, safe acks ----------
  const enq = await db.query(`SELECT public.outbox_enqueue('application.submitted', '{"n":1}'::jsonb) AS id`);
  const ob1 = Number(enq.rows[0].id);

  const c1 = await db.query(`SELECT id, attempts, lease_token FROM public.outbox_claim_batch(10, 60)`);
  assert.equal(c1.rows.length, 1);
  assert.ok(c1.rows[0].lease_token, 'outbox_claim_batch must mint a non-null lease_token');
  const token1 = c1.rows[0].lease_token;

  // Missing or wrong lease_token must be rejected (fencing)
  const ackNull = await db.query(`SELECT public.outbox_complete($1, true, NULL, NULL) AS ok`, [ob1]);
  assert.equal(ackNull.rows[0].ok, false, 'outbox_complete must reject null lease_token');
  const ackWrong = await db.query(
    `SELECT public.outbox_complete($1, true, NULL, 'ffffffff-ffff-4fff-8fff-ffffffffffff') AS ok`,
    [ob1]
  );
  assert.equal(ackWrong.rows[0].ok, false, 'outbox_complete must reject mismatched lease_token');

  // Expired lease gets new token; stale worker token cannot overwrite it
  await db.query(`UPDATE public.outbox_events SET lease_until = now() - interval '1 second' WHERE id = $1`, [ob1]);
  const c2 = await db.query(`SELECT id, attempts, lease_token FROM public.outbox_claim_batch(10, 60)`);
  assert.equal(c2.rows.length, 1);
  assert.equal(c2.rows[0].attempts, 2);
  const token2 = c2.rows[0].lease_token;
  assert.notEqual(token2, token1, 'reclaimed lease must rotate lease_token');

  const staleAck = await db.query(`SELECT public.outbox_complete($1, true, NULL, $2) AS ok`, [ob1, token1]);
  assert.equal(staleAck.rows[0].ok, false, 'stale worker token must be fenced');

  // Transient failure with valid token re-pends with bounded jittered backoff [1, 300]s
  const failAck = await db.query(`SELECT public.outbox_complete($1, false, 'boom', $2) AS ok`, [ob1, token2]);
  assert.equal(failAck.rows[0].ok, true);
  const ob1AfterFail = await db.query(
    `SELECT status, lease_token, lease_until, EXTRACT(EPOCH FROM (available_at - now())) AS delay_s FROM public.outbox_events WHERE id = $1`,
    [ob1]
  );
  assert.equal(ob1AfterFail.rows[0].status, 'pending');
  assert.equal(ob1AfterFail.rows[0].lease_token, null);
  assert.equal(ob1AfterFail.rows[0].lease_until, null);
  const delayS = Number(ob1AfterFail.rows[0].delay_s);
  assert.ok(delayS >= 0 && delayS <= 305, `outbox backoff out of bounds: ${delayS}`);

  // Poison event with expired processing lease at attempts >= 5 MUST transition to failed (no infinite loop)
  const poisonEnq = await db.query(`SELECT public.outbox_enqueue('poison.event', '{}'::jsonb) AS id`);
  const poisonId = Number(poisonEnq.rows[0].id);
  await db.query(
    `UPDATE public.outbox_events SET status = 'processing', attempts = 5, lease_token = gen_random_uuid(), lease_until = now() - interval '1 minute' WHERE id = $1`,
    [poisonId]
  );
  const reclaimPoison = await db.query(`SELECT id FROM public.outbox_claim_batch(10, 60) WHERE id = $1`, [poisonId]);
  assert.equal(reclaimPoison.rows.length, 0, 'poison event at max attempts must not be reclaimed');
  const poisonState = await db.query(`SELECT status, lease_token FROM public.outbox_events WHERE id = $1`, [poisonId]);
  assert.equal(poisonState.rows[0].status, 'failed');
  assert.equal(poisonState.rows[0].lease_token, null);

  // Double ack on completed row returns false
  await db.query(`UPDATE public.outbox_events SET available_at = now() - interval '1 second' WHERE id = $1`, [ob1]);
  const c3 = await db.query(`SELECT id, lease_token FROM public.outbox_claim_batch(10, 60)`);
  assert.equal(c3.rows.length, 1);
  const okAck = await db.query(`SELECT public.outbox_complete($1, true, NULL, $2) AS ok`, [ob1, c3.rows[0].lease_token]);
  assert.equal(okAck.rows[0].ok, true);
  const dupAck = await db.query(`SELECT public.outbox_complete($1, true, NULL, $2) AS ok`, [ob1, c3.rows[0].lease_token]);
  assert.equal(dupAck.rows[0].ok, false);

  // --- 3. Dead letters: list_dead_letters pagination & atomic replay --------
  const D1 = '31313131-3131-4131-8131-313131313131';
  const D2 = '32323232-3232-4232-8232-323232323232';
  const D3 = '33333333-3333-4333-8333-333333333333';
  await seedRunningTask(db, { id: D1, attempts: 3 });
  await seedRunningTask(db, { id: D2, attempts: 3 });
  await seedRunningTask(db, { id: D3, attempts: 3 });
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'err1', false)`, [D1, LEASE]);
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'err2', false)`, [D2, LEASE]);
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'err3', false)`, [D3, LEASE]);
  // Give identical timestamps to test deterministic tie-break on id DESC
  await db.query(`UPDATE public.task_dead_letters SET failed_at = '2026-12-29T10:00:00Z' WHERE task_id = ANY($1::uuid[])`, [[D1, D2, D3]]);

  const page1 = await db.query(`SELECT * FROM public.list_dead_letters(2, NULL, NULL, false)`);
  assert.equal(page1.rows.length, 2);
  const last = page1.rows[1];
  const page2 = await db.query(`SELECT * FROM public.list_dead_letters(2, $1, $2, false)`, [last.failed_at, last.id]);
  assert.equal(page2.rows.length, 1);
  const seen = new Set([...page1.rows.map((r) => r.task_id), ...page2.rows.map((r) => r.task_id)]);
  assert.equal(seen.size, 3, 'keyset pagination must return all 3 distinct dead letters');

  // Replay succeeds once, second concurrent/duplicate replay returns false
  const r1 = await db.query(`SELECT public.replay_dead_letter($1) AS ok`, [D1]);
  assert.equal(r1.rows[0].ok, true);
  const r2 = await db.query(`SELECT public.replay_dead_letter($1) AS ok`, [D1]);
  assert.equal(r2.rows[0].ok, false, 'already-replayed dead letter must not replay twice');

  // Unreplayed filter excludes D1
  const unreplayed = await db.query(`SELECT task_id FROM public.list_dead_letters(50, NULL, NULL, true)`);
  assert.equal(unreplayed.rows.some((r) => r.task_id === D1), false);
  assert.equal(unreplayed.rows.length, 2);

  // If task is no longer failed (e.g. manually requeued/running), replay refuses
  await db.query(`UPDATE public.background_tasks SET status = 'running' WHERE id = $1`, [D2]);
  const rRunning = await db.query(`SELECT public.replay_dead_letter($1) AS ok`, [D2]);
  assert.equal(rRunning.rows[0].ok, false, 'replay must refuse non-failed tasks');

  // finish_task transient backoff is bounded in [1, 300]s with future available_at
  const D5 = '35353535-3535-4535-8535-353535353535';
  await seedRunningTask(db, { id: D5, attempts: 1 });
  await db.query(`SELECT public.finish_task($1, $2, NULL, 'transient 503', true)`, [D5, LEASE]);
  const d5Row = await db.query(
    `SELECT status, EXTRACT(EPOCH FROM (available_at - now())) AS delay_s FROM public.background_tasks WHERE id = $1`,
    [D5]
  );
  assert.equal(d5Row.rows[0].status, 'queued');
  assert.ok(Number(d5Row.rows[0].delay_s) >= 1 && Number(d5Row.rows[0].delay_s) <= 305);

  // cron_recover_stuck_background_tasks bumps updated_at on stuck queued rows
  const D6 = '36363636-3636-4636-8636-363636363636';
  await db.query(
    `INSERT INTO public.background_tasks (id, actor_id, kind, payload, idempotency_key, status, attempts, available_at, updated_at)
     VALUES ($1, $2, 'resume_extract', '{}'::jsonb, 'key-d6', 'queued', 0, now() - interval '10 minutes', now() - interval '10 minutes')`,
    [D6, U1]
  );
  await db.query(`UPDATE app_private.worker_settings SET enabled = true WHERE id = true`);
  await db.query(`SELECT public.cron_recover_stuck_background_tasks()`);
  const d6Row = await db.query(
    `SELECT updated_at > now() - interval '1 minute' AS bumped FROM public.background_tasks WHERE id = $1`,
    [D6]
  );
  assert.equal(d6Row.rows[0].bumped, true, 'cron recovery must bump updated_at on re-dispatched queued tasks');

  // outbox_dispatch_pending preserves query strings when rewriting /process-task
  const dispatchDef = await db.query(`SELECT pg_get_functiondef('public.outbox_dispatch_pending()'::regprocedure) AS def`);
  assert.ok(
    dispatchDef.rows[0].def.includes('/outbox-drain\\1'),
    'outbox_dispatch_pending must preserve query string on URL rewrite'
  );

  // claim_task records dead letter when failing expired-lease task at attempts >= 3
  const D4 = '34343434-3434-4434-8434-343434343434';
  await seedRunningTask(db, { id: D4, attempts: 3 });
  await db.query(`UPDATE public.background_tasks SET lease_until = now() - interval '1 minute' WHERE id = $1`, [D4]);
  await db.query(`SELECT public.claim_task($1)`, ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  const d4Dlq = await db.query(`SELECT task_id FROM public.task_dead_letters WHERE task_id = $1`, [D4]);
  assert.equal(d4Dlq.rows.length, 1, 'claim_task must write dead letter for exhausted expired lease');

  // --- 4. Audit consolidation & immutability --------------------------------
  const legacyEvt = await db.query(
    `INSERT INTO public.audit_events (actor_id, action, subject_id, metadata) VALUES ($1, 'legacy_action', $2, '{"src":"baseline"}'::jsonb) RETURNING id`,
    [U1, D1]
  );
  const mirrored = await db.query(
    `SELECT actor_profile_id, action, entity, entity_id, metadata, source_event_id FROM public.audit_log WHERE source_event_id = $1`,
    [legacyEvt.rows[0].id]
  );
  assert.equal(mirrored.rows.length, 1, 'audit_events inserts must mirror into canonical audit_log');
  assert.equal(mirrored.rows[0].actor_profile_id, U1);
  assert.equal(mirrored.rows[0].action, 'legacy_action');
  assert.equal(mirrored.rows[0].entity_id, D1);

  const directAudit = await db.query(
    `SELECT public.audit_log_write($1, 'credential.saved', 'ai_provider_credentials', 'openai', '{"ok":true}'::jsonb) AS id`,
    [U1]
  );
  const directAuditId = Number(directAudit.rows[0].id);
  await assert.rejects(
    () => db.query(`UPDATE public.audit_log SET action = 'tampered' WHERE id = $1`, [directAuditId]),
    /append-only|immutable/i
  );
  await assert.rejects(
    () => db.query(`DELETE FROM public.audit_log WHERE id = $1`, [directAuditId]),
    /append-only|immutable/i
  );
  await assert.rejects(
    () => db.query(`SELECT public.audit_log_write($1, 'bad', 'entity', '1', '["not-an-object"]'::jsonb)`, [U1])
  );

  // --- 5. Security: grants, search_path & RLS isolation ---------------------
  const privilegedFns = [
    'provider_circuit_check(uuid, text, uuid, integer)',
    'provider_circuit_record(uuid, text, uuid, boolean, text, integer, integer)',
    'list_dead_letters(integer, timestamptz, uuid, boolean)',
    'replay_dead_letter(uuid)',
    'claim_task(uuid)',
    'claim_specific_task(uuid, uuid)',
    'finish_task(uuid, uuid, jsonb, text, boolean)',
    'cron_recover_stuck_background_tasks()',
    'outbox_enqueue(text, jsonb)',
    'outbox_claim_batch(integer, integer)',
    'outbox_complete(bigint, boolean, text, uuid)',
    'outbox_dispatch_pending()',
    'webhook_inbox_claim(text, text, text)',
    'webhook_inbox_mark_processed(text, text)',
    'webhook_inbox_purge(integer)',
    'audit_log_write(uuid, text, text, text, jsonb)',
    'health_snapshot()',
  ];
  for (const sig of privilegedFns) {
    const fq = `public.${sig}`;
    const priv = await db.query(
      `SELECT
         has_function_privilege('anon', $1, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', $1, 'EXECUTE') AS svc_exec,
         p.proconfig
       FROM pg_proc p
       WHERE p.oid = to_regprocedure($1)`,
      [fq]
    );
    assert.equal(priv.rows.length, 1, `missing function ${fq}`);
    assert.equal(priv.rows[0].anon_exec, false, `anon must not execute ${fq}`);
    assert.equal(priv.rows[0].auth_exec, false, `authenticated must not execute ${fq}`);
    assert.equal(priv.rows[0].svc_exec, true, `service_role must execute ${fq}`);
    assert.ok(
      Array.isArray(priv.rows[0].proconfig) && priv.rows[0].proconfig.some((c) => c.startsWith('search_path=')),
      `missing explicit search_path on ${fq}`
    );
  }

  // Table privilege checks on audit_events and audit_log
  const tablePrivs = await db.query(`
    SELECT
      has_table_privilege('anon', 'public.audit_events', 'INSERT') AS anon_ae_ins,
      has_table_privilege('anon', 'public.audit_events', 'TRUNCATE') AS anon_ae_trunc,
      has_table_privilege('authenticated', 'public.audit_events', 'DELETE') AS auth_ae_del,
      has_table_privilege('authenticated', 'public.audit_events', 'TRUNCATE') AS auth_ae_trunc,
      has_table_privilege('service_role', 'public.audit_log', 'UPDATE') AS svc_al_upd,
      has_table_privilege('service_role', 'public.audit_log', 'DELETE') AS svc_al_del,
      has_table_privilege('service_role', 'public.audit_log', 'TRUNCATE') AS svc_al_trunc
  `);
  const tp = tablePrivs.rows[0];
  assert.equal(tp.anon_ae_ins, false);
  assert.equal(tp.anon_ae_trunc, false);
  assert.equal(tp.auth_ae_del, false);
  assert.equal(tp.auth_ae_trunc, false);
  assert.equal(tp.svc_al_upd, false);
  assert.equal(tp.svc_al_del, false);
  assert.equal(tp.svc_al_trunc, false);

  // RLS isolation: authenticated User B cannot see User A's audit_log or dead letters
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${U2}', true);`);
  try {
    const u2Audit = await db.query(`SELECT id FROM public.audit_log WHERE actor_profile_id = $1`, [U1]);
    assert.equal(u2Audit.rows.length, 0, 'User B must not read User A audit_log rows');
    const u2Dlq = await db.query(`SELECT id FROM public.task_dead_letters WHERE actor_id = $1`, [U1]);
    assert.equal(u2Dlq.rows.length, 0, 'User B must not read User A dead letters');
  } finally {
    await db.exec(`ROLLBACK;`);
  }

  // Positive RLS check: authenticated User A CAN see their own audit_log and dead letters
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${U1}', true);`);
  try {
    const u1Audit = await db.query(`SELECT id FROM public.audit_log WHERE actor_profile_id = $1`, [U1]);
    assert.equal(u1Audit.rows.length, 2, 'User A must read their own audit_log rows');
    const u1Dlq = await db.query(`SELECT id FROM public.task_dead_letters WHERE actor_id = $1`, [U1]);
    assert.ok(u1Dlq.rows.length >= 1, 'User A must read their own dead letters');
  } finally {
    await db.exec(`ROLLBACK;`);
  }
});
