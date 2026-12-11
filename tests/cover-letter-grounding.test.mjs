import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleCandidateTruthContext,
} from '../src/lib/cover-letters/candidate-context.ts';
import {
  generateCoverLetter,
  verifyCoverLetterGrounding,
} from '../src/lib/cover-letters/generator.ts';

function makeDbMock({
  candidate = null,
  profile = null,
  userProfile = null,
  employments = [],
  atoms = [],
  docs = [],
  aiConfig = { mode: 'server' },
  storageFiles = new Map(),
} = {}) {
  return {
    from(table) {
      let filterEq = {};
      const builder = {
        select() {
          return builder;
        },
        eq(col, val) {
          filterEq[col] = val;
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
        async maybeSingle() {
          if (table === 'candidates') return { data: candidate, error: null };
          if (table === 'profiles') return { data: profile, error: null };
          if (table === 'user_profiles') return { data: userProfile, error: null };
          if (table === 'user_ai_provider_configs') return { data: aiConfig, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'experience_employments') return resolve({ data: employments, error: null });
          if (table === 'experience_evidence_atoms') return resolve({ data: atoms, error: null });
          if (table === 'candidate_documents') return resolve({ data: docs, error: null });
          if (table === 'candidates') return resolve({ data: candidate ? [candidate] : [], error: null });
          return resolve({ data: [], error: null });
        },
      };
      return builder;
    },
    storage: {
      from() {
        return {
          async download(path) {
            const buf = storageFiles.get(path);
            if (!buf) return { data: null, error: new Error('not found') };
            return {
              data: { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) },
              error: null,
            };
          },
        };
      },
    },
  };
}

const sampleTruth = {
  candidateName: 'Jane Doe',
  email: 'jane@example.com',
  phone: null,
  location: 'Austin, TX',
  linkedinUrl: null,
  portfolioUrl: null,
  summary: 'Backend engineer with 4 years building TypeScript and PostgreSQL services.',
  skills: ['TypeScript', 'PostgreSQL', 'Next.js'],
  employments: [
    {
      employer: 'Northstar Labs',
      role: 'Software Engineer',
      location: 'Austin, TX',
      start: '2022-01',
      end: 'Present',
      current: true,
      summary: 'Built API services and reduced p95 latency by 35%.',
      highlights: ['Reduced p95 API latency by 35% using query indexing.'],
    },
  ],
  projects: [],
  education: [],
  certifications: [],
  resumeTextExcerpt: null,
  hasProfileData: true,
};

test('verifyCoverLetterGrounding accepts grounded claims and rejects fabricated metrics, durations, and placeholders', () => {
  const valid = verifyCoverLetterGrounding(
    {
      subject: 'Application for Backend Engineer — Jane Doe',
      coverLetter:
        'Dear Hiring Team,\n\nWith 4 years of TypeScript and PostgreSQL experience at Northstar Labs, including reducing p95 API latency by 35%, I am excited to apply for the Backend Engineer position.\n\nSincerely,\nJane Doe',
      groundedFactsUsed: ['4 years', 'Northstar Labs', '35%'],
    },
    sampleTruth,
    { nowYear: 2026 },
  );
  assert.equal(valid.valid, true);

  const fabricatedYears = verifyCoverLetterGrounding(
    {
      subject: 'Application for Backend Engineer',
      coverLetter:
        'Dear Hiring Team,\n\nI bring 10+ years of experience leading global teams and improving revenue by 250%.\n\nSincerely,\nJane Doe',
      groundedFactsUsed: [],
    },
    sampleTruth,
    { nowYear: 2026 },
  );
  assert.equal(fabricatedYears.valid, false);
  assert.ok(fabricatedYears.reasons.some((r) => r.includes('10+ years')));
  assert.ok(fabricatedYears.reasons.some((r) => r.includes('250%')));

  const placeholder = verifyCoverLetterGrounding(
    {
      subject: 'Application for [Company Name]',
      coverLetter: 'Dear [Hiring Manager],\n\nI am excited to apply.\n\nSincerely,\nJane Doe',
      groundedFactsUsed: [],
    },
    sampleTruth,
    { nowYear: 2026 },
  );
  assert.equal(placeholder.valid, false);
});

test('assembleCandidateTruthContext excludes sensitive fields and respects cleared facts', async () => {
  const db = makeDbMock({
    candidate: {
      id: 'cand-1',
      user_id: 'user-1',
      full_name: 'Jane Doe',
      email: 'jane@example.com',
      date_of_birth: '1990-01-01',
      primary_skills: 'Python, SQL',
      confirmed_facts: {
        explicitlyClearedFields: ['skills'],
        summary: 'Data systems engineer.',
      },
    },
    profile: { id: 'user-1', full_name: 'Jane Doe', email: 'jane@example.com' },
  });

  const truth = await assembleCandidateTruthContext('user-1', db);
  assert.equal(truth.candidateName, 'Jane Doe');
  assert.equal(truth.skills.length, 0);
  assert.equal('date_of_birth' in truth, false);
  assert.equal(truth.hasProfileData, true);
});

