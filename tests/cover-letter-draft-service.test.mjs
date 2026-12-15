import assert from 'node:assert/strict';
import test from 'node:test';
import { encryptToken } from '../src/lib/email-confirmations/crypto.ts';
import {
  getCoverLetterDraftReadiness,
  saveCoverLetterDraft,
  sendCoverLetterEmail,
} from '../src/lib/cover-letters/draft-service.ts';
import {
  GMAIL_COMPOSE_SCOPE,
  GMAIL_READONLY_SCOPE,
  GMAIL_SEND_SCOPE,
  MAX_COVER_LETTER_ATTACHMENT_BYTES,
} from '../src/lib/cover-letters/types.ts';

const TEST_ENC_KEY = Buffer.alloc(32, 7).toString('base64');

function createStatefulDraftDb({
  connection = null,
  candidate = {
    id: 'cand-1',
    user_id: 'user-1',
    full_name: 'Jane Doe',
    primary_skills: 'TypeScript',
    confirmed_facts: { summary: 'TypeScript engineer' },
  },
  docs = [
    {
      id: 'doc-1',
      owner_id: 'user-1',
      candidate_id: 'cand-1',
      filename: 'Jane_Doe.pdf',
      object_path: 'user-1/doc-1/Jane_Doe.pdf',
      status: 'confirmed',
      created_at: '2026-12-01T00:00:00.000Z',
    },
  ],
  resumeBytes = Buffer.from('%PDF-1.4\nhello', 'utf8'),
  initialDraft = null,
} = {}) {
  let currentConnection = connection ? { ...connection } : null;
  let currentDraft = initialDraft ? { ...initialDraft } : null;
  const touchedTables = new Set();

  const db = {
    touchedTables,
    get connection() {
      return currentConnection;
    },
    get savedDraft() {
      return currentDraft;
    },
    from(table) {
      touchedTables.add(table);
      let pendingUpdate = null;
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
        update(values) {
          pendingUpdate = values;
          return builder;
        },
        async upsert(values) {
          if (table === 'cover_letter_drafts') {
            currentDraft = { id: currentDraft?.id || 'draft-row-1', ...values };
          }
          return { data: currentDraft, error: null };
        },
        async maybeSingle() {
          if (table === 'email_connections') return { data: currentConnection, error: null };
          if (table === 'cover_letter_drafts') return { data: currentDraft, error: null };
          if (table === 'candidates') return { data: candidate, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (pendingUpdate && table === 'email_connections' && currentConnection) {
            currentConnection = { ...currentConnection, ...pendingUpdate };
            return resolve({ data: [currentConnection], error: null });
          }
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
          async download() {
            if (!resumeBytes) return { data: null, error: new Error('Missing file') };
            return {
              data: {
                arrayBuffer: async () =>
                  resumeBytes.buffer.slice(
                    resumeBytes.byteOffset,
                    resumeBytes.byteOffset + resumeBytes.byteLength,
                  ),
              },
              error: null,
            };
          },
        };
      },
    },
  };

  return db;
}

function makeConnection(scopes) {
  return {
    id: 'conn-1',
    owner_id: 'user-1',
    provider: 'gmail',
    mailbox_email: 'jane@gmail.com',
    refresh_token_encrypted: encryptToken('refresh-tok-123', TEST_ENC_KEY),
    status: 'connected',
    last_error: null,
    granted_scopes: scopes,
  };
}

const testEmailConfig = () => ({
  clientId: 'cid',
  clientSecret: 'csecret',
  encryptionKey: TEST_ENC_KEY,
});

test('getCoverLetterDraftReadiness detects disconnected and legacy read-only Gmail connections', async () => {
  const disconnectedDb = createStatefulDraftDb({ connection: null });
  const r1 = await getCoverLetterDraftReadiness('user-1', 'job-1', {
    db: disconnectedDb,
    gmailConfigured: () => true,
  });
  assert.equal(r1.gmail.state, 'disconnected');
  assert.equal(r1.gmail.hasDraftPermission, false);

  const legacyReadOnlyDb = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE]),
  });
  const r2 = await getCoverLetterDraftReadiness('user-1', 'job-1', {
    db: legacyReadOnlyDb,
    gmailConfigured: () => true,
  });
  assert.equal(r2.gmail.state, 'connected_readonly');
  assert.equal(r2.gmail.hasDraftPermission, false);

  const emptyScopesDb = createStatefulDraftDb({
    connection: makeConnection([]),
  });
  const r3 = await getCoverLetterDraftReadiness('user-1', 'job-1', {
    db: emptyScopesDb,
    gmailConfigured: () => true,
  });
  assert.equal(r3.gmail.state, 'connected_readonly');
});

