import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { strToU8, zipSync } from 'fflate';

import { readResume, ResumeReadError } from '../src/lib/resumes/validation.ts';
import { calculateNonOverlappingExperienceYears, extractResumeLocal } from '../src/lib/resumes/local-extract.ts';
import { parseResumeFile } from '../src/lib/profile/resume-parser.ts';
import { extractResumeHybrid } from '../src/lib/ai/hybrid-resume-extract.ts';
import {
  mergeResumeExtractionWithProvenance,
  resolveResumeConflict,
  trackManualProfileEdits,
} from '../src/lib/profile/provenance.ts';
import { DEFAULT_PROFILE } from '../src/lib/profile/profile-store.ts';
import { enforceClearedFactsBoundary, resolveCanonicalCandidateRecord } from '../src/lib/candidate/context-resolver.ts';
import { buildVerifiedFacts } from '../src/lib/ai/verified-facts.ts';

function loadTsModule(relPath, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL(`../src/${relPath}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    URL,
    Response,
    Request,
    Buffer,
    console,
    ...globals,
    require: (name) => dependencies[name],
  });
  return exports;
}

test('Phase 0.1: multi-column PDF and DOCX header/footer/hyperlink extraction work without interleaving', async () => {
  // Multi-column PDF with left sidebar (contact) and right column (experience) at overlapping Y coordinates
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([600, 800]);
  page.drawText('Ada Lovelace', { x: 40, y: 740, size: 16, font });
  // Left column
  const leftLines = ['Contact Info', 'ada@example.org', '+44 20 7946 0921', 'London, UK', 'Skills', 'TypeScript', 'Rust', 'SQL'];
  leftLines.forEach((line, idx) => {
    page.drawText(line, { x: 40, y: 690 - idx * 24, size: 10, font });
  });
  // Right column at overlapping Y
  const rightLines = ['Work Experience', 'Lead Engineer - Analytical Co', '2020 - Present', 'Built compiler pipelines', 'Education', 'MSc Computer Science', 'Oxford University', '2016 - 2018'];
  rightLines.forEach((line, idx) => {
    page.drawText(line, { x: 330, y: 690 - idx * 24, size: 10, font });
  });
  const pdfBytes = Buffer.from(await pdf.save());
  const pdfRes = await readResume(pdfBytes, 'two-column.pdf');

  assert.equal(pdfRes.needsOcr, undefined);
  assert.ok(pdfRes.text.includes('Ada Lovelace'));
  assert.ok(pdfRes.text.includes('ada@example.org'));
  assert.ok(pdfRes.text.includes('Lead Engineer - Analytical Co'));
  // Left column block stays grouped before right column starts
  assert.ok(pdfRes.text.indexOf('TypeScript') < pdfRes.text.indexOf('Lead Engineer - Analytical Co'));

  // DOCX with contact details in word/header1.xml and LinkedIn in document.xml.rels
  const docxBytes = Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      'word/header1.xml': strToU8(
        '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Grace Hopper | grace@example.org | +1 201-555-0199</w:t></w:r></w:p></w:hdr>',
      ),
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Principal Compiler Architect at Navy Systems 2018 - 2024</w:t></w:r></w:p></w:body></w:document>',
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://linkedin.com/in/gracehopper" TargetMode="External"/></Relationships>',
      ),
    }),
  );
  const docxRes = await readResume(docxBytes, 'header-links.docx');
  assert.match(docxRes.text, /grace@example\.org/);
  assert.match(docxRes.text, /linkedin\.com\/in\/gracehopper/);
  assert.ok(docxRes.links?.includes('https://linkedin.com/in/gracehopper'));
});

test('Phase 0.2: scanned image-only PDF flags needsOcr and supports Vision OCR fallback', async () => {
  const scannedPdf = await PDFDocument.create();
  scannedPdf.addPage([600, 800]); // blank graphic/image-only page with 0 text items
  const rawScanned = Buffer.from(await scannedPdf.save());

  const readerOut = await readResume(rawScanned, 'scanned.pdf');
  assert.equal(readerOut.needsOcr, true);

  await assert.rejects(
    () => parseResumeFile(rawScanned, 'scanned.pdf', rawScanned.length),
    (err) => err instanceof ResumeReadError && /scanned/i.test(err.message),
  );

  const ocrRecovered = await extractResumeHybrid({
    buffer: rawScanned,
    filename: 'scanned.pdf',
    fileSize: rawScanned.length,
    ocrFn: async () => 'Linus Torvalds\nlinus@kernel.example\nCreator at Linux Foundation (2000 - 2024)',
  });
  assert.equal(ocrRecovered.ocrUsed, true);
  assert.equal(ocrRecovered.profile.contacts.fullName, 'Linus Torvalds');
  assert.equal(ocrRecovered.profile.contacts.email, 'linus@kernel.example');
  assert.ok(ocrRecovered.warnings.some((w) => /OCR/i.test(w)));
});

test('Phase 0.3: zero fabricated defaults and non-overlapping overlapping-employment math', async () => {
  const minimalTxt = 'Taylor Kim\ntaylor@example.com\n';
  const parsed = await parseResumeFile(Buffer.from(minimalTxt), 'minimal.txt', minimalTxt.length);

  assert.equal(parsed.profile.contacts.fullName, 'Taylor Kim');
  assert.equal(parsed.profile.cv?.yearsExperience, null);
  assert.deepEqual(parsed.profile.location.workFormat, []);
  assert.deepEqual(parsed.profile.roles, []);
  assert.deepEqual(parsed.profile.seniorities, []);
  assert.deepEqual(parsed.profile.languages, []);
  assert.deepEqual(parsed.profile.location.regions, []);
  assert.equal(parsed.profile.location.timezone, '');
  assert.equal(parsed.profile.location.openToRelocation, null);
  assert.equal(parsed.profile.screeningAnswers.willing_to_relocate, '');
  assert.equal(parsed.profile.screeningAnswers.desired_salary_currency, '');

  // Overlapping roles: 2020-01..2022-01 + 2021-01..2023-01 merge to ~3.0-3.1 years (never summed to 4+ or multiplied by 1.2)
  const mergedYears = calculateNonOverlappingExperienceYears([
    { start: '2020-01', end: '2022-01' },
    { start: '2021-01', end: '2023-01' },
  ]);
  assert.ok(mergedYears !== null && mergedYears >= 3 && mergedYears <= 3.1);

  const localUndated = extractResumeLocal('Morgan Lee\nmorgan@example.com\nExperience:\nAcme Corp — Engineer');
  assert.equal(localUndated.fields.total_experience_years, null);
});

test('Phase 0.4: hybrid AI extraction reconciles complex fields and strips hallucinated claims lacking document evidence', async () => {
  const rawResume = `
Priya Patel
priya@example.io | +44 7700 900123 | London, UK
EXPERIENCE
Staff Backend Engineer at Monzo Bank (2020-01 - 2024-01)
- Built Go and TypeScript payment ledgers
`;
  const mockAiClient = {
    async generateChatCompletion() {
      const json = {
        full_name: 'Priya Patel',
        email: 'priya@example.io',
        phone: '+44 7700 900123',
        location: 'London, UK',
        headline: 'Staff Backend Engineer',
        skills: ['Go', 'TypeScript', 'COBOL-HALLUCINATED'],
        certifications: [
          { name: 'Hallucinated AWS Fellow', evidence: 'Certified at MIT' },
        ],
        employmentHistory: [
          {
            employer: 'Monzo Bank',
            title: 'Staff Backend Engineer',
            start: '2020-01',
            end: '2024-01',
            achievements: ['Built Go and TypeScript payment ledgers', 'Invented Quantum Chip'],
            evidence: 'Staff Backend Engineer at Monzo Bank (2020-01 - 2024-01)',
          },
        ],
      };
      return { text: JSON.stringify(json), rawJson: json };
    },
  };

  const result = await extractResumeHybrid({
    filename: 'priya.txt',
    rawText: rawResume,
    client: mockAiClient,
  });

  assert.equal(result.model, 'hybrid-deterministic-ai');
  assert.equal(result.profile.contacts.fullName, 'Priya Patel');
  assert.equal(result.profile.headline, 'Staff Backend Engineer');
  assert.ok(result.profile.skills.includes('TypeScript'));
  assert.equal(result.profile.skills.includes('COBOL-HALLUCINATED'), false);
  assert.deepEqual(result.profile.certifications, []);
  assert.equal(result.profile.cv?.yearsExperience, 4.1);
  assert.equal(result.fieldProvenance['headline']?.confirmationStatus, 'draft');
});

test('Phase 0.5: provenance merge preserves manual edits + explicit clears and surfaces conflicts on replacement CV', () => {
  const manualBase = trackManualProfileEdits(DEFAULT_PROFILE, {
    ...DEFAULT_PROFILE,
    contacts: {
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1 201 555 0101',
      location: 'Austin, TX',
      links: ['https://linkedin.com/in/ada-manual'],
    },
    location: {
      ...DEFAULT_PROFILE.location,
      whereBased: 'Austin, TX',
      openToRelocation: true,
    },
    skills: ['TypeScript', 'Rust'],
    screeningAnswers: {
      ...DEFAULT_PROFILE.screeningAnswers,
      notice_period_days: '0',
    },
  });

  // Replacement CV carries outdated phone, relocation=false, older skills, plus a new github link
  const replacementCv = {
    ...DEFAULT_PROFILE,
    cv: {
      filename: 'old-cv.pdf',
      uploadedAt: '2026-12-01T00:00:00Z',
      rawText: 'Ada Lovelace old CV',
      sizeFormatted: '0.2 MB',
      atsReadable: true,
      yearsExperience: 5,
    },
    contacts: {
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1 201 555 0120',
      location: 'Austin, TX',
      links: ['https://github.com/ada'],
    },
    location: {
      ...DEFAULT_PROFILE.location,
      workFormat: ['Hybrid'],
      openToRelocation: false,
    },
    skills: ['Java'],
    certifications: ['CKA'],
  };

  const merged = mergeResumeExtractionWithProvenance(manualBase, replacementCv, { documentId: 'doc-2' });
  // Preserved manual fields
  assert.equal(merged.contacts.phone, '+1 201 555 0101');
  assert.equal(merged.location.openToRelocation, true);
  assert.deepEqual(merged.skills, ['TypeScript', 'Rust']);
  // Filled previously empty fields from new CV draft
  assert.deepEqual(merged.location.workFormat, ['Hybrid']);
  assert.deepEqual(merged.certifications, ['CKA']);
  assert.equal(merged.fieldProvenance?.['certifications']?.confirmationStatus, 'draft');
  // Surfaced conflicts instead of silent overwrite
  const phoneConflict = merged.pendingConflicts?.find((c) => c.field === 'contacts.phone');
  assert.ok(phoneConflict);
  assert.equal(phoneConflict.currentValue, '+1 201 555 0101');
  assert.equal(phoneConflict.incomingValue, '+1 201 555 0120');

  const kept = resolveResumeConflict(merged, 'contacts.phone', 'keep_current');
  assert.equal(kept.contacts.phone, '+1 201 555 0101');
  assert.equal(kept.pendingConflicts?.some((c) => c.field === 'contacts.phone'), false);

  const accepted = resolveResumeConflict(merged, 'skills', 'accept_incoming');
  assert.deepEqual(accepted.skills, ['Java']);
});

test('Phase 0.6: explicit clearing (0, false, [], null, "") and legacy-sync preserve manual truth without resurrection', async () => {
  let candidateRow = null;
  let syncedProfileUpdates = [];
  let syncedUserProfile = null;
  let importedStructured = null;

  const mockCandidateDb = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: candidateRow }),
        insert(values) {
          candidateRow = { id: 'cand-clear-1', version: 1, ...JSON.parse(JSON.stringify(values)) };
          return this;
        },
        update(values) {
          candidateRow = { ...candidateRow, ...JSON.parse(JSON.stringify(values)) };
          return this;
        },
        single: async () => ({ data: candidateRow }),
      };
    },
  };

  const legacySyncMod = loadTsModule('lib/v1/legacy-sync', {
    '../identity/userprofile': {
      async upsertUserProfile(_uid, patch) { syncedUserProfile = patch; },
    },
    '../candidate/resumeextract': await import('../src/lib/candidate/resumeextract.ts'),
    '../candidate/experience': {
      async importResumeToExperienceBank(_uid, structured) { importedStructured = structured; },
    },
    '../ingest/screeninganswers': {
      legacyScreeningPatch: () => ({}),
      upsertMergedScreeningAnswers: async () => {},
    },
    '../db/admin': {
      database: () => ({
        from() {
          return {
            update(vals) {
              syncedProfileUpdates.push(vals);
              return { eq: async () => ({ error: null }) };
            },
          };
        },
      }),
    },
  });

  const { POST } = loadTsModule('app/api/jobseeker/resume/route', {
    '@/lib/capture/server': {
      cors: (_req, res) => res,
      extensionProfile: async () => ({ id: 'user-clear-1', role: 'candidate' }),
    },
    '@/lib/db/admin': {
      database: () => mockCandidateDb,
      checkDb: assert.ifError,
      CaptureError: class extends Error {
        constructor(m, s = 500) {
          super(m);
          this.status = s;
        }
      },
    },
    '@/lib/v1/legacy-sync': legacySyncMod,
    '@supabase/ssr': { createServerClient: () => ({}) },
    'next/headers': { cookies: async () => ({ getAll: () => [] }) },
  });

  // 1. Initial manual save with 0 notice period, edited role ('Senior Java Developer'), phone, skills
  const save1 = await POST(
    new Request('https://example.test/api/jobseeker/resume', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '+1 555-0100',
        skills: ['Rust', 'TypeScript'],
        certifications: ['AWS Certified Solutions Architect – Associate'],
        raw_text: 'Ada Lovelace\nJava Developer at Company A 2020-2023',
        filename: 'ada.pdf',
        workHistory: [{ id: 'w1', company: 'Company A', role: 'Senior Java Developer', start: '2020', end: '2023', achievements: [] }],
        location: { whereBased: 'Austin, TX', openToRelocation: false },
        screeningAnswers: { notice_period_days: '0', desired_salary_amount: '0' },
      }),
    }),
  );
  assert.equal(save1.status, 200);
  const body1 = await save1.json();
  assert.equal(body1.syncStatus.ok, true);
  assert.equal(candidateRow.notice_period, '0');
  assert.equal(candidateRow.expected_salary, '0');
  assert.equal(candidateRow.open_to_relocation, false);
  assert.equal(candidateRow.certifications, 'AWS Certified Solutions Architect – Associate');
  assert.deepEqual(candidateRow.confirmed_facts.certifications, [candidateRow.certifications]);
  // Verify legacy-sync used manual 'Senior Java Developer' & 'Rust' instead of raw text 'Java Developer'
  assert.equal(importedStructured.experience[0].title, 'Senior Java Developer');
  assert.deepEqual(importedStructured.experience[0].start, { year: 2020 });
  assert.deepEqual(importedStructured.experience[0].end, { year: 2023 });
  assert.deepEqual(syncedUserProfile.skills, ['Rust', 'TypeScript']);

  // 2. Concurrent stale version save must fail with 409
  const staleSave = await POST(
    new Request('https://example.test/api/jobseeker/resume', {
      method: 'POST',
      body: JSON.stringify({
        expectedVersion: 0,
        fullName: 'Stale Tab Name',
      }),
    }),
  );
  assert.equal(staleSave.status, 409);

  // 3. Deliberately clear phone, skills, workHistory, roles, notice_period, salary
  const clearSave = await POST(
    new Request('https://example.test/api/jobseeker/resume', {
      method: 'POST',
      body: JSON.stringify({
        expectedVersion: candidateRow.version,
        contacts: { fullName: 'Ada Lovelace', email: 'ada@example.com', phone: '', location: '', links: [] },
        phone: '',
        skills: [],
        roles: [],
        workHistory: [],
        education: [],
        certifications: [],
        location: { whereBased: '', openToRelocation: null },
        screeningAnswers: { notice_period_days: '', desired_salary_amount: '' },
        explicitlyClearedFields: [
          'contacts.phone',
          'skills',
          'workHistory',
          'location.openToRelocation',
          'screeningAnswers.notice_period_days',
          'screeningAnswers.desired_salary_amount',
        ],
      }),
    }),
  );
  assert.equal(clearSave.status, 200);
  assert.equal(candidateRow.phone, null);
  assert.equal(candidateRow.primary_skills, null);
  assert.deepEqual(candidateRow.employment_history, []);
  assert.equal(candidateRow.certifications, null);
  assert.deepEqual(candidateRow.confirmed_facts.certifications, []);
  assert.equal(candidateRow.notice_period, null);
  assert.equal(candidateRow.expected_salary, null);
  assert.equal(candidateRow.open_to_relocation, null);
  // Even after clearing roles & skills to [], user_profiles sync MUST still execute
  assert.deepEqual(syncedUserProfile.skills, []);
  assert.deepEqual(syncedUserProfile.specializations, []);

  // Verify canonical resolver + VerifiedFacts boundary never resurrect cleared values from profile fallbacks
  const canonical = resolveCanonicalCandidateRecord(candidateRow, {
    candidate_contacts: { phone: '+1 999-888-7777', email: 'ada@example.com' },
  });
  assert.equal(canonical.phone, null);
  const facts = enforceClearedFactsBoundary(
    buildVerifiedFacts(canonical),
    canonical.confirmed_facts,
  );
  assert.equal(facts.get('profile.contact.phone'), undefined);
  assert.equal(facts.get('experience.skills'), undefined);
});

test('Phase 0.7: unified storage deduplication + extension resume attachment + cross-candidate isolation', async () => {
  const bucketObjects = new Map();
  const docs = [];

  const mockDb = {
    storage: {
      from() {
        return {
          upload: async (path, bytes) => {
            bucketObjects.set(path, Buffer.from(bytes));
            return { error: null };
          },
          download: async (path) => {
            const buf = bucketObjects.get(path);
            if (!buf) return { data: null, error: new Error('Not found') };
            return { data: new Blob([buf]), error: null };
          },
          remove: async (paths) => {
            for (const p of paths) bucketObjects.delete(p);
          },
        };
      },
    },
    from(table) {
      const filters = {};
      return {
        select() { return this; },
        eq(col, val) { filters[col] = val; return this; },
        neq(col, val) { filters[`!${col}`] = val; return this; },
        in(col, vals) { filters[`in:${col}`] = vals; return this; },
        order() { return this; },
        limit() { return this; },
        insert: async (row) => {
          docs.push(row);
          return { error: null };
        },
        maybeSingle: async () => {
          if (table === 'candidate_documents') {
            const hit = docs.find(
              (d) =>
                (!filters.owner_id || d.owner_id === filters.owner_id) &&
                (!filters.content_hash || d.content_hash === filters.content_hash) &&
                (!filters.status || d.status === filters.status) &&
                (!filters['!status'] || d.status !== filters['!status']),
            );
            return { data: hit ?? null, error: null };
          }
          if (table === 'candidates') {
            if (filters.id === 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa' && filters.user_id === 'owner-1') {
              return { data: { id: filters.id, user_id: 'owner-1', full_name: 'Ada', confirmed_facts: {} }, error: null };
            }
            return { data: null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          // For array select on candidate_documents without maybeSingle
          const matched = docs.filter((d) => (!filters.candidate_id || d.candidate_id === filters.candidate_id));
          return Promise.resolve({ data: matched, error: null }).then(resolve);
        },
      };
    },
    rpc: async () => ({ data: 'task-1', error: null }),
  };

  const validationMod = await import('../src/lib/resumes/validation.ts');
  const uploadMod = loadTsModule('lib/resumes/upload', {
    '@/lib/db/admin': {
      database: () => mockDb,
      checkDb: assert.ifError,
      CaptureError: class extends Error {
        constructor(m, s = 400) { super(m); this.status = s; }
      },
    },
    './validation': validationMod,
    'node:crypto': crypto,
  });

  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Original Attached CV', { x: 40, y: 720 });
  const rawPdf = Buffer.from(await pdf.save());

  const first = await uploadMod.storeCandidateResumeBytes({
    ownerId: 'owner-1',
    raw: rawPdf,
    filename: 'ada-resume.pdf',
    candidate: { id: 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa', version: 1 },
    enqueueTask: false,
  });
  assert.equal(first.deduplicated, false);
  assert.equal(bucketObjects.size, 1);

  // Uploading exact same file again must deduplicate cleanly
  const second = await uploadMod.storeCandidateResumeBytes({
    ownerId: 'owner-1',
    raw: rawPdf,
    filename: 'ada-resume-copy.pdf',
    enqueueTask: false,
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.documentId, first.documentId);
  assert.equal(bucketObjects.size, 1);

  docs[0].status = 'confirmed';
  const draft = await uploadMod.storeCandidateResumeBytes({
    ownerId: 'owner-1',
    raw: rawPdf,
    filename: 'ada-resume.pdf',
    enqueueTask: false,
  });
  assert.notEqual(draft.documentId, first.documentId);
  assert.equal(draft.contentHash, first.contentHash);
  assert.equal(docs[1].status, 'review');
  assert.equal(bucketObjects.size, 2);

  // Verify extension attachment route returns exact bytes to owner and blocks intruder (404)
  let currentActorId = 'owner-1';
  const { GET: downloadResumeFile } = loadTsModule('app/api/extension/resume-file/route', {
    '@/lib/capture/server': {
      cors: (_req, res) => res,
      extensionProfile: async () => ({ id: currentActorId }),
      extensionRoute: async (_req, fn) => {
        try {
          return Response.json(await fn());
        } catch (err) {
          return Response.json({ error: err.message }, { status: err.status || 500 });
        }
      },
    },
    '@/lib/db/admin': {
      database: () => mockDb,
      checkDb: assert.ifError,
      CaptureError: class extends Error {
        constructor(m, s = 400) { super(m); this.status = s; }
      },
    },
    zod: await import('zod'),
  });

  const ownerRes = await downloadResumeFile(
    new Request('https://example.test/api/extension/resume-file?candidateId=aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa'),
  );
  assert.equal(ownerRes.status, 200);
  const downloaded = await ownerRes.json();
  assert.equal(Buffer.from(downloaded.base64, 'base64').equals(rawPdf), true);

  currentActorId = 'intruder-2';
  const intruderRes = await downloadResumeFile(
    new Request('https://example.test/api/extension/resume-file?candidateId=aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa'),
  );
  assert.equal(intruderRes.status, 404);
});

test('Phase 0.8: autofill-profile returns profileRevision + respects cleared fields, and executePlan rejects stale candidateVersion (409)', async () => {
  const { executePlan, OrchestratorError } = await import('../src/lib/ai/autofill-orchestrator.ts');

  const candidateRow = {
    id: 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa',
    user_id: 'owner-1',
    version: 5,
    updated_at: '2026-12-01T00:00:00Z',
    provenance_status: 'confirmed',
    full_name: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+1 999 000 1111', // stale column
    current_state: 'CA', // stale column
    linkedin_url: 'https://linkedin.com/in/old', // stale column
    confirmed_facts: {
      full_name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '',
      current_state: '',
      linkedin_url: '',
      explicitlyClearedFields: ['contacts.phone', 'contacts.links', 'current_state'],
    },
  };

  const db = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        limit() { return this; },
        maybeSingle: async () => {
          if (table === 'profiles') {
            return { data: { email: 'ada@example.com', role: 'candidate', status: 'active', full_name: 'Ada Lovelace', candidate_contacts: { phone: '+1 999 000 1111' } }, error: null };
          }
          if (table === 'candidates') {
            return { data: candidateRow, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'candidates') {
            return Promise.resolve({ data: [candidateRow], error: null }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
    },
  };

  const routeMod = loadTsModule('app/api/v1/me/autofill-profile/route', {
    '@/lib/profile/base-country': await import('../src/lib/profile/base-country.ts'),
    '@/lib/auth/profile-access': await import('../src/lib/auth/profile-access.ts'),
    '@/lib/candidate/confirmed-facts': await import('../src/lib/candidate/confirmed-facts.ts'),
    '@/lib/candidate/resumeextract': await import('../src/lib/candidate/resumeextract.ts'),
    '@/lib/db/admin': { database: () => db, checkDb: assert.ifError },
    '@/lib/http/cors': { cors: (_req, res) => res },
    '@/lib/http/etag': await import('../src/lib/http/etag.ts'),
    '@/lib/ingest/screeninganswers': {
      getScreeningAnswers: async () => ({ authorized_countries: [], updated_at: null }),
      resolveAutofillScreening: () => ({
        authorized_countries: [],
        visa_sponsorship_needed: null,
        desired_salary_amount: null,
        desired_salary_currency: null,
        desired_salary_period: null,
        notice_period_days: null,
        willing_to_relocate: null,
        age_18_or_older: null,
      }),
    },
    '@/lib/v1/auth': {
      resolveV1UserId: async () => 'owner-1',
      v1ErrorResponse: (e) => Response.json({ error: String(e) }, { status: 500 }),
    },
  });

  const profileRes = await routeMod.GET(new Request('https://example.test/api/v1/me/autofill-profile'));
  assert.equal(profileRes.status, 200);
  const profileBody = await profileRes.json();
  assert.equal(profileBody.meta.profileRevision, 5);
  assert.equal(profileBody.meta.updatedAt, '2026-12-01T00:00:00Z');
  assert.equal(profileBody.data.phone, '');
  assert.equal(profileBody.data.state, '');
  assert.equal(profileBody.data.linkedin, '');
  assert.equal(profileBody.data.preferred_name, '');
  assert.equal(profileBody.data.preferred_first_name, '');
  assert.equal(profileBody.data.preferred_last_name, '');

  // When confirmed preferred_name IS present, expose preferred_name/first/last consistently.
  candidateRow.confirmed_facts.preferred_name = 'Ada L';
  const withPrefRes = await routeMod.GET(new Request('https://example.test/api/v1/me/autofill-profile'));
  const withPrefBody = await withPrefRes.json();
  assert.equal(withPrefBody.data.preferred_name, 'Ada L');
  assert.equal(withPrefBody.data.preferred_first_name, 'Ada');
  assert.equal(withPrefBody.data.preferred_last_name, 'L');

  // Passing stale candidateVersion=4 must reject with 409 PROFILE_REVISION_STALE
  await assert.rejects(
    () =>
      executePlan(
        {
          candidateId: 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa',
          candidateVersion: 4,
          fields: [{ id: 'f0', label: 'Full Name', type: 'text' }],
        },
        'owner-1',
        { db },
      ),
    (err) => err instanceof OrchestratorError && err.status === 409 && err.code === 'PROFILE_REVISION_STALE',
  );
});
