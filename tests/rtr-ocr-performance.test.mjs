import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { loadRouteModule } from './helpers/module-loader.mjs';
import { toIsoDate, todayIsoDate } from '../src/lib/submissions/rtr-dates.ts';
import { filterAgreements, buildRtrMetadataTag, parseRtrMetadata, stripRtrMetadata } from '../src/lib/submissions/rtr-metadata.ts';

test('agreement filtering combines status, candidate and legacy metadata without mutating the list', () => {
  const rows = [
    { rtr_status: 'signed', candidate: { email: 'A@example.test' } },
    { rtr_status: 'received', candidate_name: 'Jane', vendor_name: 'Example' },
  ];
  assert.deepEqual(filterAgreements(rows, 'signed', ' EXAMPLE '), [rows[0]]);
  assert.deepEqual(filterAgreements(rows, 'all', 'jane'), [rows[1]]);
  assert.equal(filterAgreements(rows, null, null), rows);
});

const sample = [
  'RIGHT TO REPRESENT (RTR) AGREEMENT',
  'Date: 2026-12-02',
  'Candidate Name: Jane Doe',
  'Candidate Email: candidate@example.test',
  'Vendor Company: Example Staffing LLC',
  'Vendor Contact: Alex Recruiter (recruiter@example.test, 512-555-0199)',
  'Client Company: Client Systems Inc',
  'Job Title: Senior Engineer',
  'Rate: $85/hr W2',
  'Representation Clause: Exclusive right to represent candidate for 30 days.',
  'Status: Electronically Signed by Jane Doe on 2026-12-02',
].join('\n');

test('readable labeled RTR uses local extraction, with AI reserved for ambiguous text', async () => {
  let providerCalls = 0;
  let text = sample;
  const fakeClient = {
    generateChatCompletion: async () => ({
      text: JSON.stringify({ candidate_name: 'AI fallback' }),
    }),
  };
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'fixture';
  try {
    const { POST } = loadRouteModule('src/app/api/rtr/ocr/route', {
      '@/lib/http/protected-route': { protectedRoute: async (_request, handler) => Response.json(await handler()) },
      '@/lib/db/admin': {},
      '@/lib/ai/autofill-orchestrator': {
        resolveProviderClient: async () => {
          providerCalls++;
          return fakeClient;
        },
      },
      '@/lib/resumes/validation': { readResume: async () => ({ text }) },
      '@/lib/submissions/rtr-dates': { toIsoDate, todayIsoDate },
      zod: { z },
    });
    const invoke = async () => {
      const form = new FormData();
      form.set('file', new File(['fixture'], 'rtr.pdf', { type: 'application/pdf' }));
      return (await POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form }))).json();
    };
    const { extracted } = await invoke();
    assert.equal(providerCalls, 0);
    assert.equal(extracted.candidate_name, 'Jane Doe');
    assert.equal(extracted.vendor_contact_email, 'recruiter@example.test');
    assert.equal(extracted.company_name, 'Client Systems Inc');
    assert.equal(extracted.rtr_status, 'signed');
    assert.equal(extracted.hourly_rate, '85');
    assert.equal(extracted.rtr_date, '2026-12-02');

    text += '\nAdditional terms: This needs review.';
    assert.equal((await invoke()).extracted.candidate_name, 'AI fallback');
    assert.equal(providerCalls, 1);
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
});

test('an RTR record without a stored attachment returns 404', async () => {
  class CaptureError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const { GET } = loadRouteModule('src/app/api/rtr/[id]/document/route', {
    '@/lib/http/protected-route': {
      async protectedRoute(_request, handler) {
        try {
          return Response.json(await handler({ id: 'owner' }));
        } catch (error) {
          return Response.json({ error: error.message }, { status: error.status });
        }
      },
    },
    '@/lib/db/admin': {
      CaptureError,
      database: () => ({
        from: () => ({
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return { data: { id: 'agreement', candidate_id: 'candidate', document_url: null, base64: null } };
          },
        }),
      }),
    },
    '@/lib/resumes/repository': { candidateAccess: async () => {} },
    '@/lib/submissions/rtr-metadata': {},
    '@/lib/submissions/rtr-id': { sanitizeRtrId: (id) => id },
  });
  const response = await GET(new Request('https://example.test/api/rtr/agreement/document'), {
    params: Promise.resolve({ id: 'agreement' }),
  });
  assert.equal(response.status, 404);
});

