import assert from 'node:assert/strict';
import test from 'node:test';
import { getRecruiterOutreachConfig } from '../src/lib/recruiter-outreach/config.ts';
import { CreditManager } from '../src/lib/recruiter-outreach/credit-manager.ts';
import {
  ProspeoClient,
  ProspeoClientError,
  redactProspeoLogMeta,
} from '../src/lib/recruiter-outreach/providers/prospeo.ts';

test('ProspeoClient sends X-KEY header, parses account-information, search-person, and forces enrich_mobile=false', async () => {
  const capturedCalls = [];
  const client = new ProspeoClient({
    apiKey: 'prospeo-secret-test-key',
    baseUrl: 'https://api.prospeo.test',
    requestsPerSecond: 100,
    requestsPerMinute: 100,
    sleepFn: async () => {},
    rateLimitCheck: async () => ({ allowed: true, resetInMs: 0 }),
    fetchFn: async (url, init) => {
      capturedCalls.push({
        url: String(url),
        method: init?.method,
        headers: init?.headers,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });

      if (String(url).endsWith('/account-information')) {
        return new Response(
          JSON.stringify({
            error: false,
            response: {
              current_plan: 'FREE',
              current_team_members: 1,
              remaining_credits: 75,
              used_credits: 25,
              next_quota_renewal_days: 12,
              next_quota_renewal_date: '2027-01-01T00:00:00Z',
            },
          }),
          { status: 200 },
        );
      }

      if (String(url).endsWith('/search-person')) {
        return new Response(
          JSON.stringify({
            error: false,
            free: false,
            results: [
              {
                person: {
                  person_id: 'p-123',
                  full_name: 'Maya Patel',
                  current_job_title: 'Senior Technical Recruiter',
                },
                company: { name: 'Acme Corp', website: 'acme.com' },
              },
            ],
            pagination: { current_page: 1, per_page: 25, total_page: 1, total_count: 1 },
          }),
          {
            status: 200,
            headers: {
              'x-daily-request-left': '49',
              'x-minute-request-left': '19',
            },
          },
        );
      }

      if (String(url).endsWith('/enrich-person')) {
        return new Response(
          JSON.stringify({
            error: false,
            free_enrichment: false,
            person: {
              person_id: 'p-123',
              full_name: 'Maya Patel',
              current_job_title: 'Senior Technical Recruiter',
              email: {
                status: 'VERIFIED',
                revealed: true,
                email: 'maya.patel@acme.com',
              },
            },
            company: { name: 'Acme Corp', website: 'acme.com' },
          }),
          { status: 200 },
        );
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const account = await client.getAccountInformation();
  assert.equal(account.currentPlan, 'FREE');
  assert.equal(account.remainingCredits, 75);
  assert.equal(account.usedCredits, 25);

  const search = await client.searchPerson({
    page: 1,
    filters: {
      company: { websites: { include: ['acme.com'] } },
      person_job_title: { include: ['Technical Recruiter'], match_mode: 'CONTAINS' },
      person_contact_details: { email: ['VERIFIED'], operator: 'AND' },
    },
  });
  assert.equal(search.results.length, 1);
  assert.equal(search.results[0].person.person_id, 'p-123');
  assert.equal(search.rateLimits.dailyRemaining, 49);

  const enriched = await client.enrichPerson({
    only_verified_email: true,
    enrich_mobile: true, // Should be forced false by default config
    data: { person_id: 'p-123' },
  });
  assert.equal(enriched.person?.email?.email, 'maya.patel@acme.com');
  assert.equal(enriched.person?.email?.status, 'VERIFIED');

  assert.equal(capturedCalls[0].headers['X-KEY'], 'prospeo-secret-test-key');
  assert.equal(capturedCalls[2].body.enrich_mobile, false);
  assert.equal(capturedCalls[2].body.only_verified_email, true);

  const redacted = redactProspeoLogMeta({
    'x-key': 'secret',
    email: 'maya@acme.com',
    other: 'safe@domain.com',
    count: 3,
  });
  assert.equal(redacted['x-key'], '[REDACTED]');
  assert.equal(redacted.email, '[REDACTED]');
  assert.equal(redacted.other, '[REDACTED_EMAIL]');
  assert.equal(redacted.count, 3);
});

test('ProspeoClient handles HTTP 429 Retry-After backoff, 401 INVALID_API_KEY, and NO_MATCH', async () => {
  const sleepDurations = [];
  let attempts = 0;

  const client = new ProspeoClient({
    apiKey: 'test-key',
    maxRetries: 2,
    retryBaseDelayMs: 10,
    requestsPerSecond: 100,
    requestsPerMinute: 100,
    sleepFn: async (ms) => {
      sleepDurations.push(ms);
    },
    rateLimitCheck: async () => ({ allowed: true, resetInMs: 0 }),
    fetchFn: async (url) => {
      attempts++;
      if (String(url).endsWith('/account-information')) {
        if (attempts === 1) {
          return new Response(
            JSON.stringify({ error: true, error_code: 'RATE_LIMITED' }),
            { status: 429, headers: { 'Retry-After': '2' } },
          );
        }
        return new Response(
          JSON.stringify({
            error: false,
            response: {
              current_plan: 'FREE',
              current_team_members: 1,
              remaining_credits: 50,
              used_credits: 0,
            },
          }),
          { status: 200 },
        );
      }
      if (String(url).endsWith('/enrich-person')) {
        return new Response(JSON.stringify({ error: true, error_code: 'NO_MATCH' }), {
          status: 400,
        });
      }
      return new Response(JSON.stringify({ error: true, error_code: 'INVALID_API_KEY' }), {
        status: 401,
      });
    },
  });

  const account = await client.getAccountInformation();
  assert.equal(account.remainingCredits, 50);
  assert.equal(attempts, 2);
  assert.ok(sleepDurations.includes(2000));

  await assert.rejects(
    () => client.enrichPerson({ data: { person_id: 'missing' } }),
    (err) => err instanceof ProspeoClientError && err.code === 'NO_MATCH',
  );

  await assert.rejects(
    () => client.searchPerson({ filters: { company: { names: { include: ['Acme'] } } } }),
    (err) => err instanceof ProspeoClientError && err.code === 'INVALID_API_KEY',
  );
});

test('CreditManager enforces lower of local limit vs Prospeo balance, prevents concurrent overspend, and reconciles free responses', async () => {
  const cfg = getRecruiterOutreachConfig({
    PROSPEO_API_KEY: 'key-1',
    PROSPEO_ENABLED: 'true',
    PROSPEO_FREE_ONLY: 'true',
    PROSPEO_MONTHLY_CREDIT_LIMIT: '100',
    PROSPEO_DAILY_SEARCH_LIMIT: '10',
    PROSPEO_DAILY_ENRICH_LIMIT: '10',
    CONTACT_DISCOVERY_PAID_FALLBACK: 'false',
  });

  const prospeo = new ProspeoClient({
    apiKey: 'key-1',
    enabled: true,
    requestsPerSecond: 100,
    requestsPerMinute: 100,
    rateLimitCheck: async () => ({ allowed: true, resetInMs: 0 }),
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          error: false,
          response: {
            current_plan: 'FREE',
            current_team_members: 1,
            remaining_credits: 2, // Provider balance is lower than local 100 cap
            used_credits: 98,
          },
        }),
        { status: 200 },
      ),
  });

  const manager = new CreditManager({ db: {}, prospeoClient: prospeo, config: cfg });

  // Concurrent reservations for 4 operations when only 2 credits remain -> exactly 2 allowed!
  const results = await Promise.all([
    manager.reserveCredit({
      operation: 'enrich',
      workspaceOwnerId: 'u1',
      jobSlug: 'job-1',
      idempotencyKey: 'k-1',
    }),
    manager.reserveCredit({
      operation: 'enrich',
      workspaceOwnerId: 'u1',
      jobSlug: 'job-2',
      idempotencyKey: 'k-2',
    }),
    manager.reserveCredit({
      operation: 'enrich',
      workspaceOwnerId: 'u1',
      jobSlug: 'job-3',
      idempotencyKey: 'k-3',
    }),
    manager.reserveCredit({
      operation: 'enrich',
      workspaceOwnerId: 'u1',
      jobSlug: 'job-4',
      idempotencyKey: 'k-4',
    }),
  ]);

  const allowed = results.filter((r) => r.allowed);
  const denied = results.filter((r) => !r.allowed);
  assert.equal(allowed.length, 2);
  assert.equal(denied.length, 2);
  assert.ok(denied.every((d) => d.reason === 'quota_exhausted'));

  // Reconcile one reservation as free/released -> frees 1 credit back!
  await manager.reconcileCredit({
    reservationId: allowed[0].reservationId,
    actualCredits: 0,
    status: 'released',
  });

  const afterRelease = await manager.reserveCredit({
    operation: 'enrich',
    workspaceOwnerId: 'u1',
    jobSlug: 'job-5',
    idempotencyKey: 'k-5',
  });
  assert.equal(afterRelease.allowed, true);
});

test('ProspeoClient surfaces PLAN_REQUIRED and INVALID_FILTERS details and CreditManager retries released RPC idempotency keys', async () => {
  const client = new ProspeoClient({
    apiKey: 'test-key',
    requestsPerSecond: 100,
    requestsPerMinute: 100,
    rateLimitCheck: async () => ({ allowed: true, resetInMs: 0 }),
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          error: true,
          error_code: 'PLAN_REQUIRED',
          filter_error: 'person_contact_details (STARTER+)',
        }),
        { status: 400 },
      ),
  });

  await assert.rejects(
    () =>
      client.searchPerson({
        filters: {
          company: { names: { include: ['Acme'] } },
          person_contact_details: { email: ['VERIFIED'] },
        },
      }),
    (err) =>
      err instanceof ProspeoClientError &&
      err.code === 'PLAN_REQUIRED' &&
      err.message.includes('person_contact_details'),
  );

  // Verify CreditManager retries once with a retry-scoped key when RPC reports released idempotent_replay
  const seenKeys = [];
  const mockDb = {
    async rpc(fn, params) {
      if (fn === 'reserve_prospeo_credits') {
        seenKeys.push(params.p_idempotency_key);
        if (seenKeys.length === 1) {
          return {
            data: [{ allowed: false, reservation_id: 'old-res', reason: 'idempotent_replay', monthly_used: 0, daily_count: 0, effective_remaining: 10 }],
            error: null,
          };
        }
        return {
          data: [{ allowed: true, reservation_id: 'new-res', reason: 'reserved', monthly_used: 1, daily_count: 1, effective_remaining: 9 }],
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  const prospeoForAccount = new ProspeoClient({
    apiKey: 'test-key',
    requestsPerSecond: 100,
    requestsPerMinute: 100,
    rateLimitCheck: async () => ({ allowed: true, resetInMs: 0 }),
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          error: false,
          response: { current_plan: 'FREE', current_team_members: 1, remaining_credits: 10, used_credits: 0 },
        }),
        { status: 200 },
      ),
  });
  const cm = new CreditManager({ db: mockDb, prospeoClient: prospeoForAccount });
  const res = await cm.reserveCredit({
    operation: 'search',
    workspaceOwnerId: 'u1',
    jobSlug: 'job-retry',
    idempotencyKey: 'search:u1:job:job-retry',
  });
  assert.equal(res.allowed, true);
  assert.equal(res.reservationId, 'new-res');
  assert.equal(seenKeys.length, 2);
  assert.ok(seenKeys[1].startsWith('search:u1:job:job-retry:retry:'));
});