test('saveCoverLetterDraft creates draft, updates in place, falls back on 404, and never touches send or job status', async () => {
  const db = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]),
  });

  const apiCalls = [];
  let putShould404 = false;

  const mockFetch = async (url, init) => {
    const target = String(url);
    apiCalls.push({ method: init?.method || 'GET', target });
    assert.equal(target.includes('/send'), false);

    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    if (target.endsWith('/users/me/drafts') && init?.method === 'POST') {
      const count = apiCalls.filter((c) => c.method === 'POST' && c.target.endsWith('/drafts')).length;
      return new Response(
        JSON.stringify({ id: `draft-${count}`, message: { id: `msg-${count}` } }),
        { status: 200 },
      );
    }
    if (target.includes('/users/me/drafts/') && init?.method === 'PUT') {
      if (putShould404) {
        return new Response('Not found', { status: 404 });
      }
      return new Response(
        JSON.stringify({ id: 'draft-1', message: { id: 'msg-1-updated' } }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  // 1. Initial create without recipient email
  const created = await saveCoverLetterDraft(
    'user-1',
    'acme-eng',
    {
      subject: 'Application for Engineer at Acme',
      coverLetter: 'Dear Hiring Team,\n\nPlease consider my application for this Engineer role.',
      jobTitle: 'Engineer',
      companyName: 'Acme',
    },
    { db, fetchFn: mockFetch, readEmailConfig: testEmailConfig },
  );

  assert.equal(created.action, 'created');
  assert.equal(created.gmailDraftId, 'draft-1');
  assert.equal(created.hasAttachment, true);
  assert.equal(created.attachmentFilename, 'Jane_Doe_Resume.pdf');
  assert.equal(created.recipientIncluded, false);
  assert.ok(created.notes.some((n) => /empty|add the recipient/i.test(n)));
  assert.equal(db.touchedTables.has('job_submissions'), false);
  assert.equal(db.touchedTables.has('outside_jobs'), false);

  // 2. Subsequent save updates existing draft in place
  const updated = await saveCoverLetterDraft(
    'user-1',
    'acme-eng',
    {
      subject: 'Updated Subject',
      coverLetter: 'Dear Hiring Team,\n\nUpdated cover letter body with enough characters.',
      jobTitle: 'Engineer',
      companyName: 'Acme',
      recipientEmail: 'hr@acme.com',
      recipientName: 'Sam',
    },
    { db, fetchFn: mockFetch, readEmailConfig: testEmailConfig },
  );
  assert.equal(updated.action, 'updated');
  assert.equal(updated.recipientIncluded, true);
  assert.equal(updated.notes.length, 0);

  // 3. Fallback to create when Gmail returns 404 (draft deleted in Gmail)
  putShould404 = true;
  const recreated = await saveCoverLetterDraft(
    'user-1',
    'acme-eng',
    {
      subject: 'Recreated Subject',
      coverLetter: 'Dear Hiring Team,\n\nRecreated cover letter body with enough characters.',
      jobTitle: 'Engineer',
    },
    { db, fetchFn: mockFetch, readEmailConfig: testEmailConfig },
  );
  assert.equal(recreated.action, 'recreated');
  assert.equal(recreated.gmailDraftId, 'draft-2');
});

test('saveCoverLetterDraft prevents duplicate Gmail drafts during concurrent double-clicks', async () => {
  const db = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]),
  });

  let draftCreateCount = 0;
  let releaseDraftCall;
  const draftGate = new Promise((resolve) => {
    releaseDraftCall = resolve;
  });

  const slowFetch = async (url, init) => {
    const target = String(url);
    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    if (target.endsWith('/users/me/drafts') && init?.method === 'POST') {
      draftCreateCount++;
      await draftGate;
      return new Response(JSON.stringify({ id: 'draft-dedup', message: { id: 'msg-dedup' } }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected URL: ${target}`);
  };

  const payload = {
    subject: 'Application for Engineer',
    coverLetter: 'Dear Hiring Team,\n\nThis is a valid cover letter body for deduplication.',
    jobTitle: 'Engineer',
  };

  const firstPromise = saveCoverLetterDraft('user-1', 'dedup-job', payload, {
    db,
    fetchFn: slowFetch,
    readEmailConfig: testEmailConfig,
  });

  await new Promise((r) => setTimeout(r, 15));

  await assert.rejects(
    () =>
      saveCoverLetterDraft('user-1', 'dedup-job', payload, {
        db,
        fetchFn: slowFetch,
        readEmailConfig: testEmailConfig,
      }),
    (err) => err?.code === 'DRAFT_SAVE_IN_PROGRESS' && err?.status === 409,
  );

  releaseDraftCall();
  const firstResult = await firstPromise;
  assert.equal(firstResult.gmailDraftId, 'draft-dedup');
  assert.equal(draftCreateCount, 1);
});

test('saveCoverLetterDraft maps Gmail 403 insufficientPermissions to GMAIL_RECONNECT_REQUIRED', async () => {
  const db = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]),
  });

  const forbiddenFetch = async (url) => {
    const target = String(url);
    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'insufficientPermissions' } }),
      { status: 403 },
    );
  };

  await assert.rejects(
    () =>
      saveCoverLetterDraft(
        'user-1',
        'perm-job',
        {
          subject: 'Application',
          coverLetter: 'Dear Hiring Team,\n\nCover letter body with sufficient length.',
          jobTitle: 'Engineer',
        },
        { db, fetchFn: forbiddenFetch, readEmailConfig: testEmailConfig },
      ),
    (err) => err?.code === 'GMAIL_RECONNECT_REQUIRED' && err?.status === 409,
  );
  assert.equal(db.connection?.status, 'reconnect_required');
});

test('saveCoverLetterDraft allows missing-resume text-only draft with warning and blocks >18 MiB resume', async () => {
  const missingResumeDb = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]),
    docs: [],
  });
  const okFetch = async (url) => {
    if (String(url).includes('token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'draft-text', message: { id: 'msg-text' } }), {
      status: 200,
    });
  };
  const textOnly = await saveCoverLetterDraft(
    'user-1',
    'no-resume-job',
    {
      subject: 'Application',
      coverLetter: 'Dear Hiring Team,\n\nCover letter body without resume attachment.',
      jobTitle: 'Engineer',
    },
    { db: missingResumeDb, fetchFn: okFetch, readEmailConfig: testEmailConfig },
  );
  assert.equal(textOnly.hasAttachment, false);
  assert.ok(textOnly.warnings.some((w) => /no original pdf or docx/i.test(w)));

  const bigResumeDb = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]),
    resumeBytes: Buffer.concat([
      Buffer.from('%PDF-1.4\n', 'utf8'),
      Buffer.alloc(MAX_COVER_LETTER_ATTACHMENT_BYTES + 100, 0x41),
    ]),
  });
  await assert.rejects(
    () =>
      saveCoverLetterDraft(
        'user-1',
        'big-resume-job',
        {
          subject: 'Application',
          coverLetter: 'Dear Hiring Team,\n\nCover letter body with oversized attachment.',
          jobTitle: 'Engineer',
        },
        { db: bigResumeDb, fetchFn: okFetch, readEmailConfig: testEmailConfig },
      ),
    (err) => err?.code === 'RESUME_TOO_LARGE' && err?.status === 413,
  );
});

test('sendCoverLetterEmail sends directly via messages/send for both gmail.compose and gmail.send scopes', async () => {
  for (const scope of [GMAIL_COMPOSE_SCOPE, GMAIL_SEND_SCOPE]) {
    const db = createStatefulDraftDb({
      connection: makeConnection([GMAIL_READONLY_SCOPE, scope]),
    });
    const jobSlug = scope === GMAIL_COMPOSE_SCOPE ? 'send-job-compose' : 'send-job-send';

    const readiness = await getCoverLetterDraftReadiness('user-1', jobSlug, {
      db,
      gmailConfigured: () => true,
    });
    assert.equal(readiness.gmail.state, 'connected_drafts');
    assert.equal(readiness.gmail.hasSendPermission, true);
    db.touchedTables.clear();

    const apiCalls = [];
    const mockFetch = async (url, init) => {
      const target = String(url);
      apiCalls.push({ method: init?.method || 'GET', target, body: init?.body });
      assert.equal(target.includes('/drafts'), false);

      if (target.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'acc-send-1' }), { status: 200 });
      }
      if (target.endsWith('/users/me/messages/send') && init?.method === 'POST') {
        const parsedBody = JSON.parse(String(init.body));
        assert.equal(typeof parsedBody.raw, 'string');
        assert.ok(parsedBody.raw.length > 20);
        return new Response(
          JSON.stringify({ id: 'sent-msg-1', threadId: 'thread-1', labelIds: ['SENT'] }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${target}`);
    };

    const result = await sendCoverLetterEmail(
      'user-1',
      jobSlug,
      {
        subject: 'Application for Engineer at Acme',
        coverLetter: 'Dear Hiring Team,\n\nPlease consider my application for this Engineer role.',
        jobTitle: 'Engineer',
        companyName: 'Acme',
        recipientEmail: 'recruiter@acme.com',
        recipientName: 'Sam',
        clientRequestId: '11111111-1111-4111-8111-111111111111',
      },
      { db, fetchFn: mockFetch, readEmailConfig: testEmailConfig },
    );

    assert.equal(result.ok, true);
    assert.equal(result.gmailMessageId, 'sent-msg-1');
    assert.equal(result.gmailThreadId, 'thread-1');
    assert.equal(result.gmailSentUrl, 'https://mail.google.com/mail/u/0/#sent/sent-msg-1');
    assert.equal(result.recipientEmail, 'recruiter@acme.com');
    assert.equal(result.hasAttachment, true);
    assert.equal(result.attachmentFilename, 'Jane_Doe_Resume.pdf');
    assert.equal(db.touchedTables.has('cover_letter_drafts'), false);
    assert.equal(db.touchedTables.has('job_submissions'), false);
    assert.equal(db.touchedTables.has('outside_jobs'), false);
    assert.equal(
      apiCalls.filter((c) => c.target.endsWith('/users/me/messages/send')).length,
      1,
    );
  }
});