test('image OCR extracts recruiter email screenshots and leaves unreadable files blank', async () => {
  let text = [
    'Please confirm the details regarding the submission of ConsultantJANE',
    'MORGAN for Cleaning and Sterilization Technician',
    'position with ClientCo, located in Cincinnati,',
    'OH (Onsite)',
    '1. Rate: $25/hr on C2C (inclusive of VMS 5%)',
    'Thanks,',
    'Alex Recruiter',
    'Example Staffing LLC + Cincinnati, Ohio',
    '+1 (602) 555-0123 *124',
  ].join('\n');
  class CaptureError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const { POST } = loadRouteModule('src/app/api/rtr/ocr/route', {
    '@/lib/http/protected-route': {
      async protectedRoute(_request, handler) {
        try {
          return Response.json(await handler());
        } catch (error) {
          return Response.json({ error: error.message }, { status: error.status });
        }
      },
    },
    '@/lib/db/admin': { CaptureError },
    '@/lib/ai/config': { getAIModel: () => 'text-only' },
    '@/lib/resumes/validation': {},
    '@/lib/submissions/rtr-dates': { toIsoDate },
    '@/lib/submissions/rtr-image-ocr': { readRtrImage: async () => text },
    openai: { default: class { constructor() { assert.fail('Local extraction needs no AI call'); } } },
    zod: { z },
  });
  const invoke = () => {
    const form = new FormData();
    form.set('file', new File(['image'], 'WhatsApp Image 2026.jpeg', { type: 'image/jpeg' }));
    return POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form }));
  };
  const response = await invoke();
  assert.equal(response.status, 200);
  const { extracted } = await response.json();
  assert.equal(extracted.candidate_name, 'JANE MORGAN');
  assert.equal(extracted.company_name, 'ClientCo');
  assert.equal(extracted.job_title, 'Cleaning and Sterilization Technician');
  assert.equal(extracted.vendor_name, 'Example Staffing LLC');
  assert.equal(extracted.vendor_contact_phone, '+1 (602) 555-0123 ext. 124');
  assert.equal(extracted.hourly_rate, '25');
  assert.equal(extracted.notes, 'Rate basis: C2C');
  assert.equal(extracted.rtr_type, 'c2c');
  assert.equal(extracted.vendor_contact_email, null);
  assert.equal(extracted.rtr_date, null);

  text = text.replace('on C2C', 'on W2');
  assert.equal((await (await invoke()).json()).extracted.rtr_type, 'w2');
  text = '';
  const unreadable = await invoke();
  assert.equal(unreadable.status, 422);
  assert.match((await unreadable.json()).error, /No readable text/);
});

test('AI OCR tolerates numeric rates and null enum/array fields', async () => {
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'fixture';
  try {
    const fakeClient = {
      generateChatCompletion: async () => ({
        text: JSON.stringify({
          candidate_name: 'Rahul Sharma',
          company_name: 'JPMorgan Chase',
          job_title: 'Senior Java Developer',
          vendor_name: 'Apex Systems',
          vendor_contact_email: 'sarah@apex.test',
          detected_companies: null,
          rtr_type: null,
          rtr_status: 'Signed',
          hourly_rate: 85,
          daily_rate: '$680/day',
          currency: null,
        }),
      }),
    };
    const { POST } = loadRouteModule('src/app/api/rtr/ocr/route', {
      '@/lib/http/protected-route': {
        protectedRoute: async (_request, handler) => Response.json(await handler()),
      },
      '@/lib/db/admin': {},
      '@/lib/ai/autofill-orchestrator': { resolveProviderClient: async () => fakeClient },
      '@/lib/resumes/validation': {},
      '@/lib/submissions/rtr-dates': { toIsoDate },
      '@/lib/submissions/rtr-image-ocr': {
        readRtrImage: async () => 'Right to Represent authorization for Rahul Sharma at JPMorgan Chase.',
      },
      zod: { z },
    });
    const form = new FormData();
    form.set('file', new File(['img'], 'rtr.jpg', { type: 'image/jpeg' }));
    const res = await POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form }));
    assert.equal(res.status, 200);
    const { extracted } = await res.json();
    assert.equal(extracted.candidate_name, 'Rahul Sharma');
    assert.equal(extracted.company_name, 'JPMorgan Chase');
    assert.equal(extracted.hourly_rate, '85');
    assert.equal(extracted.daily_rate, '680');
    assert.equal(extracted.rtr_type, 'vendor_rtr');
    assert.equal(extracted.rtr_status, 'signed');
    assert.equal(extracted.currency, 'USD');
    assert.deepEqual(extracted.detected_companies, ['JPMorgan Chase', 'Apex Systems']);
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
});