test('generateCoverLetter blocks empty candidate with NO_CANDIDATE_DATA and allows profile-only without file', async () => {
  const emptyDb = makeDbMock({});
  await assert.rejects(
    () =>
      generateCoverLetter('user-empty', { jobTitle: 'Engineer', companyName: 'Acme' }, { db: emptyDb }),
    (err) => err?.code === 'NO_CANDIDATE_DATA' && err?.status === 422,
  );

  const profileOnlyDb = makeDbMock({
    candidate: {
      id: 'cand-2',
      user_id: 'user-profile-only',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript, PostgreSQL',
      confirmed_facts: { summary: 'Backend engineer with 4 years building TypeScript services.' },
    },
  });

  const result = await generateCoverLetter(
    'user-profile-only',
    { jobTitle: 'Backend Engineer', companyName: 'Acme' },
    {
      db: profileOnlyDb,
      providerClient: {
        async generateChatCompletion() {
          return {
            text: '',
            rawJson: {
              subject: 'Application for Backend Engineer at Acme — Jane Doe',
              coverLetter:
                'Dear Hiring Team,\n\nAs a backend engineer with 4 years of TypeScript experience, I am eager to contribute to Acme’s engineering team and build reliable services.\n\nSincerely,\nJane Doe',
              groundedFactsUsed: ['TypeScript', '4 years'],
            },
          };
        },
      },
    },
  );
  assert.match(result.subject, /Backend Engineer/);
  assert.match(result.warning || '', /No original PDF or DOCX resume/i);
});

test('generateCoverLetter rejects extension_byok mode explicitly without silent fallback', async () => {
  const db = makeDbMock({
    candidate: {
      id: 'cand-3',
      user_id: 'user-ext',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript',
      confirmed_facts: { summary: 'TypeScript engineer.' },
    },
    aiConfig: { mode: 'extension_byok' },
  });

  await assert.rejects(
    () => generateCoverLetter('user-ext', { jobTitle: 'Engineer' }, { db }),
    (err) => err?.code === 'DIRECT_PROVIDER_MODE' && err?.status === 422,
  );
});

test('generateCoverLetter passes sanitized recipientName for greeting and defaults neutrally when omitted', async () => {
  const db = makeDbMock({
    candidate: {
      id: 'cand-4',
      user_id: 'user-greeting',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript, PostgreSQL',
      confirmed_facts: { summary: 'Backend engineer with 4 years building TypeScript services.' },
    },
  });

  const capturedPrompts = [];
  const fakeClient = {
    async generateChatCompletion(messages) {
      capturedPrompts.push(messages.map((m) => m.content).join('\n'));
      const hasRecipient = messages.some((m) =>
        m.content.includes('Target Recipient Name: Alex Rivera'),
      );
      return {
        text: '',
        rawJson: {
          subject: 'Application for Backend Engineer at Acme — Jane Doe',
          coverLetter: `${
            hasRecipient ? 'Dear Alex Rivera,' : 'Dear Hiring Team,'
          }\n\nWith 4 years of TypeScript and PostgreSQL experience, I would love to bring my backend engineering skills to Acme.\n\nSincerely,\nJane Doe`,
          groundedFactsUsed: ['TypeScript', 'PostgreSQL', '4 years'],
        },
      };
    },
  };

  const personalized = await generateCoverLetter(
    'user-greeting',
    {
      jobTitle: 'Backend Engineer',
      companyName: 'Acme',
      recipientName: 'Alex\r\nRivera',
    },
    { db, providerClient: fakeClient },
  );
  assert.match(personalized.coverLetter, /^Dear Alex Rivera,/);
  assert.match(capturedPrompts[0], /Target Recipient Name: Alex Rivera/);
  assert.equal(capturedPrompts[0].includes('Alex\r\nRivera'), false);

  const neutral = await generateCoverLetter(
    'user-greeting',
    {
      jobTitle: 'Backend Engineer',
      companyName: 'Acme',
      recipientName: null,
    },
    { db, providerClient: fakeClient },
  );
  assert.match(neutral.coverLetter, /^Dear Hiring Team,/);
  assert.equal(capturedPrompts[1].includes('Target Recipient Name:'), false);
});

