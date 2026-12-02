import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
let runtimeBundle = '';

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        export * as form from './extension/lib/form';
        export * as fillPlan from './extension/lib/fillPlan';
        export * as combobox from './extension/lib/combobox';
        export * as recovery from './extension/lib/recovery';
        export * as fieldKeys from './extension/lib/fieldKeys';
        export * as answerOffer from './extension/lib/answerOffer';
        export * as applicationCapture from './extension/lib/applicationCapture';
        export * as autofillDebug from './extension/lib/autofillDebug';
      `,
      resolveDir: REPO_ROOT,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__AUTOFILL_RUNTIME__',
    platform: 'browser',
    target: 'chrome120',
  });
  runtimeBundle = result.outputFiles[0].text;
});

async function injectRuntime(page) {
  await page.addScriptTag({ content: runtimeBundle });
}

const FIXTURE_CASES = [
  { file: 'tests/fixtures/workday-universal.html', expectedLabels: ['First Name *', 'Last Name *', 'Email Address *'] },
  { file: 'tests/fixtures/greenhouse-universal.html', expectedLabels: ['First Name', 'Email'] },
  { file: 'tests/fixtures/ashby-universal.html', expectedLabels: ['First Name *', 'Last Name *', 'Email *'] },
  { file: 'tests/fixtures/lever-universal.html', expectedLabels: ['Email'] },
  { file: 'tests/fixtures/icims-universal.html', expectedLabels: ['Email address'] },
  { file: 'tests/fixtures/smartrecruiters-universal.html', expectedLabels: ['Email address', 'Current position'] },
  { file: 'tests/fixtures/taleo-universal.html', expectedLabels: ['Email address'] },
  { file: 'extension/lib/fixtures/personio-de.html', expectedLabels: ['Vorname', 'Nachname'] },
  { file: 'extension/lib/fixtures/softgarden-de.html', expectedLabels: ['Vorname *', 'E-Mail *'] },
];

test.describe('Universal ATS DOM discovery & autofill in real Chromium', () => {
  for (const fixture of FIXTURE_CASES) {
    test(`extracts and fills application controls on ${path.basename(fixture.file)}`, async ({ page }) => {
      const html = readFileSync(path.resolve(REPO_ROOT, fixture.file), 'utf8');
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      await injectRuntime(page);

      const scan = await page.evaluate(() => {
        const rt = window.__AUTOFILL_RUNTIME__;
        const fields = rt.form.extractForm(document);
        const uploads = rt.form.extractUploads(document);
        const appForm = rt.fillPlan.looksLikeApplication(uploads) || fields.length > 0;
        const sampleTextFills = fields
          .filter((f) => !f.combo && (f.widgetType === 'text' || f.type === 'email' || f.type === 'tel'))
          .slice(0, 4)
          .map((f) => ({
            fieldId: f.fieldId,
            label: f.label,
            value: /mail/i.test(f.label)
              ? 'ada@example.com'
              : /phone|telefon|mobile/i.test(f.label)
                ? '+1 555-0199'
                : 'Ada',
          }));
        const outcomes = rt.form.fillByLabel(document, sampleTextFills);
        const after = rt.form.extractForm(document);
        return {
          appForm,
          labels: fields.map((f) => f.label),
          outcomes,
          filledCount: outcomes.filter((o) => o.status === 'filled').length,
          afterValues: after.map((f) => ({ label: f.label, value: f.value })),
        };
      });

      expect(scan.appForm).toBe(true);
      expect(scan.labels.length).toBeGreaterThan(0);
      for (const expected of fixture.expectedLabels) {
        const found = scan.labels.some((l) => l.toLowerCase().includes(expected.replace(/\s*\*$/, '').toLowerCase()));
        expect(found, `Expected label "${expected}" in [${scan.labels.join(', ')}]`).toBe(true);
      }
      expect(scan.filledCount).toBeGreaterThan(0);
      for (const o of scan.outcomes) {
        expect(o.status).toBe('filled');
      }
    });
  }

  test('executes full closed-loop cascade, repeated sections, custom combobox, and DOM recovery on unseen SPA portal', async ({ page }) => {
    await page.setContent(
      `<!doctype html>
      <html lang="en">
      <head><meta charset="utf-8"><title>Acme Careers - Apply</title></head>
      <body>
        <main>
          <h1>Staff Systems Engineer</h1>
          <form id="custom-spa-form">
            <div>
              <label for="first_name">First Name</label>
              <input id="first_name" type="text" required />
            </div>
            <div>
              <label for="controlled_city">Current City</label>
              <input id="controlled_city" type="text" required />
            </div>
            <div>
              <label for="start_date">Available Start Date</label>
              <input id="start_date" type="date" required />
            </div>
            <div>
              <label for="langs">Preferred Languages</label>
              <select id="langs" multiple>
                <option value="en">English</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
              </select>
            </div>
            <div>
              <button id="relocate_switch" type="button" role="switch" aria-checked="false" aria-label="Willing to relocate">No</button>
            </div>
            <fieldset data-automation-id="workExperience-1">
              <legend>Work History 1</legend>
              <label for="co_1">Company</label><input id="co_1" type="text" />
              <label for="st_1">Role Start Date</label><input id="st_1" type="month" />
            </fieldset>
            <fieldset data-automation-id="workExperience-2">
              <legend>Work History 2</legend>
              <label for="co_2">Company</label><input id="co_2" type="text" />
              <label for="st_2">Role Start Date</label><input id="st_2" type="month" />
            </fieldset>
            <div>
              <label id="country_lbl" for="country_combo">Work Country</label>
              <input id="country_combo" role="combobox" aria-labelledby="country_lbl" aria-controls="country_list" aria-expanded="false" aria-autocomplete="list" />
              <div id="country_list" role="listbox" hidden></div>
            </div>
            <div id="state_wrap" hidden>
              <label for="state_input">State</label>
              <input id="state_input" type="text" />
            </div>
            <div id="postal_wrap" hidden>
              <label for="postal_input">Postal Code</label>
              <input id="postal_input" type="text" />
            </div>
            <div id="spon_wrap" hidden>
              <label for="spon_select">Visa Sponsorship Required</label>
              <select id="spon_select">
                <option value="">Select</option>
                <option value="No">No</option>
                <option value="Yes">Yes</option>
              </select>
            </div>
            <div>
              <label for="resume_up">Resume</label>
              <input id="resume_up" type="file" accept=".pdf,.docx" />
            </div>
            <button type="submit">Submit Application</button>
          </form>
        </main>
        <script>
          const city = document.getElementById('controlled_city');
          let cityWipes = 0;
          city.addEventListener('input', () => {
            if (cityWipes === 0 && city.value) {
              cityWipes += 1;
              city.value = '';
            }
          });

          const sw = document.getElementById('relocate_switch');
          sw.addEventListener('click', () => {
            const next = sw.getAttribute('aria-checked') !== 'true';
            sw.setAttribute('aria-checked', String(next));
            sw.textContent = next ? 'Yes' : 'No';
          });

          const combo = document.getElementById('country_combo');
          const listbox = document.getElementById('country_list');
          const renderOpts = (items) => {
            listbox.innerHTML = '';
            for (const text of items) {
              const opt = document.createElement('div');
              opt.setAttribute('role', 'option');
              opt.textContent = text;
              opt.addEventListener('click', () => {
                combo.value = text;
                combo.setAttribute('aria-expanded', 'false');
                listbox.hidden = true;
                document.getElementById('state_wrap').hidden = false;
                document.getElementById('state_input').value = '';
              });
              listbox.appendChild(opt);
            }
          };
          combo.addEventListener('click', () => {
            combo.setAttribute('aria-expanded', 'true');
            listbox.hidden = false;
            setTimeout(() => renderOpts(['United States', 'Canada', 'Germany']), 60);
          });
          combo.addEventListener('input', () => {
            const q = combo.value.toLowerCase();
            renderOpts(['United States', 'Canada', 'Germany'].filter((c) => c.toLowerCase().includes(q)));
          });

          document.getElementById('state_input').addEventListener('input', (e) => {
            if (e.target.value) document.getElementById('postal_wrap').hidden = false;
          });
          document.getElementById('postal_input').addEventListener('input', (e) => {
            if (e.target.value) document.getElementById('spon_wrap').hidden = false;
          });
        </script>
      </body>
      </html>`,
      { waitUntil: 'domcontentloaded' },
    );
    await injectRuntime(page);

    const result = await page.evaluate(async () => {
      const rt = window.__AUTOFILL_RUNTIME__;
      const initialFields = rt.form.extractForm(document);

      const findBy = (label, sectionIndex) => {
        const hit = initialFields.find(
          (f) => f.label === label && (sectionIndex === undefined || f.sectionIndex === sectionIndex),
        );
        if (!hit) {
          throw new Error(
            `Missing field "${label}" (sectionIndex=${String(sectionIndex)}) in [${initialFields
              .map((f) => `${f.label}@${String(f.sectionIndex)}`)
              .join(', ')}]`,
          );
        }
        return hit;
      };

      const firstBatch = [
        { fieldId: findBy('First Name').fieldId, label: 'First Name', value: 'Ada' },
        { fieldId: findBy('Current City').fieldId, label: 'Current City', value: 'Austin' },
        { fieldId: findBy('Available Start Date').fieldId, label: 'Available Start Date', value: 'May 15, 2026' },
        { fieldId: findBy('Preferred Languages').fieldId, label: 'Preferred Languages', value: 'English', choices: ['English', 'French'] },
        { fieldId: findBy('Willing to relocate').fieldId, label: 'Willing to relocate', value: 'Yes' },
        { fieldId: findBy('Company', 0).fieldId, label: 'Company', value: 'Acme Corp' },
        { fieldId: findBy('Role Start Date', 0).fieldId, label: 'Role Start Date', value: '2021-04-01' },
        { fieldId: findBy('Company', 1).fieldId, label: 'Company', value: 'Globex Labs' },
        { fieldId: findBy('Role Start Date', 1).fieldId, label: 'Role Start Date', value: '2024-02-01' },
      ];

      const initialOutcomes = rt.form.fillByLabel(document, firstBatch);
      const cityOutcome = initialOutcomes.find((o) => o.label === 'Current City');

      // Recover controlled city reset via recovery.recoverDomWrite
      const cityField = findBy('Current City');
      const recoveryResult = await rt.recovery.recoverDomWrite({
        fill: { fieldId: cityField.fieldId, frame: 0, form: 0, label: 'Current City', value: 'Austin' },
        field: { ...cityField, frame: 0 },
        outcome: cityOutcome,
        readLiveFields: async () => rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 })),
        retryWrite: async (nextFill) => rt.form.fillByLabel(document, [nextFill])[0],
      });

      // Execute async custom combobox -> reveals State -> Postal Code -> Visa Sponsorship cascade
      const openReply = await rt.combobox.runStep(document, { frame: 0, form: 0, index: 0, label: 'Work Country', action: 'open' });
      const optsReply = await rt.combobox.runStep(document, { frame: 0, form: 0, index: 0, label: 'Work Country', action: 'options' });
      const selReply = await rt.combobox.runStep(document, { frame: 0, form: 0, index: 0, label: 'Work Country', action: 'select', value: 'United States' });
      const verReply = await rt.combobox.runStep(document, { frame: 0, form: 0, index: 0, label: 'Work Country', action: 'verify', value: 'United States' });

      const mustFind = (list, label, sectionIndex) => {
        const hit = list.find((cand) => cand.label === label && (sectionIndex === undefined || cand.sectionIndex === sectionIndex));
        if (!hit) {
          throw new Error(`Missing "${label}" (section=${sectionIndex}) after combo=${JSON.stringify([openReply, optsReply, selReply, verReply])} in [${list.map((c) => c.label).join(', ')}]`);
        }
        return hit;
      };

      // Wave 2: State revealed
      const stateFields = rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 }));
      const stateField = mustFind(stateFields, 'State');
      rt.form.fillByLabel(document, [{ fieldId: stateField.fieldId, label: 'State', value: 'Texas' }]);

      // Wave 3: Postal revealed
      const postalFields = rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 }));
      const postalField = mustFind(postalFields, 'Postal Code');
      rt.form.fillByLabel(document, [{ fieldId: postalField.fieldId, label: 'Postal Code', value: '78701' }]);

      // Wave 4: Visa Sponsorship revealed
      const sponFields = rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 }));
      const sponField = mustFind(sponFields, 'Visa Sponsorship Required');
      rt.form.fillByLabel(document, [{ fieldId: sponField.fieldId, label: 'Visa Sponsorship Required', value: 'No' }]);

      // Stage 3 verification: ensure detectFrameworkResets reports zero missed resets across all filled fields
      const finalFields = rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 }));
      const ledger = new Map();
      const verified = [
        ['First Name', 'Ada', undefined],
        ['Current City', 'Austin', undefined],
        ['Available Start Date', '2026-05-15', undefined],
        ['Willing to relocate', 'Yes', undefined],
        ['Company', 'Acme Corp', 0],
        ['Company', 'Globex Labs', 1],
        ['Work Country', 'United States', undefined],
        ['State', 'Texas', undefined],
        ['Postal Code', '78701', undefined],
        ['Visa Sponsorship Required', 'No', undefined],
      ];
      for (const [label, value, sectionIndex] of verified) {
        const f = mustFind(finalFields, label, sectionIndex);
        ledger.set(`${f.frame}:${f.fieldId}`, {
          fieldId: `${f.frame}:${f.fieldId}`,
          frame: 0,
          form: f.form,
          section: f.section,
          sectionIndex: f.sectionIndex,
          widgetType: f.widgetType,
          label: f.label,
          state: 'verified_filled',
          value,
          attempts: 1,
        });
      }
      const postResets = rt.recovery.detectFrameworkResets(ledger, finalFields);

      return {
        initialCount: initialFields.length,
        cityInitialStatus: cityOutcome.status,
        cityRecovered: recoveryResult.recovered,
        comboStatuses: [openReply.status, optsReply.status, selReply.status, verReply.status],
        comboOptions: optsReply.options,
        postResets: postResets.map((r) => ({ label: r.record.label, expected: r.record.value, observed: r.liveField.value })),
        domValues: {
          firstName: document.getElementById('first_name').value,
          city: document.getElementById('controlled_city').value,
          startDate: document.getElementById('start_date').value,
          langs: Array.from(document.getElementById('langs').selectedOptions).map((o) => o.textContent),
          relocate: document.getElementById('relocate_switch').getAttribute('aria-checked'),
          co1: document.getElementById('co_1').value,
          st1: document.getElementById('st_1').value,
          co2: document.getElementById('co_2').value,
          st2: document.getElementById('st_2').value,
          country: document.getElementById('country_combo').value,
          state: document.getElementById('state_input').value,
          postal: document.getElementById('postal_input').value,
          spon: document.getElementById('spon_select').value,
        },
      };
    });

    expect(result.cityInitialStatus).toBe('not_fillable');
    expect(result.cityRecovered).toBe(true);
    expect(result.comboStatuses).toEqual(['opened', 'open', 'selected', 'verified']);
    expect(result.comboOptions).toEqual(['United States', 'Canada', 'Germany']);
    expect(result.postResets).toEqual([]);
    expect(result.domValues).toEqual({
      firstName: 'Ada',
      city: 'Austin',
      startDate: '2026-05-15',
      langs: ['English', 'French'],
      relocate: 'true',
      co1: 'Acme Corp',
      st1: '2021-04',
      co2: 'Globex Labs',
      st2: '2024-02',
      country: 'United States',
      state: 'Texas',
      postal: '78701',
      spon: 'No',
    });
  });

  test('runs end-to-end Phase 0->4 browser flow: provenance-merged resume context -> Chromium autofill -> manual missing-answer saveback offers', async ({ page }) => {
    // Dynamically import server/pure Phase 0 pipeline in Node before executing DOM fill in real Chromium
    const { parseResumeFile } = await import('../../src/lib/profile/resume-parser.ts');
    const { mergeResumeExtractionWithProvenance, trackManualProfileEdits } = await import('../../src/lib/profile/provenance.ts');
    const { DEFAULT_PROFILE } = await import('../../src/lib/profile/profile-store.ts');

    const manualProfile = trackManualProfileEdits(DEFAULT_PROFILE, {
      ...DEFAULT_PROFILE,
      contacts: {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '+1 201 555 0101',
        location: 'Austin, TX',
        links: ['https://linkedin.com/in/ada-manual'],
      },
    });
    const cvText = 'Ada Lovelace\nada@example.com | +1 201 555 0120\nSoftware Engineer at Analytical Engines (2021 - 2024)\nSkills: TypeScript, PostgreSQL';
    const parsed = await parseResumeFile(Buffer.from(cvText), 'ada.txt', cvText.length);
    const merged = mergeResumeExtractionWithProvenance(manualProfile, parsed.profile, { documentId: 'doc-e2e-1' });

    // Confirm replacement phone conflicted cleanly while preserving manual '+1 201 555 0101'
    expect(merged.contacts.phone).toBe('+1 201 555 0101');
    expect(merged.pendingConflicts?.some((c) => c.field === 'contacts.phone')).toBe(true);
    expect(merged.workHistory.length).toBeGreaterThanOrEqual(1);

    await page.setContent(`
      <!doctype html>
      <html>
        <head><title>Universal Portal E2E</title></head>
        <body>
          <form id="e2e-form">
            <label for="f_name">Full Name</label><input id="f_name" type="text" required />
            <label for="f_email">Email Address</label><input id="f_email" type="email" required />
            <label for="f_phone">Phone Number</label><input id="f_phone" type="tel" required />
            <label for="f_notice">Notice Period</label><input id="f_notice" type="text" />
            <label for="f_why">Why would you like to join our team?</label><textarea id="f_why"></textarea>
            <label for="f_cv">Resume</label><input id="f_cv" type="file" />
            <button type="submit">Apply</button>
          </form>
        </body>
      </html>
    `);
    await injectRuntime(page);

    // 1. Autofill known fields from the provenance-merged confirmed profile in real Chromium
    const autofillResult = await page.evaluate((profileData) => {
      const rt = window.__AUTOFILL_RUNTIME__;
      const fields = rt.form.extractForm(document);
      const fills = [];
      for (const f of fields) {
        if (/full name/i.test(f.label)) fills.push({ fieldId: f.fieldId, label: f.label, value: profileData.fullName });
        else if (/email/i.test(f.label)) fills.push({ fieldId: f.fieldId, label: f.label, value: profileData.email });
        else if (/phone/i.test(f.label)) fills.push({ fieldId: f.fieldId, label: f.label, value: profileData.phone });
      }
      const outcomes = rt.form.fillByLabel(document, fills);
      return { fields, outcomes };
    }, merged.contacts);

    expect(autofillResult.outcomes.every((o) => o.status === 'filled')).toBe(true);
    await expect(page.locator('#f_phone')).toHaveValue('+1 201 555 0101');

    // 2. Candidate manually enters missing fields directly in Chromium UI
    await page.fill('#f_notice', '14 days');
    await page.fill('#f_why', 'Designing reliable distributed systems.');

    // 3. Extension detects both saveback targets cleanly ('screening' for Notice Period, 'answer_bank' for custom Q)
    const offers = await page.evaluate(() => {
      const rt = window.__AUTOFILL_RUNTIME__;
      const live = rt.form.extractForm(document).map((f) => ({ ...f, frame: 0 }));
      const autofilled = new Set(['full name', 'email address', 'phone number']);
      return {
        missingProfileOffers: rt.answerOffer.missingProfileAnswersToOffer(live, autofilled),
        bankOffers: rt.answerOffer.answersToOffer(live, autofilled),
      };
    });

    expect(offers.missingProfileOffers).toEqual([
      {
        key: '0:3:noticePeriod',
        question: 'Notice Period',
        answer: '14 days',
        target: 'screening',
        profileKey: 'noticePeriod',
      },
    ]);
    expect(offers.bankOffers).toEqual([
      {
        key: '0:4',
        question: 'Why would you like to join our team?',
        answer: 'Designing reliable distributed systems.',
      },
    ]);
  });

  test('Greenhouse 29-field style form: modern React-Select portal, async city retry, campus school, dropzone resume, and post-submit receipt', async ({ page }) => {
    await page.setContent(`
      <!doctype html>
      <html lang="en">
      <body>
        <main>
          <h1>Senior Engineer at NextKin</h1>
          <form id="gh-form">
            <div><label for="fn">First Name*</label><input id="fn" required /></div>
            <div><label for="ln">Last Name*</label><input id="ln" required /></div>
            <div><label for="em">Email*</label><input id="em" type="email" required /></div>
            <div><label for="ph">Phone*</label><input id="ph" type="tel" required /></div>

            <div class="select__container">
              <label for="country">Country*</label>
              <div class="select__control" id="country-ctrl">
                <input id="country" role="combobox" aria-expanded="false" aria-required="true" />
              </div>
            </div>

            <div class="select__container">
              <label for="city">Location (City)*</label>
              <div class="select__control">
                <input id="city" role="combobox" aria-expanded="false" aria-required="true" />
              </div>
            </div>

            <fieldset>
              <legend>Education</legend>
              <div>
                <label for="school">School*</label>
                <div class="select__container">
                  <div class="select__control"><input id="school" role="combobox" aria-expanded="false" aria-required="true" /></div>
                </div>
              </div>
              <div>
                <label for="degree">Degree*</label>
                <div class="select__container">
                  <div class="select__control"><input id="degree" role="combobox" aria-expanded="false" aria-required="true" /></div>
                </div>
              </div>
            </fieldset>

            <div class="field file-upload">
              <span id="cv-lbl">Resume/CV*</span>
              <button type="button">Attach</button>
              <div class="hidden-wrap">
                <input id="cv-file" type="file" hidden aria-labelledby="cv-lbl" accept=".pdf,.docx" />
              </div>
            </div>

            <button type="submit">Submit application</button>
          </form>
          <section id="confirm-view" hidden>
            <h2>Thank you for applying to NextKin!</h2>
          </section>
        </main>
        <script>
          const makePortalSelect = (inputId, getOptions) => {
            const input = document.getElementById(inputId);
            const ctrl = input.parentElement;
            let focused = false;
            let portal = null;
            const closePortal = () => {
              input.setAttribute('aria-expanded', 'false');
              portal?.remove();
              portal = null;
            };
            const openPortal = (query = '') => {
              const opts = getOptions(query);
              input.setAttribute('aria-expanded', 'true');
              if (!portal) {
                portal = document.createElement('div');
                portal.setAttribute('role', 'listbox');
                document.body.appendChild(portal);
              }
              portal.innerHTML = '';
              for (const text of opts) {
                const div = document.createElement('div');
                div.setAttribute('role', 'option');
                div.textContent = text;
                div.addEventListener('mousedown', () => {
                  let chip = ctrl.querySelector('.select__single-value');
                  if (!chip) {
                    chip = document.createElement('div');
                    chip.className = 'select__single-value';
                    ctrl.prepend(chip);
                  }
                  chip.textContent = text;
                  input.value = '';
                  closePortal();
                });
                portal.appendChild(div);
              }
            };
            input.addEventListener('focus', () => { focused = true; });
            input.addEventListener('keydown', (ev) => {
              if (focused && ev.key === 'ArrowDown') openPortal(input.value);
            });
            input.addEventListener('input', () => openPortal(input.value));
          };

          makePortalSelect('country', () => ['Canada', 'India', 'United Kingdom', 'United States']);
          makePortalSelect('city', (q) => q.trim() === 'Austin' ? ['Austin, TX, United States'] : []);
          makePortalSelect('school', () => ['Jawaharlal Nehru Technological University, Hyderabad', 'MIT']);
          makePortalSelect('degree', () => ["Associate's Degree", "Bachelor's Degree", "Master's Degree"]);

          const cvInput = document.getElementById('cv-file');
          const cvWrap = document.querySelector('.file-upload');
          cvInput.addEventListener('change', () => {
            cvInput.value = '';
            const pill = document.createElement('span');
            pill.textContent = 'Bhargav_Resume.docx';
            const rem = document.createElement('button');
            rem.type = 'button';
            rem.textContent = 'Remove';
            cvWrap.append(pill, rem);
          });

          document.getElementById('gh-form').addEventListener('submit', (e) => {
            e.preventDefault();
            document.getElementById('gh-form').hidden = true;
            document.getElementById('confirm-view').hidden = false;
          });
        </script>
      </body>
      </html>
    `);
    await injectRuntime(page);

    const res = await page.evaluate(async () => {
      const rt = window.__AUTOFILL_RUNTIME__;
      const stats = rt.form.collectFillableWithStats(document).stats;
      const resumeDetail = rt.form.attachSavedResumeDetailed(document, 0, {
        filename: 'Bhargav_Resume.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        base64: btoa('PK\u0003\u0004'),
      });
      const simpleOutcomes = rt.form.fillByLabel(document, [
        { label: 'First Name*', value: 'Bhargav' },
        { label: 'Last Name*', value: 'Reddy' },
        { label: 'Email*', value: 'bhargav@example.com' },
        { label: 'Phone*', value: '5551234567' },
      ]);

      await rt.combobox.open(document, 'Country*');
      const countryOpts = rt.combobox.options(document, 'Country*').options;
      await rt.combobox.select(document, 'Country*', 'United States');
      const countryVerify = rt.combobox.verify(document, 'Country*', 'United States');

      await rt.combobox.runStep(document, { action: 'query', label: 'Location (City)*', value: 'Austin, TX' });
      await rt.combobox.runStep(document, { action: 'query', label: 'Location (City)*', value: 'Austin' });
      const cityOpts = rt.combobox.options(document, 'Location (City)*').options;
      await rt.combobox.select(document, 'Location (City)*', cityOpts[0]);
      const cityVerify = rt.combobox.verify(document, 'Location (City)*', cityOpts[0]);

      await rt.combobox.open(document, 'School*');
      const schoolOpts = rt.combobox.options(document, 'School*').options;
      const schoolMatch = rt.fieldKeys.offeredChoice('Jawaharlal Nehru Technological University', schoolOpts, 'School*');
      await rt.combobox.select(document, 'School*', schoolMatch);

      await rt.combobox.open(document, 'Degree*');
      const degOpts = rt.combobox.options(document, 'Degree*').options;
      const degMatch = rt.fieldKeys.offeredChoice('Bachelor of Technology in Computer Science and Engineering', degOpts, 'Degree*');
      await rt.combobox.select(document, 'Degree*', degMatch);

      return {
        stats,
        resumeDetail,
        simpleOutcomes,
        countryOpts,
        countryVerify,
        cityOpts,
        cityVerify,
        schoolMatch,
        degMatch,
      };
    });

    expect(res.resumeDetail.status).toBe('attached');
    expect(res.simpleOutcomes.every((o) => o.status === 'filled')).toBe(true);
    expect(res.countryVerify.status).toBe('verified');
    expect(res.cityVerify.status).toBe('verified');
    expect(res.schoolMatch).toBe('Jawaharlal Nehru Technological University, Hyderabad');
    expect(res.degMatch).toBe("Bachelor's Degree");

    await page.click('button[type="submit"]');
    const evidence = await page.evaluate(() => window.__AUTOFILL_RUNTIME__.applicationCapture.applicationReceiptEvidence(document));
    expect(evidence).toMatch(/thank you for applying/i);
  });

  test('handles multi-option pill buttons (excluding nav/submit), masked & year-only dates, manual clear protection, and Shadow DOM portal dropdowns', async ({ page }) => {
    await page.setContent(`
      <!doctype html>
      <html>
      <body>
        <form id="portal-form">
          <div role="radiogroup" aria-labelledby="np-label">
            <span id="np-label">Notice period</span>
            <button type="button" aria-pressed="false">Immediate</button>
            <button type="button" aria-pressed="false">15 days</button>
            <button type="button" aria-pressed="false">30 days</button>
            <button type="button" aria-pressed="false">60 days</button>
          </div>
          <label for="start-date">Available Start Date</label>
          <input id="start-date" type="date" />
          <label for="grad-masked">Graduation Month</label>
          <input id="grad-masked" type="text" placeholder="MM/YYYY" />
          <label for="manual-note">Preferred city</label>
          <input id="manual-note" type="text" value="Initial" />
          <div id="shadow-host"></div>
          <div id="shadow-portal" role="listbox" hidden>
            <div role="option">Senior Engineer</div>
          </div>
          <div class="nav-actions">
            <button type="button">Previous</button>
            <button type="button">Next</button>
            <button type="submit">Submit application</button>
          </div>
        </form>
        <script>
          document.querySelectorAll('[role="radiogroup"] button').forEach((btn) => {
            btn.addEventListener('click', () => {
              document.querySelectorAll('[role="radiogroup"] button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
              btn.setAttribute('aria-pressed', 'true');
            });
          });
          const host = document.getElementById('shadow-host');
          const shadow = host.attachShadow({ mode: 'open' });
          shadow.innerHTML = '<label for="srole">Role track</label><button id="srole" type="button" role="combobox" aria-controls="shadow-portal" aria-expanded="false">Select...</button>';
          const trigger = shadow.getElementById('srole');
          const portal = document.getElementById('shadow-portal');
          trigger.addEventListener('click', () => {
            trigger.setAttribute('aria-expanded', 'true');
            portal.hidden = false;
          });
          portal.querySelector('[role="option"]').addEventListener('click', () => {
            trigger.textContent = 'Senior Engineer';
            trigger.setAttribute('aria-expanded', 'false');
            portal.hidden = true;
          });
        </script>
      </body>
      </html>
    `);
    await injectRuntime(page);

    const out = await page.evaluate(async () => {
      const rt = window.__AUTOFILL_RUNTIME__;
      const fields = rt.form.extractForm(document);
      const pillOutcome = rt.form.fillByLabel(document, [{ label: 'Notice period', value: '30 days', choices: ['30 days'] }]);
      // Year-only or Month+Year MUST NOT fabricate day 01 on <input type="date">.
      const badDateOutcome = rt.form.fillByLabel(document, [{ label: 'Available Start Date', value: '2024-12' }]);
      const maskedMonthOutcome = rt.form.fillByLabel(document, [{ label: 'Graduation Month', value: '2024-12' }]);
      // Deliberate manual clear must block subsequent autofill even after React replaces node.
      const manualInput = document.getElementById('manual-note');
      manualInput.value = '';
      rt.form.markUserEdited(manualInput);
      const replacement = document.createElement('input');
      replacement.id = 'manual-note';
      replacement.type = 'text';
      manualInput.replaceWith(replacement);
      const afterClearOutcome = rt.form.fillByLabel(document, [{ label: 'Preferred city', value: 'Austin' }]);

      await rt.combobox.open(document, 'Role track');
      await rt.combobox.select(document, 'Role track', 'Senior Engineer');
      const roleVerify = rt.combobox.verify(document, 'Role track', 'Senior Engineer');
      return {
        labels: fields.map((f) => f.label),
        pillStatus: pillOutcome[0]?.status,
        badDateStatus: badDateOutcome[0]?.status,
        startDateVal: document.getElementById('start-date').value,
        maskedMonthStatus: maskedMonthOutcome[0]?.status,
        maskedMonthVal: document.getElementById('grad-masked').value,
        afterClearStatus: afterClearOutcome[0]?.status,
        manualReplacedVal: document.getElementById('manual-note').value,
        roleVerify,
      };
    });

    expect(out.labels).toContain('Notice period');
    expect(out.labels).not.toContain('Next');
    expect(out.pillStatus).toBe('filled');
    expect(out.badDateStatus).toBe('no_option');
    expect(out.startDateVal).toBe('');
    expect(out.maskedMonthStatus).toBe('filled');
    expect(out.maskedMonthVal).toBe('12/2024');
    expect(out.afterClearStatus).toBe('not_fillable');
    expect(out.manualReplacedVal).toBe('');
    expect(out.roleVerify.status).toBe('verified');
  });
});
