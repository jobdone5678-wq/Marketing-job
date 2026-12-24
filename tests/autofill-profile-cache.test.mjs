import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRouteModule } from './helpers/module-loader.mjs';
import { cors } from '../src/lib/http/cors.ts';
import { etagMatches, profileRevisionEtag } from '../src/lib/http/etag.ts';
import { resolveV1BearerCredential } from '../src/lib/v1/auth.ts';

const userId = '6074b440-3a8e-4ba1-b797-bc4d4643587b';
const candidateId = '11111111-2222-4333-8444-555555555555';
const extensionOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function loadAutofillRoute({ cache = null, dependencies = {} } = {}) {
  const baseDependencies = {
    '@/lib/profile/base-country': { baseCountry: (value) => value || '' },
    '@/lib/auth/profile-access': { profileAccess: () => true },
    '@/lib/candidate/confirmed-facts': { isUnreviewedResume: () => false },
    '@/lib/candidate/resumeextract': {
      splitFullName: (name) => {
        const [first_name, ...rest] = String(name || '').split(' ');
        return { first_name: first_name || '', last_name: rest.join(' ') };
      },
    },
    '@/lib/db/admin': {
      database: () => {
        throw new Error('database should not be called by pure helper tests');
      },
      checkDb: (error) => {
        if (error) throw new Error(error.message);
      },
    },
    '@/lib/http/cors': { cors },
    '@/lib/http/etag': { etagMatches, profileRevisionEtag },
    '@/lib/ingest/screeninganswers': {
      getScreeningAnswers: async () => ({ updated_at: null }),
      resolveAutofillScreening: () => ({
        age_18_or_older: null,
        notice_period_days: null,
        willing_to_relocate: null,
        visa_sponsorship_needed: null,
        desired_salary_amount: null,
        desired_salary_currency: null,
        desired_salary_period: null,
        authorized_countries: null,
      }),
    },
    '@/lib/v1/auth': {
      resolveV1BearerCredential: async () => null,
      resolveV1UserId: async () => null,
      v1ErrorResponse: (error) =>
        Response.json(
          { ok: false, error: error instanceof Error ? error.message : 'Internal server error.' },
          { status: error?.status ?? 500 }
        ),
    },
    ...dependencies,
  };
  if (cache) baseDependencies['@/lib/db/cache'] = cache;
  return loadRouteModule('src/app/api/v1/me/autofill-profile/route', baseDependencies);
}

test('etagMatches handles exact, list, weak, wildcard, null, and mismatch values', () => {
  const etag = profileRevisionEtag(3);
  assert.equal(etag, '"v3"');
  assert.equal(profileRevisionEtag(null), '"v0"');

  assert.equal(etagMatches('"v3"', '"v3"'), true);
  assert.equal(etagMatches('  "v3"  ', '"v3"'), true);
  assert.equal(etagMatches('"v1", "v3", "v4"', '"v3"'), true);
  assert.equal(etagMatches('W/"v3"', '"v3"'), true);
  assert.equal(etagMatches('W/"v1", W/"v3"', '"v3"'), true);
  assert.equal(etagMatches('*', '"v3"'), true);
  assert.equal(etagMatches('"v1", *', '"v3"'), true);
  assert.equal(etagMatches(null, '"v3"'), false);
  assert.equal(etagMatches('', '"v3"'), false);
  assert.equal(etagMatches('"v4"', '"v3"'), false);
  assert.equal(etagMatches('"v30"', '"v3"'), false);
});