test('RTR deployment includes the binary for every installed Tesseract CPU variant', async () => {
  const { readdirSync } = await import('node:fs');
  const path = await import('node:path');
  const { default: config } = loadRouteModule('next.config', { path, dotenv: { config() {} } });
  const patterns = config.outputFileTracingIncludes['/api/rtr/ocr'];
  const core = './node_modules/tesseract.js-core';
  const binaries = readdirSync(core).filter((file) => file.endsWith('.wasm'));
  assert.ok(binaries.length);
  for (const file of binaries) {
    assert.ok(patterns.some((pattern) => path.matchesGlob(core + '/' + file, pattern)), file);
  }
});

test('readRtrImage resolves an existing traineddata directory without require.resolve', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tesseract = await import('tesseract.js');
  const engData = (await import('@tesseract.js-data/eng')).default;

  let capturedLangPath = '';
  const { readRtrImage } = loadRouteModule('src/lib/submissions/rtr-image-ocr', {
    'node:fs': fs,
    'node:path': path,
    '@tesseract.js-data/eng': engData,
    'tesseract.js': {
      OEM: tesseract.OEM,
      PSM: tesseract.PSM,
      createWorker: async (_lang, _oem, opts) => {
        capturedLangPath = opts.langPath;
        return {
          setParameters: async () => {},
          recognize: async () => ({ data: { text: 'Sample OCR text' } }),
          terminate: async () => {},
        };
      },
    },
  });

  const text = await readRtrImage(Buffer.from('fake-img'), new AbortController().signal);
  assert.equal(text, 'Sample OCR text');
  assert.ok(
    fs.existsSync(path.join(capturedLangPath, 'eng.traineddata.gz')),
    `Expected traineddata at ${capturedLangPath}`,
  );
});

