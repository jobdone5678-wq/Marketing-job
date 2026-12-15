import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dedupeDiscoveredContacts,
  extractEmailsFromJobDescription,
  isIgnoredSystemOrPlaceholderEmail,
  jobUrlMatchesSlug,
  normalizeContactEmail,
} from '../src/lib/cover-letters/contact-extraction.ts';
import {
  discoverRecruiterContacts,
  selectAutoSelectedContact,
} from '../src/lib/cover-letters/contact-discovery.ts';
import {
  clearFreeHireContactMemoryCache,
  FREEHIRE_CONTACT_CACHE_TTL_MS,
} from '../src/lib/cover-letters/freehire-contacts.ts';
import {
  discoverCompanyWebsiteContacts,
  isStronglyMatchingCompanyName,
  stripLegalSuffixes,
} from '../src/lib/cover-letters/company-contacts.ts';

function makeDiscoveryDb({
  candidate = { id: 'cand-1', user_id: 'user-1', full_name: 'Jane Doe' },
  submissions = [],
  rtrDocuments = [],
  outsideJobs = [],
  initialCache = [],
} = {}) {
  const cacheRows = new Map(
    initialCache.map((row) => [row.freehire_slug, { ...row }]),
  );

  return {
    cacheRows,
    from(table) {
      const filters = {};
      const builder = {
        select() {
          return builder;
        },
        eq(col, val) {
          filters[col] = val;
          return builder;
        },
        or() {
          return builder;
        },
        in() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        update() {
          return builder;
        },
        async upsert(values) {
          if (table === 'recruiter_contact_cache') {
            cacheRows.set(values.freehire_slug, { ...values });
          }
          return { data: values, error: null };
        },
        async maybeSingle() {
          if (table === 'candidates') {
            return { data: candidate, error: null };
          }
          if (table === 'recruiter_contact_cache') {
            const row = cacheRows.get(filters.freehire_slug) ?? null;
            return { data: row, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'candidates') {
            return resolve({ data: candidate ? [candidate] : [], error: null });
          }
          if (table === 'job_submissions') {
            return resolve({ data: submissions, error: null });
          }
          if (table === 'rtr_documents') {
            const filtered = filters.submission_id
              ? rtrDocuments.filter((r) => r.submission_id === filters.submission_id)
              : rtrDocuments;
            return resolve({ data: filtered, error: null });
          }
          if (table === 'outside_jobs') {
            return resolve({ data: outsideJobs, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return builder;
    },
    storage: {
      from() {
        return {
          async download() {
            return { data: null, error: new Error('unused') };
          },
        };
      },
    },
  };
}

test('email normalization, no-reply/system filtering, and case-insensitive dedup', () => {
  assert.equal(normalizeContactEmail('mailto:Alice@Acme.COM.'), 'Alice@acme.com');
  assert.equal(normalizeContactEmail('<bob.smith@company.io>,'), 'bob.smith@company.io');
  assert.equal(normalizeContactEmail('bad\r\n@acme.com'), null);
  assert.equal(normalizeContactEmail('banner@2x.png'), null);

  assert.equal(isIgnoredSystemOrPlaceholderEmail('noreply@acme.com'), true);
  assert.equal(isIgnoredSystemOrPlaceholderEmail('No-Reply+jobs@acme.com'), true);
  assert.equal(isIgnoredSystemOrPlaceholderEmail('donotreply@acme.com'), true);
  assert.equal(isIgnoredSystemOrPlaceholderEmail('mailer-daemon@google.com'), true);
  assert.equal(isIgnoredSystemOrPlaceholderEmail('user@example.com'), true);
  assert.equal(isIgnoredSystemOrPlaceholderEmail('talent@company.com'), false);

  const extracted = extractEmailsFromJobDescription(
    '<p>Send resumes to <a href="mailto:Recruiter@Acme.com">Recruiter@Acme.com</a> or careers@acme.com. Do not email noreply@acme.com or user@example.com.</p>',
  );
  assert.equal(extracted.length, 2);
  assert.deepEqual(
    extracted.map((c) => c.email),
    ['Recruiter@acme.com', 'careers@acme.com'],
  );

  const deduped = dedupeDiscoveredContacts([
    {
      email: 'alex@acme.com',
      name: null,
      role: null,
      source: 'job_description',
      sourceLabel: 'Job Description',
      verified: false,
    },
    {
      email: 'Alex@Acme.com',
      name: 'Alex Rivera',
      role: 'Senior Recruiter',
      source: 'freehire',
      sourceLabel: 'FreeHire',
      verified: true,
    },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].source, 'freehire');
  assert.equal(deduped[0].name, 'Alex Rivera');
  assert.equal(deduped[0].verified, true);
});

test('jobUrlMatchesSlug enforces path boundary so job-1 never matches job-10', () => {
  assert.equal(jobUrlMatchesSlug('https://freehire.me/jobs/job-1', 'job-1'), true);
  assert.equal(jobUrlMatchesSlug('https://freehire.me/jobs/job-1?ref=1', 'job-1'), true);
  assert.equal(jobUrlMatchesSlug('https://freehire.me/jobs/job-10', 'job-1'), false);
  assert.equal(jobUrlMatchesSlug('https://freehire.me/jobs/job-1-senior', 'job-1'), false);
});

test('US1: FreeHire single verified contact pre-selects while multi/unverified does not', async () => {
  clearFreeHireContactMemoryCache();
  const db = makeDiscoveryDb();
  const captured = [];

  const singleVerified = await discoverRecruiterContacts(
    'user-1',
    'senior-eng-acme',
    { jobTitle: 'Senior Engineer', companyName: 'Acme' },
    {
      db,
      apiBase: 'https://freehire.test',
      apiKey: 'secret-server-key',
      fetchFn: async (url, init) => {
        captured.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            data: [
              {
                email: 'noreply@acme.com',
                name: 'System',
                verified: true,
              },
              {
                email: 'alex@acme.com',
                name: 'Alex Rivera',
                role: 'Technical Recruiter',
                verified: true,
              },
              {
                email: 'ALEX@acme.com',
                name: 'Alex R.',
                verified: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, 'https://freehire.test/api/v1/jobs/senior-eng-acme/recruiter-contacts');
  assert.equal(captured[0].init.method, 'POST');
  assert.equal(captured[0].init.headers.Authorization, 'Bearer secret-server-key');
  assert.equal(singleVerified.sourceStatus, 'freehire');
  assert.equal(singleVerified.contacts.length, 1);
  assert.equal(singleVerified.contacts[0].email, 'alex@acme.com');
  assert.equal(singleVerified.contacts[0].sourceLabel, 'FreeHire');
  assert.equal(singleVerified.autoSelectedContact?.email, 'alex@acme.com');
  assert.equal(singleVerified.cached, false);

  clearFreeHireContactMemoryCache();
  const singleUnverified = await discoverRecruiterContacts(
    'user-1',
    'unverified-job',
    { jobTitle: 'Engineer' },
    {
      db: makeDiscoveryDb(),
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            contacts: [
              { email: 'hiring@acme.com', name: 'Hiring Lead', verified: false },
            ],
          }),
          { status: 200 },
        ),
    },
  );
  assert.equal(singleUnverified.contacts.length, 1);
  assert.equal(singleUnverified.autoSelectedContact, null);

  assert.equal(
    selectAutoSelectedContact([
      {
        email: 'a@acme.com',
        name: 'A',
        role: null,
        source: 'freehire',
        sourceLabel: 'FreeHire',
        verified: true,
      },
      {
        email: 'b@acme.com',
        name: 'B',
        role: null,
        source: 'freehire',
        sourceLabel: 'FreeHire',
        verified: true,
      },
    ]),
    null,
  );
});

test('US2: FreeHire timeout/404/429/500 falls back to deterministic Job Record & JD without guessing', async () => {
  clearFreeHireContactMemoryCache();

  const db = makeDiscoveryDb({
    submissions: [
      {
        id: 'sub-wrong',
        job_url: 'https://freehire.me/jobs/job-10',
        company_name: 'Other Co',
        job_title: 'Other Role',
        vendor_contact_email: 'wrong@other.com',
        vendor_contact_name: 'Wrong',
      },
      {
        id: 'sub-right',
        job_url: 'https://freehire.me/jobs/job-1',
        company_name: 'Acme',
        job_title: 'Backend Engineer',
        vendor_contact_email: 'vendor@staffing.io',
        vendor_contact_name: 'Sam Vendor',
      },
    ],
  });

  const timeoutError = new Error('timed out');
  timeoutError.name = 'TimeoutError';

  const fallbackRes = await discoverRecruiterContacts(
    'user-1',
    'job-1',
    {
      jobTitle: 'Backend Engineer',
      companyName: 'Acme',
      jobDescription:
        'Apply now! Questions: jobs@acme.com. Automated: noreply@acme.com.',
    },
    {
      db,
      fetchFn: async () => {
        throw timeoutError;
      },
    },
  );

  assert.equal(fallbackRes.sourceStatus, 'fallback');
  assert.equal(fallbackRes.autoSelectedContact, null);
  assert.deepEqual(
    fallbackRes.contacts.map((c) => ({ email: c.email, sourceLabel: c.sourceLabel, verified: c.verified })),
    [
      { email: 'vendor@staffing.io', sourceLabel: 'Job Record', verified: false },
      { email: 'jobs@acme.com', sourceLabel: 'Job Description', verified: false },
    ],
  );

  // Non-FreeHire job skips upstream FreeHire altogether and uses company_name + job_title fallback
  let upstreamCalled = false;
  const nonFreeHireDb = makeDiscoveryDb({
    submissions: [
      {
        id: 'sub-title-match',
        job_url: 'https://boards.greenhouse.io/acme/123',
        company_name: 'Acme Corp',
        job_title: 'Staff Engineer',
        vendor_contact_email: 'recruiter@acme.com',
        vendor_contact_name: 'Pat Lee',
      },
    ],
  });
  const nonFreeHireRes = await discoverRecruiterContacts(
    'user-1',
    'external-123',
    {
      jobTitle: 'staff engineer',
      companyName: 'acme corp',
      jobDescription: 'No emails in JD. Hiring manager: Jordan Taylor.',
      isFreeHireJob: false,
    },
    {
      db: nonFreeHireDb,
      fetchFn: async () => {
        upstreamCalled = true;
        return new Response('{}', { status: 500 });
      },
    },
  );
  assert.equal(upstreamCalled, false);
  assert.equal(nonFreeHireRes.sourceStatus, 'fallback');
  assert.equal(nonFreeHireRes.contacts[0].email, 'recruiter@acme.com');
  assert.equal(nonFreeHireRes.autoSelectedContact, null);

  // Safe empty fallback: never guess emails from company/hiring manager names
  const emptyRes = await discoverRecruiterContacts(
    'user-1',
    'no-contact-job',
    {
      jobTitle: 'Product Designer',
      companyName: 'Stripe',
      jobDescription: 'Contact Jane Smith at Stripe via the portal. Do not reply to noreply@stripe.com.',
      isFreeHireJob: false,
    },
    { db: makeDiscoveryDb() },
  );
  assert.equal(emptyRes.sourceStatus, 'empty');
  assert.deepEqual(emptyRes.contacts, []);
  assert.equal(emptyRes.autoSelectedContact, null);
});

test('US4: 15-minute cache serves populated and empty FreeHire results across refreshes, never caches errors', async () => {
  clearFreeHireContactMemoryCache();
  const db = makeDiscoveryDb();
  const baseNow = Date.parse('2026-12-10T12:00:00.000Z');
  let fetchCount = 0;

  const first = await discoverRecruiterContacts(
    'user-1',
    'cached-slug',
    { jobTitle: 'Engineer' },
    {
      db,
      nowMs: baseNow,
      fetchFn: async () => {
        fetchCount++;
        return new Response(
          JSON.stringify({
            data: [
              { email: 'talent@acme.com', name: 'Taylor', verified: true },
            ],
          }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(fetchCount, 1);
  assert.equal(first.cached, false);
  assert.equal(db.cacheRows.has('cached-slug'), true);

  // Simulate full page reload / serverless cold worker via bypassMemoryCache: true
  const second = await discoverRecruiterContacts(
    'user-1',
    'cached-slug',
    { jobTitle: 'Engineer' },
    {
      db,
      nowMs: baseNow + 5 * 60 * 1000,
      bypassMemoryCache: true,
      fetchFn: async () => {
        fetchCount++;
        return new Response('{}', { status: 500 });
      },
    },
  );
  assert.equal(fetchCount, 1);
  assert.equal(second.cached, true);
  assert.equal(second.contacts[0].email, 'talent@acme.com');

  // Expired after 15 minutes -> calls FreeHire again
  const afterExpiry = await discoverRecruiterContacts(
    'user-1',
    'cached-slug',
    { jobTitle: 'Engineer' },
    {
      db,
      nowMs: baseNow + FREEHIRE_CONTACT_CACHE_TTL_MS + 1,
      bypassMemoryCache: true,
      fetchFn: async () => {
        fetchCount++;
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      },
    },
  );
  assert.equal(fetchCount, 2);
  assert.equal(afterExpiry.cached, false);
  assert.equal(afterExpiry.sourceStatus, 'empty');

  // Empty 200 OK response IS cached for 15 minutes
  const cachedEmpty = await discoverRecruiterContacts(
    'user-1',
    'cached-slug',
    { jobTitle: 'Engineer' },
    {
      db,
      nowMs: baseNow + FREEHIRE_CONTACT_CACHE_TTL_MS + 60_000,
      bypassMemoryCache: true,
      fetchFn: async () => {
        fetchCount++;
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      },
    },
  );
  assert.equal(fetchCount, 2);
  assert.equal(cachedEmpty.cached, true);

  // Upstream 429 / 500 errors are NEVER cached
  clearFreeHireContactMemoryCache();
  const errDb = makeDiscoveryDb();
  let errFetchCount = 0;

  await discoverRecruiterContacts(
    'user-1',
    'rate-limited-slug',
    { jobTitle: 'Engineer' },
    {
      db: errDb,
      nowMs: baseNow,
      fetchFn: async () => {
        errFetchCount++;
        return new Response('Too Many Requests', { status: 429 });
      },
    },
  );
  assert.equal(errFetchCount, 1);
  assert.equal(errDb.cacheRows.has('rate-limited-slug'), false);

  const retrySuccess = await discoverRecruiterContacts(
    'user-1',
    'rate-limited-slug',
    { jobTitle: 'Engineer' },
    {
      db: errDb,
      nowMs: baseNow + 1000,
      fetchFn: async () => {
        errFetchCount++;
        return new Response(
          JSON.stringify({ data: [{ email: 'recovered@acme.com', verified: true }] }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(errFetchCount, 2);
  assert.equal(retrySuccess.contacts[0].email, 'recovered@acme.com');
});

test('company website discovery resolves contacts when FreeHire returns 401 unauthenticated', async () => {
  clearFreeHireContactMemoryCache();
  assert.equal(normalizeContactEmail('mailto:%20syed.k@majeestech.com'), 'syed.k@majeestech.com');
  assert.equal(stripLegalSuffixes('MAJEES TECHNICAL SERVICES LLC'), 'MAJEES TECHNICAL SERVICES');
  assert.equal(isStronglyMatchingCompanyName('MAJEES TECHNICAL SERVICES LLC', 'Majees Technical Services'), true);
  assert.equal(isStronglyMatchingCompanyName('Stripe', 'StripersOnline'), false);

  const db = makeDiscoveryDb();
  let freehireCalls = 0;

  const result = await discoverRecruiterContacts(
    'user-1',
    'bms-engineer-majees',
    {
      jobTitle: 'Building Management Systems Engineer',
      companyName: 'MAJEES TECHNICAL SERVICES LLC',
      companySlug: 'majees-technical-services',
      applyUrl: 'https://freehire.me/api/v1/go/bms-engineer-majees?src=web',
      jobDescription: '<p>Great BMS role without email in JD.</p>',
    },
    {
      db,
      enableWebsiteDiscovery: true,
      fetchFn: async () => {
        freehireCalls++;
        return new Response(JSON.stringify({ error: 'not authenticated' }), { status: 401 });
      },
      companyFetchFn: async (url) => {
        const target = String(url);
        if (target.includes('/api/v1/companies/majees-technical-services')) {
          return new Response(JSON.stringify({ data: { company: { company_info: {} } } }), {
            status: 200,
          });
        }
        if (target.includes('autocomplete.clearbit.com')) {
          return new Response(
            JSON.stringify([
              { name: 'Unrelated Co', domain: 'unrelated.com' },
              { name: 'Majees Technical Services', domain: 'majeestech.com' },
            ]),
            { status: 200 },
          );
        }
        if (target === 'https://majeestech.com/careers') {
          return new Response(
            '<a href="mailto:%20syed.k@majeestech.com">Apply</a> <a href="mailto:%20recruit@majeestech.com">Recruit</a> <a href="mailto:info@elementskit.com">Plugin</a> <a href="mailto:sales@majeestech.com">Sales</a>',
            { status: 200 },
          );
        }
        if (target === 'https://majeestech.com/') {
          return new Response('<p>Contact info@majeestech.com or noreply@majeestech.com</p>', {
            status: 200,
          });
        }
        return new Response('Not found', { status: 404 });
      },
    },
  );

  assert.equal(freehireCalls, 1);
  assert.equal(db.cacheRows.has('bms-engineer-majees'), false);
  assert.equal(result.sourceStatus, 'fallback');
  assert.equal(result.autoSelectedContact, null);
  assert.deepEqual(
    result.contacts.map((c) => ({ email: c.email, role: c.role, sourceLabel: c.sourceLabel })),
    [
      { email: 'recruit@majeestech.com', role: 'Careers / Recruiting', sourceLabel: 'Company Website' },
      { email: 'syed.k@majeestech.com', role: 'Hiring / Careers Contact', sourceLabel: 'Company Website' },
      { email: 'info@majeestech.com', role: 'General Company Contact', sourceLabel: 'Company Website' },
    ],
  );
});

test('discoverCompanyWebsiteContacts resolves website from FreeHire company metadata and direct applyUrl', async () => {
  const fromFreeHireCompany = await discoverCompanyWebsiteContacts(
    {
      companyName: 'Robinhood',
      companySlug: 'robinhood',
    },
    {
      useCache: false,
      fetchFn: async (url) => {
        const target = String(url);
        if (target.includes('/api/v1/companies/robinhood')) {
          return new Response(
            JSON.stringify({
              data: {
                company: {
                  company_info: { website: 'https://robinhood.com' },
                },
              },
            }),
            { status: 200 },
          );
        }
        if (target === 'https://robinhood.com/careers') {
          return new Response('Email recruiting@robinhood.com or info@thirdparty.com', { status: 200 });
        }
        return new Response('', { status: 404 });
      },
    },
  );
  assert.deepEqual(
    fromFreeHireCompany.map((c) => c.email),
    ['recruiting@robinhood.com'],
  );

  const fromDirectUrl = await discoverCompanyWebsiteContacts(
    {
      companyName: 'Acme Robotics',
      applyUrl: 'https://acmerobotics.com/jobs/controls-eng',
    },
    {
      useCache: false,
      fetchFn: async (url) => {
        if (String(url) === 'https://acmerobotics.com/jobs/controls-eng') {
          return new Response('Send resume to talent@acmerobotics.com', { status: 200 });
        }
        return new Response('', { status: 404 });
      },
    },
  );
  assert.deepEqual(
    fromDirectUrl.map((c) => c.email),
    ['talent@acmerobotics.com'],
  );
});
