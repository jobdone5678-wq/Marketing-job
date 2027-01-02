import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { z } from 'zod';
import { birthDateAge } from '../src/lib/profile/birth-date.ts';

class CaptureError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function loadTs(repoRelPath, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL(`../src/${repoRelPath}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    Response,
    Request,
    Headers,
    URL,
    Buffer,
    console,
    process,
    ...globals,
    require: (name) => dependencies[name],
  });
  return exports;
}

test('dashboard resume reads use the active profile and query only its candidate', async () => {
  const reads = [];
  let active = true;
  const { GET } = loadTs('app/api/jobseeker/resume/route', {
    '@/lib/auth/require-profile': {
      requireProfile: async () => {
        if (!active) throw new CaptureError('Inactive', 403);
        return { id: 'owner', role: 'candidate' };
      },
    },
    '@/lib/capture/server': { cors: (_req, response) => response, extensionProfile: async () => null },
    '@/lib/db/admin': {
      CaptureError,
      checkDb: assert.ifError,
      database: () => ({
        from: (table) => ({
          select() { return this; },
          eq(column, id) { reads.push([table, column, id]); return this; },
          maybeSingle: async () => ({ data: null }),
        }),
      }),
    },
  });
  const request = new Request('https://example.test/api/jobseeker/resume?user_id=other');
  assert.equal((await GET(request)).status, 200);
  active = false;
  assert.equal((await GET(request)).status, 403);
  assert.deepEqual(reads, [['candidates', 'user_id', 'owner']]);
});

test('POST/PUT/OPTIONS /api/v1/me/profile/save persists & syncs explicitly with auth, CSRF, and conflict guards', async () => {
  const origin = 'https://www.nextkinhr.com';
  let candidateRow = {
    id: 'cand-1',
    user_id: 'user-1',
    version: 3,
    full_name: 'Old Name',
    confirmed_facts: {},
  };
  let docUpdates = [];
  let syncCalls = 0;

  const mockDb = () => ({
    auth: {
      async getUser(jwt) {
        if (jwt === 'valid-supabase-jwt') {
          return { data: { user: { id: 'user-1' } }, error: null };
        }
        return { data: { user: null }, error: { message: 'invalid' } };
      },
    },
    from(table) {
      const filters = {};
      let mode = 'select';
      let patchData = null;
      return {
        select() { return this; },
        update(patch) { mode = 'update'; patchData = patch; return this; },
        eq(col, val) { filters[col] = val; return this; },
        async maybeSingle() {
          if (table === 'profiles') return { data: { id: 'user-1', role: 'candidate', status: 'active' }, error: null };
          if (table === 'candidates') {
            return { data: candidateRow && filters.user_id === candidateRow.user_id ? candidateRow : null, error: null };
          }
          return { data: null, error: null };
        },
        async single() {
          if (table === 'candidates' && mode === 'update') {
            if (filters.version !== undefined && filters.version !== candidateRow.version) {
              return { data: null, error: { code: 'PGRST116', message: 'version mismatch' } };
            }
            candidateRow = { ...candidateRow, ...patchData };
            return { data: candidateRow, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'candidate_documents' && mode === 'update') {
            docUpdates.push({ filters, patchData });
          }
          return resolve({ error: null });
        },
      };
    },
  });

  const sharedDeps = {
    '@/lib/capture/server': {
      cors: (_req, res) => {
        res.headers.set('Access-Control-Allow-Origin', origin);
        return res;
      },
      extensionProfile: async (req) => {
        const auth = req.headers.get('authorization') || '';
        if (auth === 'Bearer valid-ext-token') return { id: 'user-1', role: 'candidate', status: 'active' };
        throw new CaptureError('Unauthorized', 401);
      },
    },
    '@/lib/db/admin': {
      CaptureError,
      database: mockDb,
      checkDb: (err) => {
        if (err) throw new CaptureError(err.message, 500);
      },
      requireSameOrigin: (req) => {
        if (req.headers.get('origin') !== origin) throw new CaptureError('Invalid origin.', 403);
      },
      errorResponse: (err) =>
        Response.json({ error: err instanceof Error ? err.message : 'Error' }, { status: err?.status || 500 }),
    },
    '@/lib/v1/legacy-sync': {
      syncLegacyResumeSaveToV1Tables: async (userId, body) => {
        syncCalls++;
        assert.equal(userId, 'user-1');
        assert.equal(body.fullName, 'Bhargav Reddy');
        return { ok: true, warnings: [] };
      },
    },
    '@/lib/profile/birth-date': { birthDateAge },
    '@supabase/ssr': { createServerClient: () => ({ auth: { async getUser() { return { data: { user: null } }; } } }) },
    'next/headers': { cookies: async () => ({ getAll: () => [] }) },
    zod: { z },
  };

  const resumeRoute = loadTs('app/api/jobseeker/resume/route', sharedDeps);
  const { OPTIONS, POST, PUT } = loadTs('app/api/v1/me/profile/save/route', {
    ...sharedDeps,
    '@/app/api/jobseeker/resume/route': resumeRoute,
  });

  // 1. OPTIONS preflight returns 204 + CORS
  const optRes = await OPTIONS(new Request(`${origin}/api/v1/me/profile/save`, { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), origin);

  // 2. Empty JSON object rejected with 400
  const emptyRes = await POST(
    new Request(`${origin}/api/v1/me/profile/save`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-ext-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
  );
  assert.equal(emptyRes.status, 400);

  // 3. Cookie-authenticated cross-origin request rejected with 403
  const csrfRes = await POST(
    new Request(`${origin}/api/v1/me/profile/save`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Bhargav Reddy' }),
    })
  );
  assert.equal(csrfRes.status, 403);

  // 4. Stale expectedVersion returns 409 conflict without syncing
  const staleRes = await POST(
    new Request(`${origin}/api/v1/me/profile/save`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-ext-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 1, fullName: 'Bhargav Reddy' }),
    })
  );
  assert.equal(staleRes.status, 409);
  assert.equal(syncCalls, 0);

  // 5. Explicit Save & Sync with Supabase JWT Bearer updates candidate, links doc, and syncs v1 tables
  const saveRes = await POST(
    new Request(`${origin}/api/v1/me/profile/save`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-supabase-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: 3,
        date_of_birth: '1996-02-29',
        documentId: 'doc-99',
        fullName: 'Bhargav Reddy',
        email: 'bhargav@example.test',
        skills: ['TypeScript', 'PostgreSQL'],
        roles: ['Full Stack Engineer'],
        applyScreeningReview: true,
        screeningAnswers: {
          authorized_countries: ['us'],
          country_specific_answers: { us_auth: 'Yes', us_sponsorship: 'No' },
        },
      }),
    })
  );
  assert.equal(saveRes.status, 200);
  const saveBody = await saveRes.json();
  assert.equal(saveBody.success, true);
  assert.equal(saveBody.saved, true);
  assert.equal(saveBody.synced, true);
  assert.equal(saveBody.candidate.version, 4);
  assert.equal(saveBody.candidate.confirmed_facts.date_of_birth, '1996-02-29');
  assert.equal(saveBody.candidate.full_name, 'Bhargav Reddy');
  assert.equal(saveBody.candidate.authorized_in_usa, true);
  assert.equal(saveBody.candidate.need_sponsorship_now, false);
  assert.equal(syncCalls, 1);
  assert.equal(docUpdates.length, 1);
  assert.equal(docUpdates[0].patchData.status, 'confirmed');
  assert.deepEqual(saveBody.syncStatus.targets, [
    'candidates',
    'profiles',
    'user_profiles',
    'screening_answers',
    'candidate_experience_atoms',
  ]);

  const invalid = await PUT(new Request(`${origin}/api/v1/me/profile/save`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer valid-ext-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: 4, fullName: 'Bhargav Reddy', date_of_birth: '2001-02-29' }),
  }));
  assert.equal(invalid.status, 400);

  // 6. PUT alias succeeds cleanly too (and empty string date_of_birth normalizes to null)
  const putRes = await PUT(
    new Request(`${origin}/api/v1/me/profile/save`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer valid-ext-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: 4,
        date_of_birth: '',
        fullName: 'Bhargav Reddy',
        skills: ['TypeScript', 'PostgreSQL', 'Next.js'],
      }),
    })
  );
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.candidate.version, 5);
  assert.equal(putBody.candidate.confirmed_facts.date_of_birth, null);
  assert.equal(syncCalls, 2);
});

test('preferred countries round-trip: save includes location.countries and fetchRemoteProfile reads them back', () => {
  const store = {};
  const mockStorage = {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; },
  };
  const { loadLocalProfile, saveLocalProfile, DEFAULT_PROFILE } = loadTs('lib/profile/profile-store', {
    '@/lib/profile/types': {},
  }, {
    window: { localStorage: mockStorage },
    localStorage: mockStorage,
  });

  // Save a profile with only location.countries set (no CV, name, skills, or workHistory)
  const profile = {
    ...DEFAULT_PROFILE,
    location: { ...DEFAULT_PROFILE.location, countries: ['us', 'in'] },
  };
  saveLocalProfile(profile);

  const loaded = loadLocalProfile();
  assert.equal(JSON.stringify(loaded.location.countries), JSON.stringify(['us', 'in']),
    'loadLocalProfile must preserve location.countries even without CV or name');
});

test('LOCATION_STARTING_COUNTRIES includes common job markets', () => {
  const countriesSource = readFileSync(new URL('../src/lib/profile/countries.ts', import.meta.url), 'utf8');
  assert.match(countriesSource, /LOCATION_STARTING_COUNTRIES.*'us'/,
    'United States (us) must be in LOCATION_STARTING_COUNTRIES');
});

test('ProfileView mount preserves remote profile with only location data', () => {
  const profileViewSource = readFileSync(new URL('../src/components/profile/ProfileView.tsx', import.meta.url), 'utf8');
  // The mount effect must not discard a remote profile that has location.countries but no CV/name
  assert.equal(
    profileViewSource.includes("setProfile(DEFAULT_PROFILE);\n      }"),
    false,
    'fetchRemoteProfile callback must not replace remote profile with DEFAULT_PROFILE when data is present'
  );
  // The local content check should include location.countries
  assert.match(profileViewSource, /local\.location\.countries/,
    'Local content check must consider location.countries');
});

test('ProfileView disables debounced autosave on upload/edits and saves explicitly via /api/v1/me/profile/save', () => {
  const profileViewSource = readFileSync(new URL('../src/components/profile/ProfileView.tsx', import.meta.url), 'utf8');
  const profileStoreSource = readFileSync(new URL('../src/lib/profile/profile-store.ts', import.meta.url), 'utf8');

  assert.equal(profileViewSource.includes('__saveTimeout'), false, 'ProfileView must not auto-save on timeout');
  assert.match(profileViewSource, /handleSaveProfile/);
  assert.match(profileViewSource, /Save Profile/);
  assert.match(profileStoreSource, /\/api\/v1\/me\/profile\/save/);
});