test('generateCoverLetter reserves time for one retry and maps repeated provider timeouts clearly', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { ProviderError } = await import('../src/lib/ai/provider-client.ts');
  const { COVER_LETTER_GENERATION_TIMEOUT_MS } = await import(
    '../src/lib/cover-letters/generator.ts'
  );
  assert.equal(COVER_LETTER_GENERATION_TIMEOUT_MS, 65_000);

  const db = makeDbMock({
    candidate: {
      id: 'cand-5',
      user_id: 'user-timeout',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript',
      confirmed_facts: { summary: 'Backend engineer.' },
    },
  });

  const observedOptions = [];
  await assert.rejects(
    () =>
      generateCoverLetter(
        'user-timeout',
        { jobTitle: 'Backend Engineer', companyName: 'Acme' },
        {
          db,
          providerClient: {
            async generateChatCompletion(_messages, options) {
              observedOptions.push(options);
              t.mock.timers.tick(options.timeoutMs);
              throw new ProviderError('Request timed out', 504, 'TIMEOUT');
            },
          },
        },
      ),
    (err) =>
      err?.code === 'PROVIDER_ERROR' &&
      err?.status === 504 &&
      /Cover letter generation timed out waiting on the AI provider/i.test(err?.message || ''),
  );
  assert.deepEqual(observedOptions.map((options) => options.timeoutMs), [32_000, 33_000]);
  assert.ok(observedOptions.every((options) =>
    options.responseFormat === 'json_prompt' && options.reasoningEffort === 'low'));
});

test('generateCoverLetter identifies the settings that own a rejected provider key', async () => {
  const { ProviderError } = await import('../src/lib/ai/provider-client.ts');
  const candidate = {
    id: 'cand-auth',
    user_id: 'user-auth',
    full_name: 'Jane Doe',
    primary_skills: 'TypeScript',
    confirmed_facts: { summary: 'Backend engineer.' },
  };
  const providerClient = {
    async generateChatCompletion() {
      throw new ProviderError('Unauthorized', 401, 'AUTH_ERROR');
    },
  };
  for (const [mode, code, status, message] of [
    ['server', 'SERVER_AI_AUTH_FAILED', 503, /Vercel/],
    ['portal_byok', 'AUTH_FAILED', 401, /AI Provider Settings/],
  ]) {
    await assert.rejects(
      () => generateCoverLetter('user-auth', { jobTitle: 'Engineer' }, {
        db: makeDbMock({ candidate, aiConfig: { mode } }),
        providerClient,
      }),
      (error) => error.code === code && error.status === status && message.test(error.message),
    );
  }
});

test('generateCoverLetter can correct a draft after the old 15s deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const db = makeDbMock({
    candidate: {
      id: 'cand-6',
      user_id: 'user-slow',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript',
      confirmed_facts: { summary: 'Backend engineer.' },
    },
  });
  const budgets = [];
  const result = await generateCoverLetter(
    'user-slow',
    { jobTitle: 'Backend Engineer', companyName: 'Acme' },
    {
      db,
      providerClient: {
        async generateChatCompletion(_messages, options) {
          budgets.push(options.timeoutMs);
          if (budgets.length === 1) {
            t.mock.timers.tick(16_000);
            return { text: '', rawJson: { subject: 'Incomplete draft' } };
          }
          return {
            text: '',
            rawJson: {
              subject: 'Application for Backend Engineer',
              coverLetter:
                'Dear Hiring Team, I would welcome the chance to contribute my TypeScript skills to Acme as a backend engineer.',
              groundedFactsUsed: ['TypeScript'],
            },
          };
        },
      },
    },
  );

  assert.deepEqual(budgets, [32_000, 49_000]);
  assert.equal(result.subject, 'Application for Backend Engineer');
});

test('generateCoverLetter retries truncated output with a larger budget within the same deadline', async (t) => {
  const { ProviderError } = await import('../src/lib/ai/provider-client.ts');
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const db = makeDbMock({
    candidate: {
      id: 'cand-truncated',
      user_id: 'user-truncated',
      full_name: 'Jane Doe',
      primary_skills: 'TypeScript',
      confirmed_facts: { summary: 'Backend engineer.' },
    },
  });
  const attempts = [];
  const result = await generateCoverLetter('user-truncated', { jobTitle: 'Backend Engineer' }, {
    db,
    providerClient: {
      async generateChatCompletion(messages, options) {
        attempts.push({ maxTokens: options.maxTokens, timeoutMs: options.timeoutMs });
        if (attempts.length === 1) {
          t.mock.timers.tick(7000);
          throw new ProviderError('Provider output was truncated', 502, 'TRUNCATED_RESPONSE');
        }
        assert.match(messages.at(-1).content, /short, complete JSON response/);
        return {
          text: '',
          rawJson: {
            subject: 'Application for Backend Engineer',
            coverLetter:
              'Dear Hiring Team, I would welcome the chance to contribute my TypeScript skills as a backend engineer on your team.',
            groundedFactsUsed: ['TypeScript'],
          },
        };
      },
    },
  });
  assert.deepEqual(attempts, [
    { maxTokens: 2400, timeoutMs: 32_000 },
    { maxTokens: 4000, timeoutMs: 58_000 },
  ]);
  assert.equal(result.subject, 'Application for Backend Engineer');
});