test('DELETE /api/rtr/[id] delegates to atomic delete_rtr_agreement RPC across PGlite failure, ownership, and legacy schemas', async (t) => {
  const { readFileSync } = await import('node:fs');
  const { PGlite } = await import('@electric-sql/pglite');

  class CaptureError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }

  const actorId = '00000000-0000-4000-8000-000000000001';
  const otherActorId = '00000000-0000-4000-8000-000000000099';
  const candId = '33333333-3333-4333-8333-333333333333';
  const rtrId = '11111111-1111-4111-8111-111111111111';
  const subId = '22222222-2222-4222-8222-222222222222';
  const newerRtrId = '44444444-4444-4444-8444-444444444444';
  const migrationSql = readFileSync(
    new URL('../supabase/migrations/20261203093000_atomic_rtr_delete.sql', import.meta.url),
    'utf8'
  );

  async function setupDb(withRtrDocColumn = true) {
    const pg = new PGlite();
    t.after(() => pg.close());
    await pg.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'active',
        role text NOT NULL DEFAULT 'candidate',
        email text
      );
      CREATE TABLE public.candidates (
        id uuid PRIMARY KEY,
        user_id uuid,
        email text,
        full_name text
      );
      CREATE TABLE public.job_submissions (
        id uuid PRIMARY KEY,
        candidate_id uuid NOT NULL,
        company_name text NOT NULL DEFAULT 'CloudScale',
        job_title text NOT NULL DEFAULT 'Engineer',
        notes text,
        ${withRtrDocColumn ? 'rtr_document jsonb,' : ''}
        submission_date date NOT NULL DEFAULT CURRENT_DATE,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.rtr_documents (
        id uuid PRIMARY KEY,
        submission_id uuid NOT NULL,
        candidate_id uuid NOT NULL,
        filename text NOT NULL DEFAULT 'rtr.pdf',
        mime_type text NOT NULL DEFAULT 'application/pdf',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.candidate_actor_can_access(p_actor uuid, p_candidate uuid)
      RETURNS boolean
      LANGUAGE sql
      AS $$
        SELECT EXISTS (
          SELECT 1
          FROM public.profiles actor
          JOIN public.candidates candidate ON candidate.id = p_candidate
          WHERE actor.id = p_actor
            AND actor.status = 'active'
            AND (candidate.user_id = actor.id OR lower(COALESCE(candidate.email, '')) = lower(COALESCE(actor.email, '')))
        );
      $$;
    `);
    await pg.exec(migrationSql);
    await pg.query(
      "INSERT INTO public.profiles (id, status, role, email) VALUES ($1, 'active', 'candidate', 'owner@example.test'), ($2, 'active', 'candidate', 'other@example.test')",
      [actorId, otherActorId]
    );
    await pg.query(
      "INSERT INTO public.candidates (id, user_id, email, full_name) VALUES ($1, $2, 'owner@example.test', 'Owner Candidate')",
      [candId, actorId]
    );
    return pg;
  }

  function makeDeleteRoute(pg, callerActorId) {
    const db = {
      async rpc(fnName, params) {
        assert.equal(fnName, 'delete_rtr_agreement');
        try {
          const res = await pg.query('SELECT public.delete_rtr_agreement($1::uuid, $2::text) AS result', [
            params.p_actor,
            params.p_agreement_id,
          ]);
          return { data: res.rows[0]?.result ?? null, error: null };
        } catch (err) {
          return {
            data: null,
            error: {
              message: err?.message || String(err),
              code: err?.code,
            },
          };
        }
      },
    };
    const { DELETE } = loadRouteModule('src/app/api/rtr/[id]/route', {
      '@/lib/http/protected-route': {
        async protectedRoute(_request, handler) {
          try {
            return Response.json(await handler({ id: callerActorId, email: 'owner@example.test' }));
          } catch (error) {
            return Response.json({ error: error.message }, { status: error.status || 500 });
          }
        },
      },
      '@/lib/db/admin': {
        CaptureError,
        database: () => db,
        checkDb: (error) => {
          if (error) throw new CaptureError(error.message, 500);
        },
      },
      '@/lib/resumes/repository': { candidateAccess: async () => {} },
      '@/lib/submissions/rtr-metadata': { filterAgreements, buildRtrMetadataTag, parseRtrMetadata, stripRtrMetadata },
      '@/lib/submissions/rtr-id': { sanitizeRtrId: (id) => id },
      zod: { z },
    });
    return DELETE;
  }

  // Case 1: submission UPDATE fails -> whole transaction rolls back, both rows stay intact.
  {
    const pg = await setupDb(true);
    const taggedNotes = `User note\n\n${buildRtrMetadataTag({ id: rtrId, company_name: 'CloudScale' })}`;
    await pg.query(
      'INSERT INTO public.job_submissions (id, candidate_id, notes, rtr_document) VALUES ($1, $2, $3, $4)',
      [subId, candId, taggedNotes, JSON.stringify({ id: rtrId, company_name: 'CloudScale' })]
    );
    await pg.query('INSERT INTO public.rtr_documents (id, submission_id, candidate_id) VALUES ($1, $2, $3)', [
      rtrId,
      subId,
      candId,
    ]);
    await pg.exec(`
      CREATE FUNCTION public.fail_sub_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated submission update failure'; END; $$;
      CREATE TRIGGER trg_fail_sub_update BEFORE UPDATE ON public.job_submissions FOR EACH ROW EXECUTE FUNCTION public.fail_sub_update();
    `);

    const DELETE = makeDeleteRoute(pg, actorId);
    const failRes = await DELETE(new Request(`https://example.test/api/rtr/${rtrId}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: rtrId }),
    });
    assert.equal(failRes.status, 500);
    assert.equal((await pg.query('SELECT id FROM public.rtr_documents WHERE id = $1', [rtrId])).rows.length, 1);
    const subRow = (await pg.query('SELECT notes, rtr_document FROM public.job_submissions WHERE id = $1', [subId])).rows[0];
    assert.equal(parseRtrMetadata(subRow.notes)?.id, rtrId);
    assert.equal(subRow.rtr_document?.id, rtrId);
  }

  // Case 2: rtr_documents DELETE fails -> submission cleanup rolls back too!
  {
    const pg = await setupDb(true);
    const taggedNotes = `User note\n\n${buildRtrMetadataTag({ id: rtrId, company_name: 'CloudScale' })}`;
    await pg.query(
      'INSERT INTO public.job_submissions (id, candidate_id, notes, rtr_document) VALUES ($1, $2, $3, $4)',
      [subId, candId, taggedNotes, JSON.stringify({ id: rtrId, company_name: 'CloudScale' })]
    );
    await pg.query('INSERT INTO public.rtr_documents (id, submission_id, candidate_id) VALUES ($1, $2, $3)', [
      rtrId,
      subId,
      candId,
    ]);
    await pg.exec(`
      CREATE FUNCTION public.fail_doc_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated document delete failure'; END; $$;
      CREATE TRIGGER trg_fail_doc_delete BEFORE DELETE ON public.rtr_documents FOR EACH ROW EXECUTE FUNCTION public.fail_doc_delete();
    `);

    const DELETE = makeDeleteRoute(pg, actorId);
    const failRes = await DELETE(new Request(`https://example.test/api/rtr/${rtrId}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: rtrId }),
    });
    assert.equal(failRes.status, 500);
    assert.equal((await pg.query('SELECT id FROM public.rtr_documents WHERE id = $1', [rtrId])).rows.length, 1);
    const subRow = (await pg.query('SELECT notes, rtr_document FROM public.job_submissions WHERE id = $1', [subId])).rows[0];
    assert.equal(parseRtrMetadata(subRow.notes)?.id, rtrId);
    assert.equal(subRow.rtr_document?.id, rtrId);
  }

  // Case 3: Wrong actor is denied, pointer mismatch leaves newer submission metadata untouched,
  // and normal + legacy schemas both clean up metadata while preserving ordinary user notes.
  for (const withRtrDocColumn of [true, false]) {
    const pg = await setupDb(withRtrDocColumn);
    const taggedNotes = `User note\n\n${buildRtrMetadataTag({ id: rtrId, company_name: 'CloudScale' })}`;
    if (withRtrDocColumn) {
      await pg.query(
        'INSERT INTO public.job_submissions (id, candidate_id, notes, rtr_document) VALUES ($1, $2, $3, $4)',
        [subId, candId, taggedNotes, JSON.stringify({ id: rtrId, company_name: 'CloudScale' })]
      );
    } else {
      await pg.query('INSERT INTO public.job_submissions (id, candidate_id, notes) VALUES ($1, $2, $3)', [
        subId,
        candId,
        taggedNotes,
      ]);
    }
    await pg.query('INSERT INTO public.rtr_documents (id, submission_id, candidate_id) VALUES ($1, $2, $3)', [
      rtrId,
      subId,
      candId,
    ]);

    const deniedDelete = makeDeleteRoute(pg, otherActorId);
    const deniedRes = await deniedDelete(new Request(`https://example.test/api/rtr/${rtrId}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: rtrId }),
    });
    assert.equal(deniedRes.status, 404);
    assert.equal((await pg.query('SELECT id FROM public.rtr_documents WHERE id = $1', [rtrId])).rows.length, 1);

    const DELETE = makeDeleteRoute(pg, actorId);
    const okRes = await DELETE(new Request(`https://example.test/api/rtr/${rtrId}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: rtrId }),
    });
    assert.equal(okRes.status, 200);
    assert.equal((await pg.query('SELECT id FROM public.rtr_documents WHERE id = $1', [rtrId])).rows.length, 0);
    const subAfter = (await pg.query('SELECT * FROM public.job_submissions WHERE id = $1', [subId])).rows[0];
    assert.equal(subAfter.notes, 'User note');
    if (withRtrDocColumn) {
      assert.equal(subAfter.rtr_document, null);
    }

    // Mismatched agreement pointer: submission now points to newerRtrId, deleting older rtrId must not wipe newerRtrId metadata.
    const olderId = '55555555-5555-4555-8555-555555555555';
    const newerTag = `Keep this note\n\n${buildRtrMetadataTag({ id: newerRtrId, company_name: 'NewCo' })}`;
    await pg.query('UPDATE public.job_submissions SET notes = $1 WHERE id = $2', [newerTag, subId]);
    if (withRtrDocColumn) {
      await pg.query('UPDATE public.job_submissions SET rtr_document = $1 WHERE id = $2', [
        JSON.stringify({ id: newerRtrId, company_name: 'NewCo' }),
        subId,
      ]);
    }
    await pg.query('INSERT INTO public.rtr_documents (id, submission_id, candidate_id) VALUES ($1, $2, $3)', [
      olderId,
      subId,
      candId,
    ]);
    const olderDel = await DELETE(new Request(`https://example.test/api/rtr/${olderId}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: olderId }),
    });
    assert.equal(olderDel.status, 200);
    assert.equal((await pg.query('SELECT id FROM public.rtr_documents WHERE id = $1', [olderId])).rows.length, 0);
    const subProtected = (await pg.query('SELECT * FROM public.job_submissions WHERE id = $1', [subId])).rows[0];
    assert.equal(parseRtrMetadata(subProtected.notes)?.id, newerRtrId);
    if (withRtrDocColumn) {
      assert.equal(subProtected.rtr_document?.id, newerRtrId);
    }
  }
});