test('sendCoverLetterEmail requires recipientEmail and blocks concurrent double-sends', async () => {
  const db = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_SEND_SCOPE]),
  });

  await assert.rejects(
    () =>
      sendCoverLetterEmail(
        'user-1',
        'send-validation-job',
        {
          subject: 'Application',
          coverLetter: 'Dear Hiring Team,\n\nCover letter body with sufficient length.',
          jobTitle: 'Engineer',
          recipientEmail: '',
        },
        { db, readEmailConfig: testEmailConfig },
      ),
    (err) => err?.name === 'ZodError',
  );

  let sendCount = 0;
  let releaseSend;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });

  const slowSendFetch = async (url, init) => {
    const target = String(url);
    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    if (target.endsWith('/users/me/messages/send') && init?.method === 'POST') {
      sendCount++;
      await sendGate;
      return new Response(JSON.stringify({ id: 'sent-dedup-1', threadId: 'thread-dedup' }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected URL: ${target}`);
  };

  const payload = {
    subject: 'Application for Engineer',
    coverLetter: 'Dear Hiring Team,\n\nThis is a valid cover letter body for send deduplication.',
    jobTitle: 'Engineer',
    recipientEmail: 'hr@acme.com',
  };

  const firstPromise = sendCoverLetterEmail('user-1', 'send-dedup-job', payload, {
    db,
    fetchFn: slowSendFetch,
    readEmailConfig: testEmailConfig,
  });

  await new Promise((r) => setTimeout(r, 15));

  await assert.rejects(
    () =>
      sendCoverLetterEmail('user-1', 'send-dedup-job', payload, {
        db,
        fetchFn: slowSendFetch,
        readEmailConfig: testEmailConfig,
      }),
    (err) => err?.code === 'EMAIL_SEND_IN_PROGRESS' && err?.status === 409,
  );

  releaseSend();
  const firstResult = await firstPromise;
  assert.equal(firstResult.gmailMessageId, 'sent-dedup-1');
  assert.equal(sendCount, 1);
});

test('sendCoverLetterEmail maps Gmail 403 insufficientPermissions to GMAIL_RECONNECT_REQUIRED', async () => {
  const db = createStatefulDraftDb({
    connection: makeConnection([GMAIL_READONLY_SCOPE, GMAIL_SEND_SCOPE]),
  });

  const forbiddenFetch = async (url) => {
    const target = String(url);
    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-1' }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'insufficientPermissions' } }),
      { status: 403 },
    );
  };

  await assert.rejects(
    () =>
      sendCoverLetterEmail(
        'user-1',
        'send-perm-job',
        {
          subject: 'Application',
          coverLetter: 'Dear Hiring Team,\n\nCover letter body with sufficient length.',
          jobTitle: 'Engineer',
          recipientEmail: 'hr@acme.com',
        },
        { db, fetchFn: forbiddenFetch, readEmailConfig: testEmailConfig },
      ),
    (err) => err?.code === 'GMAIL_RECONNECT_REQUIRED' && err?.status === 409,
  );
  assert.equal(db.connection?.status, 'reconnect_required');
});
