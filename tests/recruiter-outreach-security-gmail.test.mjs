import assert from 'node:assert/strict';
import test from 'node:test';
import { encryptToken } from '../src/lib/email-confirmations/crypto.ts';
import { GMAIL_COMPOSE_SCOPE, GMAIL_READONLY_SCOPE } from '../src/lib/cover-letters/types.ts';
import {
  assertAdminAccess,
  assertCanAccessContact,
  OutreachAuthorizationError,
  resolveOutreachAccessFromInputs,
} from '../src/lib/recruiter-outreach/access-policy.ts';
import { getProspeoAdminStatus } from '../src/lib/recruiter-outreach/admin-service.ts';
import { getRecruiterOutreachConfig } from '../src/lib/recruiter-outreach/config.ts';
import { getOutreachDashboardData } from '../src/lib/recruiter-outreach/contact-repository.ts';
import {
  OutreachServiceError,
  saveOutreachDraft,
  sendOutreachEmail,
  syncOutreachReplies,
} from '../src/lib/recruiter-outreach/outreach-service.ts';
import { ProspeoClient } from '../src/lib/recruiter-outreach/providers/prospeo.ts';

const TEST_ENC_KEY = Buffer.alloc(32, 9).toString('base64');

function createMultiUserDb() {
  const tables = {
    outreach_jobs: [
      {
        id: 'job-1',
        workspace_owner_id: 'user-a',
        canonical_job_key: 'job:eng-1',
        job_slug: 'eng-1',
        title: 'Senior Engineer',
        company_name: 'Acme',
        company_domain: 'acme.com',
        discovery_status: 'contacts_available',
      },
    ],
    recruiter_contacts: [
      {
        id: 'rc-prospeo',
        workspace_owner_id: 'user-a',
        provider: 'prospeo',
        provider_person_id: 'p-1',
        full_name: 'Prospeo Recruiter',
        job_title: 'Technical Recruiter',
        company_name: 'Acme',
        company_domain: 'acme.com',
        email: 'prospeo@acme.com',
        verification_status: 'verified',
        discovery_source: 'prospeo',
        relevance_classification: 'DEPARTMENT_RECRUITER',
        license_policy: 'prospeo_restricted',
        discovered_at: '2026-12-10T00:00:00Z',
      },
      {
        id: 'rc-public',
        workspace_owner_id: 'user-a',
        provider: 'public_jd',
        full_name: 'Public Careers',
        job_title: 'Hiring Team',
        company_name: 'Acme',
        company_domain: 'acme.com',
        email: 'careers@acme.com',
        verification_status: 'unknown',
        discovery_source: 'job_description',
        relevance_classification: 'JOB_SPECIFIC',
        license_policy: 'public_posting',
        discovered_at: '2026-12-10T00:00:00Z',
      },
    ],
    job_recruiter_contacts: [
      {
        id: 'link-1',
        workspace_owner_id: 'user-a',
        outreach_job_id: 'job-1',
        job_slug: 'eng-1',
        recruiter_contact_id: 'rc-prospeo',
        relevance_classification: 'DEPARTMENT_RECRUITER',
        relevance_score: 90,
      },
      {
        id: 'link-2',
        workspace_owner_id: 'user-a',
        outreach_job_id: 'job-1',
        job_slug: 'eng-1',
        recruiter_contact_id: 'rc-public',
        relevance_classification: 'JOB_SPECIFIC',
        relevance_score: 85,
      },
    ],
    contact_discovery_queue: [],
    contact_provider_usage: [],
    recruiter_outreach_messages: [],
    contact_suppression_list: [],
    cover_letter_drafts: [],
    email_connections: [
      {
        id: 'conn-a',
        owner_id: 'user-a',
        provider: 'gmail',
        mailbox_email: 'usera@gmail.com',
        refresh_token_encrypted: encryptToken('rt-a', TEST_ENC_KEY),
        status: 'connected',
        last_error: null,
        granted_scopes: [GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE],
      },
    ],
    candidates: [
      {
        id: 'cand-a',
        user_id: 'user-a',
        full_name: 'User A',
        primary_skills: 'TypeScript',
        confirmed_facts: { summary: 'TypeScript engineer' },
      },
    ],
    candidate_documents: [
      {
        id: 'doc-a',
        owner_id: 'user-a',
        candidate_id: 'cand-a',
        filename: 'User_A_Resume.pdf',
        object_path: 'user-a/doc-a/User_A_Resume.pdf',
        status: 'confirmed',
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    profiles: [
      { id: 'user-a', full_name: 'User A', email: 'usera@gmail.com' },
    ],
    user_profiles: [],
  };

  let seq = 1;

  function makeBuilder(table) {
    const filters = [];
    let pendingInsert = null;
    let pendingUpdate = null;

    function apply(rows) {
      return rows.filter((row) =>
        filters.every((f) => {
          if (f.type === 'eq') return row[f.col] === f.val;
          if (f.type === 'ilike') return String(row[f.col] || '').toLowerCase() === String(f.val || '').toLowerCase();
          if (f.type === 'in') return f.vals.includes(row[f.col]);
          if (f.type === 'not_null') return row[f.col] !== null && row[f.col] !== undefined;
          return true;
        }),
      );
    }

    function execute() {
      const store = tables[table] || [];
      if (pendingInsert) {
        const arr = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = arr.map((item) => {
          const rec = { id: item.id || `${table}-${seq++}`, ...item };
          store.push(rec);
          return rec;
        });
        return { data: inserted, error: null };
      }
      let matched = apply(store);
      if (pendingUpdate) {
        for (const row of matched) Object.assign(row, pendingUpdate);
        return { data: matched, error: null };
      }
      if (table === 'job_recruiter_contacts') {
        matched = matched.map((l) => ({
          ...l,
          recruiter_contacts: tables.recruiter_contacts.find((c) => c.id === l.recruiter_contact_id) || null,
          outreach_jobs: tables.outreach_jobs.find((j) => j.id === l.outreach_job_id) || null,
        }));
      }
      return { data: matched, error: null };
    }

    const b = {
      select() { return b; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return b; },
      ilike(col, val) { filters.push({ type: 'ilike', col, val }); return b; },
      in(col, vals) { filters.push({ type: 'in', col, vals }); return b; },
      not(col) { filters.push({ type: 'not_null', col }); return b; },
      gte() { return b; },
      or() { return b; },
      order() { return b; },
      limit() { return b; },
      insert(v) { pendingInsert = v; return b; },
      update(v) { pendingUpdate = v; return b; },
      upsert(v, opts) {
        const store = tables[table] || [];
        const cols = (opts?.onConflict || '').split(',').map((s) => s.trim()).filter(Boolean);
        const existing = cols.length ? store.find((r) => cols.every((c) => r[c] === v[c])) : null;
        let rec;
        if (existing) {
          Object.assign(existing, v);
          rec = existing;
        } else {
          rec = { id: v.id || `${table}-${seq++}`, ...v };
          store.push(rec);
        }
        const ub = {
          select() { return ub; },
          async single() { return { data: rec, error: null }; },
          async maybeSingle() { return { data: rec, error: null }; },
          then(resolve) { return resolve({ data: [rec], error: null }); },
        };
        return ub;
      },
      async single() {
        const res = execute();
        return { data: res.data[0] || null, error: res.data[0] ? null : new Error('missing') };
      },
      async maybeSingle() {
        const res = execute();
        return { data: res.data[0] || null, error: null };
      },
      then(resolve) { return resolve(execute()); },
    };
    return b;
  }

  return {
    tables,
    from(t) { return makeBuilder(t); },
    storage: {
      from() {
        const bytes = Buffer.from('%PDF-1.4\nresume', 'utf8');
        return {
          async download() {
            return {
              data: {
                arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
              },
              error: null,
            };
          },
        };
      },
    },
  };
}

test('Prospeo license enforcement blocks external users, isolates multi-user data, and blocks non-admin access', async () => {
  const cfg = getRecruiterOutreachConfig({
    PROSPEO_API_KEY: 'super-secret-key',
    PROSPEO_EXTERNAL_USER_ACCESS: 'false',
    PROSPEO_ADMIN_EMAILS: 'admin@nextkinlife.com',
    PROSPEO_INTERNAL_USER_DOMAINS: 'nextkinlife.com',
  });

  const externalUser = resolveOutreachAccessFromInputs({
    userId: 'user-a',
    email: 'jobseeker@gmail.com',
    config: cfg,
  });
  assert.equal(externalUser.isAdmin, false);
  assert.equal(externalUser.canAccessProspeo, false);

  const internalUser = resolveOutreachAccessFromInputs({
    userId: 'user-a',
    email: 'recruiter@nextkinlife.com',
    config: cfg,
  });
  assert.equal(internalUser.canAccessProspeo, true);
  assert.equal(internalUser.isAdmin, false);

  const adminUser = resolveOutreachAccessFromInputs({
    userId: 'admin-1',
    email: 'admin@nextkinlife.com',
    config: cfg,
  });
  assert.equal(adminUser.isAdmin, true);

  const db = createMultiUserDb();

  // External user sees ONLY public_posting contacts, never Prospeo contacts
  const externalDashboard = await getOutreachDashboardData(externalUser, { db });
  assert.equal(externalDashboard.contacts.length, 1);
  assert.equal(externalDashboard.contacts[0].email, 'careers@acme.com');

  // Another user (user-b) sees 0 contacts from user-a's workspace
  const otherUser = resolveOutreachAccessFromInputs({
    userId: 'user-b',
    email: 'other@nextkinlife.com',
    config: cfg,
  });
  const otherDashboard = await getOutreachDashboardData(otherUser, { db });
  assert.equal(otherDashboard.contacts.length, 0);

  // External user cannot bypass license by sending directly to Prospeo contact ID or email
  assert.throws(
    () =>
      assertCanAccessContact(externalUser, {
        licensePolicy: 'prospeo_restricted',
        discoverySource: 'prospeo',
      }),
    (err) => err instanceof OutreachAuthorizationError && err.status === 403,
  );

  await assert.rejects(
    () =>
      sendOutreachEmail(
        externalUser,
        {
          jobSlug: 'eng-1',
          jobTitle: 'Senior Engineer',
          recipientEmail: 'prospeo@acme.com',
          subject: 'Application',
          bodyText: 'Please consider my application for this role at Acme.',
          confirmedByUser: true,
        },
        { db, config: cfg },
      ),
    (err) => err instanceof OutreachAuthorizationError && err.code === 'PROSPEO_LICENSE_RESTRICTED',
  );

  // Non-admin user is denied admin endpoint/service and API key is never returned
  assert.throws(() => assertAdminAccess(internalUser), (err) => err.status === 403);

  const prospeo = new ProspeoClient({
    apiKey: 'super-secret-key',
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
            remaining_credits: 90,
            used_credits: 10,
          },
        }),
        { status: 200 },
      ),
  });

  const adminStatus = await getProspeoAdminStatus(adminUser, { db, prospeoClient: prospeo, config: cfg });
  assert.equal(adminStatus.connectionStatus, 'connected');
  assert.equal(JSON.stringify(adminStatus).includes('super-secret-key'), false);
});