test('JSONB-only RTR agreement: PATCH preserves agreement UUID and untouched fields across dual write, GET, and DELETE', async () => {
  class CaptureError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }
  const rtrMetaId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const subId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const candId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  let subRows = [{
    id: subId,
    candidate_id: candId,
    company_name: 'MetaOnly Corp',
    job_title: 'Staff Engineer',
    vendor_company: 'Apex Staffing LLC',
    vendor_contact_name: 'Jane Recruiter',
    vendor_contact_email: 'jane@apex.test',
    vendor_contact_phone: '512-555-0199',
    submitted_rate: '$95/hr',
    notes: 'Recruiter plain note', // JSONB-only initially: no RTR_METADATA tag in notes!
    submission_date: '2026-12-03',
    rtr_document: {
      id: rtrMetaId,
      candidate_id: candId,
      filename: 'client-rtr.pdf',
      mime_type: 'application/pdf',
      company_name: 'MetaOnly Corp',
      job_title: 'Staff Engineer',
      vendor_name: 'Apex Staffing LLC',
      vendor_contact_name: 'Jane Recruiter',
      vendor_contact_email: 'jane@apex.test',
      vendor_contact_phone: '512-555-0199',
      rtr_type: 'vendor_rtr',
      rtr_status: 'received',
      rtr_date: '2026-12-03',
      hourly_rate: '95',
      currency: 'USD',
      representation_clause: '30 days exclusive representation.',
    },
    candidate: { id: candId, full_name: 'Bhargav Reddy', email: 'b@example.test', phone: '512-555-0187' },
  }];

  const makeDb = () => ({
    from(table) {
      const filters = {};
      let mode = 'select';
      let updatePatch = null;
      let ilikeVal = null;
      let containsFilter = null;
      return {
        select() { return this; },
        delete() { mode = 'delete'; return this; },
        update(patch) { mode = 'update'; updatePatch = patch; return this; },
        eq(col, val) { filters[col] = val; return this; },
        or() { return this; },
        in(col, vals) { filters[`${col}_in`] = vals; return this; },
        ilike(_col, pat) { ilikeVal = pat.replace(/%/g, ''); return this; },
        contains(col, val) { containsFilter = { col, val }; return this; },
        order() { return this; },
        limit() { return this; },
        async maybeSingle() {
          if (table === 'rtr_documents') return { data: null, error: null };
          if (table === 'job_submissions') {
            return { data: subRows.find((s) => s.id === filters.id) || null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'candidates') {
            return resolve({ data: filters.user_id === 'owner' ? [{ id: candId }] : [], error: null });
          }
          if (table === 'rtr_documents' && mode === 'select') {
            return resolve({ data: [], error: null });
          }
          if (table === 'job_submissions' && mode === 'select') {
            const matched = subRows.filter((s) => {
              if (filters.candidate_id_in && !filters.candidate_id_in.includes(s.candidate_id)) return false;
              if (ilikeVal && !(s.notes || '').includes(ilikeVal)) return false;
              if (containsFilter && s.rtr_document?.[Object.keys(containsFilter.val)[0]] !== Object.values(containsFilter.val)[0]) {
                return false;
              }
              return true;
            });
            return resolve({ data: matched, error: null });
          }
          if (table === 'job_submissions' && mode === 'update') {
            subRows = subRows.map((s) => (s.id === filters.id ? { ...s, ...updatePatch } : s));
            return resolve({ error: null });
          }
          return resolve({ error: null });
        },
      };
    },
    async rpc(fnName, params) {
      assert.equal(fnName, 'delete_rtr_agreement');
      assert.equal(params.p_agreement_id, rtrMetaId);
      subRows = subRows.map((s) =>
        s.rtr_document?.id === rtrMetaId || parseRtrMetadata(s.notes)?.id === rtrMetaId
          ? { ...s, notes: stripRtrMetadata(s.notes), rtr_document: null }
          : s
      );
      return { data: { found: true, agreement_id: rtrMetaId, cleared_submission: true }, error: null };
    },
  });

  const deps = {
    '@/lib/http/protected-route': {
      async protectedRoute(_request, handler) {
        try {
          return Response.json(await handler({ id: 'owner', email: 'b@example.test' }));
        } catch (error) {
          return Response.json({ error: error.message }, { status: error.status || 500 });
        }
      },
    },
    '@/lib/db/admin': {
      CaptureError,
      database: makeDb,
      checkDb: (error) => {
        if (error) throw new CaptureError(error.message, 500);
      },
    },
    '@/lib/resumes/repository': { candidateAccess: async () => {} },
    '@/lib/auth/candidate-ownership': { ownedCandidates: async () => [{ id: candId }] },
    '@/lib/submissions/rtr-dates': { toIsoDate, todayIsoDate },
    '@/lib/submissions/rtr-metadata': { filterAgreements, buildRtrMetadataTag, parseRtrMetadata, stripRtrMetadata },
    '@/lib/submissions/rtr-id': { sanitizeRtrId: (id) => id },
    zod: { z },
  };

  const { GET, PATCH, DELETE } = loadRouteModule('src/app/api/rtr/[id]/route', deps);
  const { GET: LIST } = loadRouteModule('src/app/api/rtr/route', deps);

  // Patch ONLY rtr_status on the JSONB-only agreement.
  const patchRes = await PATCH(
    new Request(`https://example.test/api/rtr/${rtrMetaId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rtr_status: 'signed' }),
    }),
    { params: Promise.resolve({ id: rtrMetaId }) }
  );
  assert.equal(patchRes.status, 200);

  // Both notes tag and rtr_document JSONB now carry identical merged metadata with preserved UUID.
  const writtenTag = parseRtrMetadata(subRows[0].notes);
  assert.equal(stripRtrMetadata(subRows[0].notes), 'Recruiter plain note');
  assert.equal(writtenTag.id, rtrMetaId);
  assert.equal(writtenTag.rtr_status, 'signed');
  assert.equal(writtenTag.company_name, 'MetaOnly Corp');
  assert.equal(writtenTag.representation_clause, '30 days exclusive representation.');
  assert.deepEqual(JSON.parse(JSON.stringify(subRows[0].rtr_document)), JSON.parse(JSON.stringify(writtenTag)));

  // Read back under the same agreement UUID and via GET /api/rtr list.
  const getRes = await GET(new Request(`https://example.test/api/rtr/${rtrMetaId}`), {
    params: Promise.resolve({ id: rtrMetaId }),
  });
  assert.equal(getRes.status, 200);
  const { document } = await getRes.json();
  assert.equal(document.id, rtrMetaId);
  assert.equal(document.rtr_status, 'signed');
  assert.equal(document.company_name, 'MetaOnly Corp');
  assert.equal(document.job_title, 'Staff Engineer');
  assert.equal(document.vendor_name, 'Apex Staffing LLC');
  assert.equal(document.hourly_rate, '95');
  assert.equal(document.representation_clause, '30 days exclusive representation.');

  const foreign = await LIST(new Request('https://example.test/api/rtr?candidateId=other'));
  assert.deepEqual(await foreign.json(), { documents: [], total: 0 });
  const listJson = await (await LIST(new Request('https://example.test/api/rtr'))).json();
  assert.equal(listJson.documents.length, 1);
  assert.equal(listJson.documents[0].id, rtrMetaId);
  assert.equal(listJson.documents[0].rtr_status, 'signed');

  // Delete and verify cleanup + 404 + empty list.
  const delRes = await DELETE(new Request(`https://example.test/api/rtr/${rtrMetaId}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id: rtrMetaId }),
  });
  assert.equal(delRes.status, 200);
  assert.equal(subRows[0].notes, 'Recruiter plain note');
  assert.equal(subRows[0].rtr_document, null);

  const getAfter = await GET(new Request(`https://example.test/api/rtr/${rtrMetaId}`), {
    params: Promise.resolve({ id: rtrMetaId }),
  });
  assert.equal(getAfter.status, 404);
  const listAfterJson = await (await LIST(new Request('https://example.test/api/rtr'))).json();
  assert.equal(listAfterJson.documents.length, 0);
});