test('autofill-profile caches assembly per user, emits ETag headers, and serves 304 on match', async () => {
  const cacheStore = new Map();
  const cachedKeys = [];
  let credentialResolves = 0;
  let candidateQueries = 0;
  let screeningQueries = 0;

  const cache = {
    CACHE_KEYS: { autofillProfile: (id) => `autofill:${id}` },
    async cached(key, load, options) {
      assert.equal(options.ttlSeconds, 30);
      cachedKeys.push(key);
      if (cacheStore.has(key)) return cacheStore.get(key);
      const value = await load();
      if (value !== null && value !== undefined) cacheStore.set(key, value);
      return value;
    },
  };

  const db = {
    from(table) {
      if (table !== 'candidates') throw new Error(`unexpected table: ${table}`);
      candidateQueries++;
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        async limit() {
          return {
            data: [
              {
                id: candidateId,
                version: 3,
                updated_at: '2026-01-01T00:00:00.000Z',
                provenance_status: 'confirmed',
                full_name: 'Ada Lovelace',
                confirmed_facts: {
                  full_name: 'Ada Lovelace',
                  location: { whereBased: 'London, UK' },
                  contacts: {},
                },
              },
            ],
            error: null,
          };
        },
      };
    },
  };

  const route = loadAutofillRoute({
    cache,
    dependencies: {
      '@/lib/auth/profile-access': {
        profileAccess: (profile) => profile?.role === 'candidate' && profile?.status === 'active',
      },
      '@/lib/db/admin': {
        database: () => db,
        checkDb: (error) => {
          if (error) throw new Error(error.message);
        },
      },
      '@/lib/ingest/screeninganswers': {
        getScreeningAnswers: async () => {
          screeningQueries++;
          return { updated_at: null };
        },
        resolveAutofillScreening: () => ({
          age_18_or_older: null,
          notice_period_days: null,
          willing_to_relocate: null,
          visa_sponsorship_needed: null,
          desired_salary_amount: null,
          desired_salary_currency: null,
          desired_salary_period: null,
          authorized_countries: null,
        }),
      },
      '@/lib/v1/auth': {
        resolveV1BearerCredential: async (request) => {
          const header = request.headers.get('authorization') || '';
          if (!header.startsWith('Bearer ')) return null;
          credentialResolves++;
          return {
            userId,
            profile: {
              email: 'ada@example.test',
              role: 'candidate',
              status: 'active',
              full_name: 'Ada Lovelace',
              candidate_contacts: {},
            },
          };
        },
        resolveV1UserId: async () => null,
        v1ErrorResponse: (error) =>
          Response.json(
            { ok: false, error: error instanceof Error ? error.message : 'Internal server error.' },
            { status: error?.status ?? 500 }
          ),
      },
    },
  });

  const url = 'https://example.test/api/v1/me/autofill-profile';
  const first = await route.GET(
    new Request(url, { headers: { Authorization: 'Bearer token-1', Origin: extensionOrigin } })
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('etag'), '"v3"');
  assert.equal(first.headers.get('cache-control'), 'private, max-age=0, must-revalidate');
  assert.match(first.headers.get('vary'), /Authorization/);
  assert.equal(first.headers.get('access-control-allow-origin'), extensionOrigin);
  const firstBody = await first.json();
  assert.equal(firstBody.meta.candidateId, candidateId);
  assert.equal(firstBody.meta.profileRevision, 3);
  assert.equal(firstBody.data.full_name, 'Ada Lovelace');
  assert.deepEqual(cachedKeys, [`autofill:${userId}`]);
  assert.equal(credentialResolves, 1);
  assert.equal(candidateQueries, 1);
  assert.equal(screeningQueries, 1);

  const second = await route.GET(
    new Request(url, {
      headers: {
        Authorization: 'Bearer token-1',
        'If-None-Match': '"v3"',
        Origin: extensionOrigin,
      },
    })
  );
  assert.equal(second.status, 304);
  assert.equal(second.headers.get('etag'), '"v3"');
  assert.equal(second.headers.get('cache-control'), 'private, max-age=0, must-revalidate');
  assert.match(second.headers.get('vary'), /Authorization/);
  assert.equal(second.headers.get('access-control-allow-origin'), extensionOrigin);
  assert.equal(await second.text(), '');
  // Credential resolution stays outside the payload cache, the payload does not re-query.
  assert.equal(credentialResolves, 2);
  assert.equal(candidateQueries, 1);
  assert.equal(screeningQueries, 1);

  const third = await route.GET(
    new Request(url, {
      headers: { Authorization: 'Bearer token-1', 'If-None-Match': 'W/"v1", W/"v3"' },
    })
  );
  assert.equal(third.status, 304);
  assert.equal(candidateQueries, 1);

  const fourth = await route.GET(
    new Request(url, { headers: { Authorization: 'Bearer token-1' } })
  );
  assert.equal(fourth.status, 200);
  assert.deepEqual(await fourth.json(), firstBody);
  assert.equal(candidateQueries, 1);
});

test('autofill-profile keeps 401 responses uncached and marked no-store', async () => {
  const cache = {
    CACHE_KEYS: { autofillProfile: (id) => `autofill:${id}` },
    cached: async () => {
      throw new Error('cache should not be used for unauthorized requests');
    },
  };
  const route = loadAutofillRoute({ cache });
  const response = await route.GET(
    new Request('https://example.test/api/v1/me/autofill-profile')
  );
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
});

test('resolveV1BearerCredential bypasses the shared cache when a db client is injected', async () => {
  // Production calls (db undefined) wrap this lookup in
  // cached(CACHE_KEYS.extensionCredential(tokenHash), ..., { ttlSeconds: 30 })
  // so repeated bearer requests share one extension_credentials read.
  // Injected db clients (tests / replays) must stay uncached and deterministic.
  let lookups = 0;
  const embeddedProfile = { id: userId, role: 'candidate', status: 'active' };
  const db = {
    from(table) {
      assert.equal(table, 'extension_credentials');
      return {
        select() {
          return this;
        },
        eq(column, value) {
          assert.equal(column, 'token_hash');
          assert.match(value, /^[0-9a-f]{64}$/);
          return this;
        },
        async maybeSingle() {
          lookups++;
          return {
            data: {
              owner_id: userId,
              expires_at: '2100-01-01T00:00:00.000Z',
              revoked_at: null,
              profile: embeddedProfile,
            },
          };
        },
      };
    },
  };
  const request = new Request('https://example.test/api/v1/me/autofill-profile', {
    headers: { Authorization: 'Bearer fixture-token' },
  });
  const first = await resolveV1BearerCredential(request, 'id,email,role,status', db);
  const second = await resolveV1BearerCredential(request, 'id,email,role,status', db);
  assert.equal(lookups, 2);
  assert.deepEqual(first, { userId, profile: embeddedProfile });
  assert.deepEqual(second, first);
});