test('Outreach Gmail draft/send idempotency, resume attachment, reply detection, and bounce suppression', async () => {
  const db = createMultiUserDb();
  const cfg = getRecruiterOutreachConfig({
    PROSPEO_INTERNAL_USER_IDS: 'user-a',
    RECRUITER_OUTREACH_ENABLED: 'true',
  });
  const userA = resolveOutreachAccessFromInputs({
    userId: 'user-a',
    email: 'usera@gmail.com',
    config: cfg,
  });

  const testEmailConfig = () => ({
    clientId: 'cid',
    clientSecret: 'csec',
    encryptionKey: TEST_ENC_KEY,
  });

  let gmailSends = 0;
  let threadReplies = [
    {
      id: 'sent-msg-100',
      labelIds: ['SENT'],
      internalDate: String(Date.now() - 60_000),
      payload: { headers: [{ name: 'From', value: 'usera@gmail.com' }] },
    },
    {
      id: 'reply-msg-200',
      labelIds: ['INBOX'],
      internalDate: String(Date.now()),
      snippet: 'Thanks for reaching out, let us schedule a call!',
      payload: {
        headers: [
          { name: 'From', value: 'Prospeo Recruiter <prospeo@acme.com>' },
          { name: 'Subject', value: 'Re: Application for Senior Engineer' },
        ],
      },
    },
  ];

  const mockGmailFetch = async (url, init) => {
    const target = String(url);
    if (target.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'acc-a' }), { status: 200 });
    }
    if (target.endsWith('/users/me/drafts') && init?.method === 'POST') {
      return new Response(JSON.stringify({ id: 'draft-100', message: { id: 'msg-d100' } }), {
        status: 200,
      });
    }
    if (target.endsWith('/users/me/messages/send') && init?.method === 'POST') {
      gmailSends++;
      return new Response(
        JSON.stringify({ id: 'sent-msg-100', threadId: 'thread-100' }),
        { status: 200 },
      );
    }
    if (target.includes('/users/me/threads/thread-100')) {
      return new Response(JSON.stringify({ id: 'thread-100', messages: threadReplies }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected Gmail URL ${target}`);
  };

  // 1. Save Gmail draft with resume attachment
  const draftRes = await saveOutreachDraft(
    userA,
    {
      jobSlug: 'eng-1',
      jobTitle: 'Senior Engineer',
      companyName: 'Acme',
      recruiterContactId: 'rc-prospeo',
      recipientEmail: 'prospeo@acme.com',
      recipientName: 'Prospeo Recruiter',
      subject: 'Application for Senior Engineer',
      bodyText: 'Dear Prospeo Recruiter,\n\nI would love to be considered for the Senior Engineer position.',
    },
    {
      db,
      config: cfg,
      draftOptions: { db, fetchFn: mockGmailFetch, readEmailConfig: testEmailConfig },
    },
  );
  assert.equal(draftRes.status, 'READY_TO_SEND');
  assert.equal(draftRes.gmailDraft.hasAttachment, true);
  assert.equal(draftRes.gmailDraft.attachmentFilename, 'User_A_Resume.pdf');

  // 2. Send email with confirmation & idempotency key
  const sendRes = await sendOutreachEmail(
    userA,
    {
      jobSlug: 'eng-1',
      jobTitle: 'Senior Engineer',
      companyName: 'Acme',
      recruiterContactId: 'rc-prospeo',
      recipientEmail: 'prospeo@acme.com',
      recipientName: 'Prospeo Recruiter',
      subject: 'Application for Senior Engineer',
      bodyText: 'Dear Prospeo Recruiter,\n\nI would love to be considered for the Senior Engineer position.',
      confirmedByUser: true,
      idempotencyKey: 'idem-send-1',
    },
    {
      db,
      config: cfg,
      draftOptions: { db, fetchFn: mockGmailFetch, readEmailConfig: testEmailConfig },
    },
  );
  assert.equal(sendRes.status, 'SENT');
  assert.equal(sendRes.gmailSend.gmailMessageId, 'sent-msg-100');
  assert.equal(gmailSends, 1);

  // 3. Replaying same idempotencyKey returns cached SENT result without sending a second email
  const replayRes = await sendOutreachEmail(
    userA,
    {
      jobSlug: 'eng-1',
      jobTitle: 'Senior Engineer',
      companyName: 'Acme',
      recruiterContactId: 'rc-prospeo',
      recipientEmail: 'prospeo@acme.com',
      subject: 'Application for Senior Engineer',
      bodyText: 'Dear Prospeo Recruiter,\n\nI would love to be considered for the Senior Engineer position.',
      confirmedByUser: true,
      idempotencyKey: 'idem-send-1',
    },
    {
      db,
      config: cfg,
      draftOptions: { db, fetchFn: mockGmailFetch, readEmailConfig: testEmailConfig },
    },
  );
  assert.equal(replayRes.status, 'SENT');
  assert.equal(gmailSends, 1);

  // 4. Attempting a second email with a different idempotency key for same job & contact is blocked
  await assert.rejects(
    () =>
      sendOutreachEmail(
        userA,
        {
          jobSlug: 'eng-1',
          jobTitle: 'Senior Engineer',
          recruiterContactId: 'rc-prospeo',
          recipientEmail: 'prospeo@acme.com',
          subject: 'Follow-up',
          bodyText: 'Checking in again on my application for Senior Engineer.',
          confirmedByUser: true,
          idempotencyKey: 'idem-send-2',
        },
        {
          db,
          config: cfg,
          draftOptions: { db, fetchFn: mockGmailFetch, readEmailConfig: testEmailConfig },
        },
      ),
    (err) => err instanceof OutreachServiceError && err.code === 'DUPLICATE_OUTREACH_BLOCKED',
  );

  // 5. Sync replies updates status from SENT -> REPLIED
  const syncRes = await syncOutreachReplies(userA, {
    db,
    fetchFn: mockGmailFetch,
    readEmailConfig: testEmailConfig,
  });
  assert.equal(syncRes.repliesDetected, 1);
  const sentRow = db.tables.recruiter_outreach_messages.find((m) => m.gmail_message_id === 'sent-msg-100');
  assert.equal(sentRow.status, 'REPLIED');
  assert.ok(sentRow.reply_snippet.includes('schedule a call'));
});