test('Three-fixture OCR regression: labeled RTR PDF, unrelated resume PDF (422 manual review), and preprocessed screenshot PNG', async () => {
  const { readFileSync } = await import('node:fs');
  const { readResume } = await import('../src/lib/resumes/validation.ts');
  const { preprocessRtrImage, readRtrImage } = await import('../src/lib/submissions/rtr-image-ocr.ts');

  class CaptureError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }

  const originalKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  try {
    const { POST } = loadRouteModule('src/app/api/rtr/ocr/route', {
      '@/lib/http/protected-route': {
        async protectedRoute(_request, handler) {
          try {
            const result = await handler();
            return result instanceof Response ? result : Response.json(result);
          } catch (error) {
            return Response.json({ error: error.message }, { status: error.status || 500 });
          }
        },
      },
      '@/lib/db/admin': { CaptureError },
      '@/lib/ai/config': { getAIModel: () => 'fixture-model' },
      '@/lib/resumes/validation': { readResume },
      '@/lib/submissions/rtr-dates': { toIsoDate },
      '@/lib/submissions/rtr-image-ocr': { readRtrImage },
      openai: { default: class { constructor() { assert.fail('AI should not be invoked when local or offline fixtures run'); } } },
      zod: { z },
    });

    // Fixture 1: Labeled RTR PDF -> 200 complete
    const labeledBytes = readFileSync(new URL('./fixtures/labeled-rtr.pdf', import.meta.url));
    const form1 = new FormData();
    form1.set('file', new File([labeledBytes], 'labeled-rtr.pdf', { type: 'application/pdf' }));
    const t1 = performance.now();
    const res1 = await POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form1 }));
    const ms1 = performance.now() - t1;
    assert.equal(res1.status, 200);
    assert.ok(ms1 < 5000, `Labeled PDF took ${ms1}ms`);
    const body1 = await res1.json();
    assert.equal(body1.success, true);
    assert.equal(body1.extraction_status, 'complete');
    assert.equal(body1.manual_review, false);
    assert.deepEqual(body1.missing_fields, []);
    assert.equal(body1.extracted.candidate_name, 'Bhargav Reddy');
    assert.equal(body1.extracted.company_name, 'CloudScale Systems Inc');
    assert.equal(body1.extracted.job_title, 'Senior Full Stack Engineer');
    assert.equal(body1.extracted.vendor_name, 'Acme Staffing LLC');
    assert.equal(body1.extracted.vendor_contact_email, 'jane.recruiter@acmestaffing.example.com');
    assert.equal(body1.extracted.hourly_rate, '85');
    assert.equal(body1.extracted.rtr_status, 'signed');
    assert.equal(body1.extracted.rtr_date, '2026-12-02');

    // Fixture 2: Unrelated resume PDF yielding only contact details -> 422 manual review required
    const resumeBytes = readFileSync(new URL('./fixtures/unrelated-resume.pdf', import.meta.url));
    const form2 = new FormData();
    form2.set('file', new File([resumeBytes], 'unrelated-resume.pdf', { type: 'application/pdf' }));
    const t2 = performance.now();
    const res2 = await POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form2 }));
    const ms2 = performance.now() - t2;
    assert.equal(res2.status, 422);
    assert.ok(ms2 < 5000, `Resume PDF took ${ms2}ms`);
    const body2 = await res2.json();
    assert.equal(body2.success, false);
    assert.equal(body2.extraction_status, 'unmatched');
    assert.equal(body2.manual_review, true);
    assert.equal(body2.extracted, null);
    assert.ok(Array.isArray(body2.missing_fields) && body2.missing_fields.includes('company_name'));

    // Fixture 3: Dark-mode recruiter email screenshot PNG -> preprocessed locally + 200 partial for manual review
    const shotBytes = readFileSync(new URL('./fixtures/recruiter-rtr-screenshot.png', import.meta.url));
    const preprocessed = preprocessRtrImage(shotBytes);
    assert.equal(preprocessed.readUInt32BE(16) >= 1400, true, 'Screenshot should upscale to at least 1400px wide');

    const form3 = new FormData();
    form3.set('file', new File([shotBytes], 'recruiter-rtr-screenshot.png', { type: 'image/png' }));
    const t3 = performance.now();
    const res3 = await POST(new Request('https://example.test/api/rtr/ocr', { method: 'POST', body: form3 }));
    const ms3 = performance.now() - t3;
    assert.equal(res3.status, 200);
    assert.ok(ms3 < 10000, `Screenshot OCR took ${ms3}ms`);
    const body3 = await res3.json();
    assert.equal(body3.success, true);
    assert.equal(body3.extraction_status, 'partial');
    assert.equal(body3.manual_review, true);
    assert.ok(body3.missing_fields.includes('vendor_contact_email'));
    assert.ok(body3.missing_fields.includes('rtr_date'));
    assert.equal(body3.extracted.candidate_name, 'BHARGAV REDDY');
    assert.equal(body3.extracted.company_name, 'CloudScale Inc');
    assert.equal(body3.extracted.job_title, 'Senior Cloud Engineer');
    assert.equal(body3.extracted.vendor_name, 'Apex Staffing LLC');
    assert.equal(body3.extracted.hourly_rate, '85');
    assert.equal(body3.extracted.vendor_contact_phone, '+1 (512) 555-0199');
    assert.equal(body3.extracted.vendor_contact_email, null);
    assert.equal(body3.extracted.rtr_date, null);
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
});
