import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('wxt/browser', () => ({ browser: {
  runtime: { sendMessage },
  tabs: { query: async () => [{ id: 1, url: 'https://jobs.example.test/apply' }] },
} }));
vi.mock('./nextkinhr', async () => {
  const actual = await vi.importActual<typeof import('./nextkinhr')>('./nextkinhr');
  return {
    ...actual,
    getAutofillSessionProfile: vi.fn().mockResolvedValue({ data: {
      first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
    } }),
    getAutofillSettings: vi.fn(),
    getDemographicPreferences: vi.fn().mockResolvedValue({ enabled: false, answers: {} }),
    getReusableAnswers: vi.fn().mockResolvedValue([]),
    getSavedResumeFile: vi.fn(),
    requestAutofillPlan: vi.fn(),
    requestAutofillChoice: vi.fn(),
    generateAutofillAnswer: vi.fn(),
    saveBankAnswer: vi.fn(),
    saveDemographicAnswer: vi.fn(),
    saveProfileScreeningAnswer: vi.fn(),
    saveProfileContactPatch: vi.fn(),
  };
});
vi.mock('./analytics', () => ({ track: vi.fn() }));

import type { AutofillRunMetrics, FieldLifecycleRecord } from '../../src/lib/ai/autofill-api-types';
import { runAutofill, saveChosenAnswers, type FillPanel } from './formFill';
import { extractForm, fillByLabel } from './form';
import { planFormBatch } from '../../src/lib/ai/planner';
import { buildVerifiedFacts } from '../../src/lib/ai/verified-facts';
import { isAutofillProse } from './autofillSafety';
import {
  ExtensionApiError,
  getAutofillSessionProfile,
  getAutofillSettings,
  getDemographicPreferences,
  getReusableAnswers,
  getSavedResumeFile,
  requestAutofillPlan,
  requestAutofillChoice,
  generateAutofillAnswer,
  saveBankAnswer,
  saveDemographicAnswer,
  saveProfileScreeningAnswer,
  saveProfileContactPatch,
} from './nextkinhr';

const field = (index: number, label: string, extra: Record<string, unknown> = {}) => ({
  index, form: 0, frame: 0, tag: 'input', type: 'text', label, value: '', ...extra,
});

it('attaches the active candidate’s saved résumé in the observed application frame', async () => {
  const resume = { filename: 'Saved.pdf', mimeType: 'application/pdf', base64: 'JVBERi0xLjc=' };
  vi.mocked(getSavedResumeFile).mockResolvedValueOnce(resume);
  vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
    meta: { candidateId: 'candidate-with-resume' },
    data: {} as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'],
  });
  sendMessage.mockReset();
  sendMessage.mockImplementation(async ({ kind }) => {
    if (kind === 'GET_FRAMED_FORM') return {
      kind: 'FRAMED_FORM', fields: [],
      uploads: [{ frame: 2, form: 1, resume: true, documentKey: 'application-document' }],
    };
    if (kind === 'ATTACH_SAVED_RESUME') return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
    return undefined;
  });
  const notice = vi.fn();
  await runAutofill('t', {
    notice, offerOverride: vi.fn(), known: vi.fn(), refused: vi.fn(), refreshPlan: async () => {},
    walk: { filling: vi.fn(), stopped: () => false, wrote: vi.fn(), answered: vi.fn() },
  }, new AbortController().signal);

  expect(getSavedResumeFile).toHaveBeenCalledWith('candidate-with-resume', 't', expect.any(AbortSignal));
  expect(sendMessage).toHaveBeenCalledWith({
    kind: 'ATTACH_SAVED_RESUME', target: { tabId: 1, url: 'https://jobs.example.test/apply' },
    frame: 2, form: 1, documentKey: 'application-document', resume,
  });
  expect(notice).toHaveBeenCalledWith('Saved résumé attached. Review it before submitting.');
});

describe('deterministicAutofill job-alert guard', () => {
  beforeEach(() => {
    sendMessage.mockReset();
    sendMessage.mockImplementation(async (m: { kind: string }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return { kind: 'FRAMED_FORM', fields: [field(0, 'First name'), field(1, 'Email')], uploads: [] };
      }
      return { kind: 'FILL_OUTCOMES', outcomes: [{ status: 'filled' }] };
    });
  });

  it('declines a form with no CV upload, and fills it only when forced', async () => {
    const notices: string[] = [];
    const offer = vi.fn();
    const panel = {
      notice: (t: string) => void notices.push(t),
      offerOverride: offer,
      walk: { filling() {}, stopped: () => false, wrote() {}, answered() {} },
      refreshPlan: async () => {},
      known() {},
      refused() {},
    } as FillPanel;

    const signal = new AbortController().signal;
    await runAutofill('t', panel, signal);
    const fillCalls = () => sendMessage.mock.calls.filter(([m]) => m.kind === 'FILL_BY_LABEL');
    expect(fillCalls()).toHaveLength(0);
    expect(notices.some((n) => n.includes("doesn't look like the application form"))).toBe(true);
    const run = offer.mock.calls.find(([f]) => typeof f === 'function')?.[0];
    expect(run).toBeTypeOf('function');

    vi.useFakeTimers();
    const p = run(signal);
    await vi.runAllTimersAsync();
    await p;
    vi.useRealTimers();
    expect(fillCalls().length).toBeGreaterThan(0);
  });

  it('fills a confirmed banked start date before loading AI settings', async () => {
    vi.mocked(getAutofillSettings).mockClear();
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      data: {} as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'],
      meta: { candidateId: 'candidate' },
    });
    vi.mocked(getReusableAnswers).mockResolvedValueOnce([
      { topic: 'start_date', question: 'When can you start?', answer: '2027-02-01', provenance: 'candidate' },
    ]);
    const label = 'What is your earliest start date?';
    let written = '';
    sendMessage.mockImplementation(async (message) => {
      if (message.kind === 'GET_FRAMED_FORM') {
        return { kind: 'FRAMED_FORM', fields: [field(0, label, { value: written })], uploads: [{ frame: 0, form: 0 }] };
      }
      if (message.kind === 'FILL_BY_LABEL') {
        written = message.fills[0].value;
        return { kind: 'FILL_OUTCOMES', outcomes: [{ label, status: 'filled' }] };
      }
      return { kind: 'FILL_OUTCOMES', outcomes: [] };
    });
    const panel: FillPanel = {
      notice: vi.fn(), offerOverride: vi.fn(), known: vi.fn(), refused: vi.fn(), refreshPlan: async () => {},
      walk: { filling: vi.fn(), stopped: () => false, wrote: vi.fn(), answered: vi.fn() },
    };
    vi.useFakeTimers();
    try {
      const pending = runAutofill('t', panel, new AbortController().signal);
      await vi.runAllTimersAsync();
      await pending;
    } finally {
      vi.useRealTimers();
    }
    expect(written).toBe('2027-02-01');
    expect(getAutofillSettings).not.toHaveBeenCalled();
  });

  it('fills optional demographic groups, intended country, age, and behavioral prose questions', async () => {
    expect(isAutofillProse('Describe a mistake you made in recent years and how did you change your approach afterward?')).toBe(true);
    expect(isAutofillProse('How did you handle a conflict and how did you change your approach afterward?')).toBe(true);
    expect(isAutofillProse('How many years of experience?')).toBe(false);

    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-1' },
      data: {
        full_name: 'Ilya S',
        first_name: 'Ilya',
        last_name: 'S',
        email: 'i@x.io',
        phone: '',
        location: '',
        country: 'United States',
        intended_work_country: 'United States',
        linkedin: '',
        github: '',
        portfolio: '',
        authorized_countries: 'US',
        visa_sponsorship_needed: '',
        desired_salary: '',
        notice_period: '',
        willing_to_relocate: '',
        age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();
    vi.mocked(requestAutofillPlan).mockResolvedValue({
      ok: true,
      executableFills: [
        { fieldId: '0:0:4', label: 'What is your current age?', value: '25–39 years old', grounded: true },
        { fieldId: '0:0:6', label: 'Race / Ethnicity', value: 'Asian or Asian American', grounded: true },
        { fieldId: '0:0:7', label: 'Do you identify as any of the following?', value: 'Person with disability, Parent', grounded: true },
        { fieldId: '0:0:8', label: 'He/him', value: 'true', grounded: true },
      ],
      deferredPlans: [{ fieldId: '0:0:5', label: 'What is your gender identity?' }],
    });
    vi.mocked(requestAutofillChoice).mockResolvedValue({ ok: true, choice: 'Man' });
    vi.mocked(generateAutofillAnswer).mockResolvedValueOnce({ ok: true, answer: 'I learned to verify early.' });

    const pageFields = [
      field(0, 'First name', { required: true }),
      field(1, 'Email', { required: true }),
      field(2, 'Describe a mistake you made in recent years and how did you change your approach afterward?', { tag: 'textarea', required: true }),
      field(3, 'Which country do you intend to work from?', { combo: true, required: false }),
      field(4, 'What is your current age?', { tag: 'select', type: 'select', options: ['18-24', '25–39 years old', '40-55'], required: false }),
      field(5, 'What is your gender identity?', { combo: true, required: false }),
      field(6, 'Race / Ethnicity', { type: 'checkbox', multiple: true, options: ['Asian or Asian American', 'Black or African American', 'Hispanic or Latine', 'White', 'I prefer not to answer'], required: false }),
      field(7, 'Do you identify as any of the following?', { type: 'checkbox', multiple: true, options: ['Person with disability', 'Neurodivergent', 'Veteran', 'Parent', 'None of the above'], required: false }),
      field(8, 'He/him', { type: 'checkbox', required: false }),
    ];

    const filled: Record<string, string> = {};
    let searchedCountry = false;
    sendMessage.mockImplementation(async (m: { kind: string; fills?: Array<{ label: string; value: string }>; step?: { action: string; label: string; value: string } }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        const { action, label, value } = m.step;
        if (action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (action === 'query' && label.includes('country')) {
          searchedCountry = value === 'United States';
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'queried' } };
        }
        if (action === 'options') {
          return {
            kind: 'COMBOBOX_REPLY',
            reply: {
              status: 'open',
              options: label.includes('country')
                ? searchedCountry ? ['US'] : ['Germany', 'Canada']
                : ['Man', 'Woman', 'Prefer not to say'],
            },
          };
        }
        if (action === 'select') {
          filled[label] = value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified' } };
      }
      return { kind: 'FILL_OUTCOMES', outcomes: [] };
    });

    const panel = {
      notice: vi.fn(),
      offerOverride: vi.fn(),
      walk: { filling: vi.fn(), stopped: () => false, wrote: vi.fn(), answered: vi.fn() },
      refreshPlan: async () => {},
      known: vi.fn(),
      refused: vi.fn(),
    } as FillPanel;

    vi.useFakeTimers();
    const p = runAutofill('t', panel, new AbortController().signal);
    await vi.runAllTimersAsync();
    await p;
    vi.useRealTimers();

    expect(filled).toEqual({
      'First name': 'Ilya',
      'Email': 'i@x.io',
      'Describe a mistake you made in recent years and how did you change your approach afterward?': 'I learned to verify early.',
      'Which country do you intend to work from?': 'US',
      'What is your current age?': '25–39 years old',
      'He/him': 'true',
      'What is your gender identity?': 'Man',
      'Race / Ethnicity': 'Asian or Asian American',
      'Do you identify as any of the following?': 'Person with disability, Parent',
    });
  });

  function makePanel() {
    const notices: string[] = [];
    const panel: FillPanel = {
      notice: (text) => void notices.push(text),
      offerOverride: vi.fn(),
      walk: { filling: vi.fn(), stopped: () => false, wrote: vi.fn(), answered: vi.fn() },
      refreshPlan: async () => {},
      known: vi.fn(),
      refused: vi.fn(),
    };
    return { panel, notices };
  }

  async function runWithTimers(panel: FillPanel) {
    vi.useFakeTimers();
    try {
      const pending = runAutofill('t', panel, new AbortController().signal);
      await vi.runAllTimersAsync();
      await pending;
    } finally {
      vi.useRealTimers();
    }
  }

  it.each([[true, false], [true, true], [false, false]])('uses grounded live options for multi-select self-ID (enabled %s, options preloaded %s)', async (enabled, preloaded) => {
    const label = 'Race or ethnicity';
    const options = ['Asian', 'White', 'Black or African American'];
    const selected: string[] = [];
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({ meta: { candidateId: 'candidate' },
      data: {} as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'] });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => {
      const question = fields[0]!;
      if (question.combo) return preloaded
        ? { ok: true, deferredPlans: [], executableFills: [{ fieldId: question.id!, label, grounded: true, value: 'Asian, White' }] }
        : { ok: true, deferredFieldIds: [question.id!] };
      expect(question).toMatchObject({ multiple: true, options, combo: false });
      return { ok: true, executableFills: enabled ? [{ fieldId: question.id!, label, grounded: true, value: 'Asian, White' }] : [] };
    });
    sendMessage.mockImplementation(async (m) => {
      if (m.kind === 'GET_FRAMED_FORM') return { kind: 'FRAMED_FORM', uploads: [{ form: 0, frame: 0 }],
        fields: [field(0, label, { combo: true, widgetType: 'combobox', options: preloaded ? options : undefined, value: selected.join(', ') })] };
      if (m.kind !== 'COMBOBOX_STEP') return undefined;
      const action = m.step.action;
      if (action === 'select') selected.push(m.step.value);
      return { kind: 'COMBOBOX_REPLY', reply: { options, multiple: true, status:
        action === 'open' ? 'opened' : action === 'options' ? 'open' : action === 'select' ? 'selected' : 'verified' } };
    });
    await runWithTimers(makePanel().panel);
    expect(selected).toEqual(enabled ? ['Asian', 'White'] : []);
  });

  it.each(['document', 'nested web component'])('fills an unbranded application in a %s and rescans conditional questions', async (layout) => {
    document.body.innerHTML = '<form><label>Email<input id="alert"></label></form><main></main>';
    const mount = document.querySelector('main')!;
    const root = layout === 'document' ? mount : mount.attachShadow({ mode: 'open' });
    root.innerHTML = '<section></section>';
    const section = root.querySelector('section')!;
    const container = layout === 'document' ? section : section.attachShadow({ mode: 'open' });
    container.innerHTML = `
      <form>
        <div><input autocomplete="given-name"></div><div><input autocomplete="family-name"></div>
        <input aria-label="Email" type="email"><input aria-label="Phone" type="tel">
        <label>Postal code<input></label>
        <label>Are you legally authorized to work in Canada?<select><option value="">Choose</option><option>Yes</option></select></label>
        <label>Preferred shift<select><option value="">Choose</option><option>Morning</option></select></label>
        <fieldset><legend>Travel preference?</legend><label><input type="radio" name="travel">Often</label>
          <label><input type="radio" name="travel">Never</label></fieldset>
        <fieldset><legend>Which teams?</legend><label><input type="checkbox">Support</label>
          <label><input type="checkbox">Operations</label></fieldset>
        <div><span>Describe a project you led</span><div contenteditable="true" role="textbox"></div></div>
        <label>Password<input type="password"></label><label>Notes<input readonly></label></form>`;
    const application = container.querySelector('form')!;
    application.querySelectorAll('select')[1]!.addEventListener('change', () => {
      application.insertAdjacentHTML('beforeend', '<label>Preferred weekday<input></label>');
    });
    const data = { first_name: 'Ada', last_name: 'Example', email: 'ada@example.test', phone: '5550100', postal_code: '10001', authorized_countries: 'CA' };
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      data: data as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'], meta: { candidateId: 'candidate' },
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    const planned = new Map([['Are you legally authorized to work in Canada?', 'Yes'], ['Preferred shift', 'Morning'], ['Travel preference?', 'Often'],
      ['Which teams?', 'Support, Operations'], ['Preferred weekday', 'Friday']]);
    vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => ({
      ok: true, executableFills: fields.filter((f) => planned.has(f.label)).map((f) =>
        ({ fieldId: f.id!, label: f.label, value: planned.get(f.label)!, grounded: true })),
    }));
    vi.mocked(generateAutofillAnswer).mockResolvedValueOnce({ ok: true, answer: 'I led a migration.' });
    sendMessage.mockImplementation(async (m) => {
      if (m.kind === 'GET_FRAMED_FORM') return { kind: 'FRAMED_FORM', uploads: [],
        fields: extractForm(document).map((f) => Object.assign({}, f, { frame: 0 })) };
      if (m.kind === 'FILL_BY_LABEL') return { kind: 'FILL_OUTCOMES', outcomes: fillByLabel(document, m.fills) };
      return undefined;
    });
    await runWithTimers(makePanel().panel);
    const values = Array.from(application.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')).map((el) =>
      el instanceof HTMLInputElement && ['radio', 'checkbox'].includes(el.type) ? el.checked : el.value);
    expect(values).toEqual(['Ada', 'Example', 'ada@example.test', '5550100', '10001', 'Yes', 'Morning', true, false, true, true, '', '', 'Friday']);
    expect(application.querySelector('[contenteditable]')?.textContent).toBe('I led a migration.');
    expect(document.querySelector<HTMLInputElement>('#alert')?.value).toBe('');
  });

  it('(a) executes typeahead location combobox and linked boolean_buttons sponsorship in DOM order, skipping when combobox fails to commit, and re-planning on country mismatch', async () => {
    const locLabel = 'Which country do you intend to work from?';
    const sponLabel = 'Will you now or in the future require sponsorship for employment visa status to work in this location?';
    const usSponsorship = 'This role requires a US Citizen or Permanent Resident. Will you now or in the future require sponsorship for employment visa status?';

    const setupScenario = (opts: { commitMode: 'match' | 'did_not_commit' | 'mismatch_country'; explicitCountry?: boolean }) => {
      const question = opts.explicitCountry ? usSponsorship : sponLabel;
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: 'cand-a' },
        data: {
          full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
          phone: '', location: 'Austin, United States', linkedin: '', github: '', portfolio: '',
          authorized_countries: 'US', visa_sponsorship_needed: 'No',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(requestAutofillChoice).mockReset();

      vi.mocked(requestAutofillPlan).mockImplementation(async (input) => {
        if (input.fields.some((f) => f.label === locLabel)) {
          return {
            ok: true,
            deferredPlans: [{ fieldId: '0:0:0', label: locLabel, searchQuery: 'Austin, United States' }],
            executableFills: [
              {
                fieldId: '0:0:1', label: question, value: 'No', grounded: true,
                ...(opts.explicitCountry ? {} : { dependsOnFieldId: '0:0:0' }),
              },
            ],
          };
        }
        // Re-plan for sponsorship after Canada was committed instead of US
        return {
          ok: true,
          executableFills: [
            { fieldId: '0:0:1', label: question, value: 'Yes', grounded: true },
          ],
        };
      });
      vi.mocked(requestAutofillChoice).mockResolvedValue({
        ok: true,
        choice: opts.commitMode === 'mismatch_country' ? 'Toronto, Canada' : 'Austin, United States',
      });

      const pageFields = [
        field(0, locLabel, { combo: true, widgetType: 'combobox', helperText: 'Please list your city and country.' }),
        field(1, question, { type: 'radio', widgetType: 'boolean_buttons', options: ['Yes', 'No'] }),
      ];
      const filled: Record<string, string> = {};
      let queriedValue = '';
      sendMessage.mockImplementation(async (m: {
        kind: string;
        fills?: Array<{ label: string; value: string; onlyEmpty?: boolean }>;
        step?: { action: string; label: string; value: string };
      }) => {
        if (m.kind === 'GET_PAGE_SNAPSHOT') {
          return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Backend Engineer', headline: 'Backend Engineer', text: '' } };
        }
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
            uploads: [{ frame: 0, form: 0 }],
          };
        }
        if (m.kind === 'FILL_BY_LABEL') {
          for (const f of m.fills ?? []) {
            expect(f.onlyEmpty).toBe(true);
            filled[f.label] = f.value;
          }
          return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
        }
        if (m.kind === 'COMBOBOX_STEP' && m.step) {
          const { action, label, value } = m.step;
          if (action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
          if (action === 'query') {
            queriedValue = value;
            return { kind: 'COMBOBOX_REPLY', reply: { status: 'queried' } };
          }
          if (action === 'options') {
            return {
              kind: 'COMBOBOX_REPLY',
              reply: {
                status: 'open',
                options: queriedValue ? ['Austin, United States', 'Toronto, Canada'] : [],
              },
            };
          }
          if (action === 'select') {
            if (opts.commitMode === 'did_not_commit') {
              return { kind: 'COMBOBOX_REPLY', reply: { status: 'did_not_commit' } };
            }
            filled[label] = value;
            return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
          }
          if (action === 'verify') {
            return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[label] } };
          }
          if (action === 'clear') return { kind: 'COMBOBOX_REPLY', reply: { status: 'cleared' } };
        }
        return { kind: 'FILL_OUTCOMES', outcomes: [] };
      });
      return { filled, getQueried: () => queriedValue };
    };

    // 1. Success path
    {
      const { filled, getQueried } = setupScenario({ commitMode: 'match' });
      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(getQueried()).toBe('Austin, United States');
      expect(requestAutofillPlan).toHaveBeenCalledTimes(1);
      expect(vi.mocked(requestAutofillPlan).mock.calls[0]?.[0].fields[0]).toMatchObject({
        label: locLabel,
        helperText: 'Please list your city and country.',
        widgetType: 'combobox',
      });
      expect(requestAutofillChoice).toHaveBeenCalledWith(
        expect.objectContaining({
          question: expect.objectContaining({ label: locLabel, helperText: 'Please list your city and country.' }),
          options: ['Austin, United States', 'Toronto, Canada'],
        }),
        't',
        expect.any(AbortSignal),
      );
      expect(filled).toEqual({
        [locLabel]: 'Austin, United States',
        [sponLabel]: 'No',
      });
    }

    // 2. Failure path: did_not_commit -> dependent boolean_buttons NOT clicked
    {
      const { filled } = setupScenario({ commitMode: 'did_not_commit' });
      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(filled[locLabel]).toBeUndefined();
      expect(filled[sponLabel]).toBeUndefined();
    }
    {
      const { filled } = setupScenario({ commitMode: 'did_not_commit', explicitCountry: true });
      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(filled[locLabel]).toBeUndefined();
      expect(filled[usSponsorship]).toBe('No');
    }

    // 3. Country mismatch path: committed Canada instead of planned US -> re-requests plan with Canada
    {
      const { filled } = setupScenario({ commitMode: 'mismatch_country' });
      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(requestAutofillPlan).toHaveBeenCalledTimes(2);
      expect(vi.mocked(requestAutofillPlan).mock.calls[1]?.[0].context?.previouslyResolved).toEqual({
        [locLabel]: 'Toronto, Canada',
      });
      expect(filled).toEqual({
        [locLabel]: 'Toronto, Canada',
        [sponLabel]: 'Yes',
      });
    }
  });

  it('(b) fills US work-authorization radio grounded to authorized_countries', async () => {
    const label = 'Are you authorized to work in the United States?';
    for (const [authCountries, expected] of [['US', 'Yes'], ['CA', 'No']] as const) {
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: 'cand-b' },
        data: {
          full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
          phone: '', location: '', linkedin: '', github: '', portfolio: '',
          authorized_countries: authCountries, visa_sponsorship_needed: '',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockReset();
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockResolvedValueOnce({
        ok: true,
        executableFills: [{ fieldId: '0:0:0', label, value: expected, grounded: true }],
      });

      const filled: Record<string, string> = {};
      sendMessage.mockImplementation(async (m: { kind: string; fills?: Array<{ label: string; value: string }> }) => {
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: [field(0, label, { type: 'radio', widgetType: 'radio', options: ['Yes', 'No'], value: filled[label] ?? '' })],
            uploads: [{ frame: 0, form: 0 }],
          };
        }
        if (m.kind === 'FILL_BY_LABEL') {
          for (const f of m.fills ?? []) filled[f.label] = f.value;
          return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
        }
        return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://boards.greenhouse.io/acme/jobs/1', title: 'Engineer', headline: 'Engineer', text: '' } };
      });

      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(filled[label]).toBe(expected);
    }
  });

  it('(c) passes bundled communities checkbox_group to Phase B, splits comma-containing choices longest-first when enabled, and leaves unchecked when disabled', async () => {
    const label = 'Which of the following communities do you belong to?';
    const options = ['Asian, South Asian', 'Black or African American', 'Veteran', 'None of the above'];

    for (const enabled of [true, false]) {
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: 'cand-c' },
        data: {
          full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
          phone: '', location: '', linkedin: '', github: '', portfolio: '',
          authorized_countries: 'US', visa_sponsorship_needed: '',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(requestAutofillPlan).mockResolvedValueOnce({
        ok: true,
        executableFills: enabled
          ? [{ fieldId: '0:0:0', label, value: 'Asian, South Asian, Veteran', grounded: true }]
          : [],
      });

      const sentFills: Array<{ label: string; value: string; choices?: string[] }> = [];
      const filled: Record<string, string> = {};
      sendMessage.mockImplementation(async (m: { kind: string; fills?: Array<{ label: string; value: string; choices?: string[] }> }) => {
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: [field(0, label, { type: 'checkbox', multiple: true, widgetType: 'checkbox_group', options, value: filled[label] ?? '' })],
            uploads: [{ frame: 0, form: 0 }],
          };
        }
        if (m.kind === 'FILL_BY_LABEL') {
          for (const f of m.fills ?? []) {
            sentFills.push(f);
            filled[f.label] = f.value;
          }
          return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
        }
        return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Engineer', headline: 'Engineer', text: '' } };
      });

      const { panel } = makePanel();
      await runWithTimers(panel);
      expect(requestAutofillPlan).toHaveBeenCalledTimes(1);
      expect(vi.mocked(requestAutofillPlan).mock.calls[0]?.[0].fields[0]?.label).toBe(label);

      if (enabled) {
        expect(sentFills[0]?.choices).toEqual(['Asian, South Asian', 'Veteran']);
        expect(filled[label]).toBe('Asian, South Asian, Veteran');
      } else {
        expect(sentFills).toHaveLength(0);
        expect(filled[label]).toBeUndefined();
      }
    }
  });

  it('(d) resolves standalone Race custom combobox via requestAutofillChoice when enabled and skips when disabled', async () => {
    const label = 'Race';
    for (const enabled of [true, false]) {
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: 'cand-d' },
        data: {
          full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
          phone: '', location: '', linkedin: '', github: '', portfolio: '',
          authorized_countries: 'US', visa_sponsorship_needed: '',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(requestAutofillChoice).mockReset();
      vi.mocked(requestAutofillPlan).mockResolvedValueOnce({
        ok: true,
        executableFills: [],
        deferredPlans: enabled ? [{ fieldId: '0:0:0', label }] : [],
      });
      vi.mocked(requestAutofillChoice).mockResolvedValueOnce({
        ok: true,
        choice: enabled ? 'Asian' : null,
      });

      const filled: Record<string, string> = {};
      sendMessage.mockImplementation(async (m: { kind: string; step?: { action: string; label: string; value: string } }) => {
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: [field(0, label, { combo: true, widgetType: 'combobox', value: filled[label] ?? '' })],
            uploads: [{ frame: 0, form: 0 }],
          };
        }
        if (m.kind === 'COMBOBOX_STEP' && m.step) {
          if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
          if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['Asian', 'White', 'Decline to self-identify'] } };
          if (m.step.action === 'select') {
            filled[m.step.label] = m.step.value;
            return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
          }
          if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
        }
        return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.lever.co/acme/1', title: 'Engineer', headline: 'Engineer', text: '' } };
      });

      const { panel } = makePanel();
      await runWithTimers(panel);
      if (enabled) {
        expect(requestAutofillChoice).toHaveBeenCalledTimes(1);
        expect(filled[label]).toBe('Asian');
      } else {
        expect(requestAutofillChoice).not.toHaveBeenCalled();
        expect(filled[label]).toBeUndefined();
      }
    }
  });

  it('rescans dynamically revealed conditional fields across bounded passes without overwriting pre-filled answers', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-dyn' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: '',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    const filled: Record<string, string> = {
      'Referral source': 'Employee typed manually',
    };
    vi.mocked(requestAutofillPlan).mockImplementation(async (input) => {
      if (input.fields.some((f) => f.label === 'Work location')) {
        return {
          ok: true,
          deferredPlans: [{ fieldId: '0:0:0', label: 'Work location', searchQuery: 'United States' }],
          executableFills: [
            // Attempted overwrite of user-entered field must be ignored
            { fieldId: '0:0:1', label: 'Referral source', value: 'Job board', grounded: true },
          ],
        };
      }
      if (input.fields.some((f) => f.label === 'US visa status')) {
        return {
          ok: true,
          executableFills: [{ fieldId: '0:0:2', label: 'US visa status', value: 'Citizen / PR', grounded: true }],
        };
      }
      return { ok: true, executableFills: [] };
    });
    vi.mocked(requestAutofillChoice).mockResolvedValueOnce({ ok: true, choice: 'United States' });

    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string; onlyEmpty?: boolean }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        const dynamicFields = [
          field(0, 'Work location', { combo: true, widgetType: 'combobox', value: filled['Work location'] ?? '' }),
          field(1, 'Referral source', { value: filled['Referral source'] ?? '' }),
        ];
        if (filled['Work location'] === 'United States') {
          dynamicFields.push(
            field(2, 'US visa status', { tag: 'select', type: 'select', widgetType: 'select', options: ['H-1B', 'Citizen / PR'], value: filled['US visa status'] ?? '' }),
          );
        }
        return { kind: 'FRAMED_FORM', fields: dynamicFields, uploads: [{ frame: 0, form: 0 }] };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) {
          if (f.onlyEmpty && filled[f.label]) continue;
          filled[f.label] = f.value;
        }
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['United States', 'Canada'] } };
        if (m.step.action === 'select') {
          filled[m.step.label] = m.step.value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://myworkdayjobs.com/acme/1', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    await runWithTimers(panel);

    expect(filled['Work location']).toBe('United States');
    expect(filled['Referral source']).toBe('Employee typed manually');
    expect(filled['US visa status']).toBe('Citizen / PR');
    expect(requestAutofillPlan).toHaveBeenCalledTimes(2);
    expect(vi.mocked(requestAutofillPlan).mock.calls[1]?.[0].context?.previouslyResolved?.['Work location']).toBe('United States');
  });

  it('isolates batch HTTP 504 timeouts so Batch 2 and remaining comboboxes still execute and fill', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-504' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: '',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    // 6 fields => Batch 1 has 5 fields (Q1..Q5 including combo Q3), Batch 2 has 1 field (Q6)
    let planCall = 0;
    vi.mocked(requestAutofillPlan).mockImplementation(async (input) => {
      planCall++;
      if (planCall === 1) {
        expect(input.fields).toHaveLength(5);
        throw new ExtensionApiError('/api/extension/autofill/plan', 504, '{"error":"Gateway Timeout"}');
      }
      return {
        ok: true,
        executableFills: [{ fieldId: '0:0:5', label: 'Question 6', value: 'Answer 6', grounded: true }],
      };
    });
    vi.mocked(requestAutofillChoice).mockResolvedValueOnce({ ok: true, choice: 'Remote' });

    const pageFields = [
      field(0, 'Question 1'),
      field(1, 'Question 2'),
      field(2, 'Work arrangement', { combo: true, widgetType: 'combobox' }),
      field(3, 'Question 4'),
      field(4, 'Question 5'),
      field(5, 'Question 6'),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['Remote', 'Hybrid'] } };
        if (m.step.action === 'select') {
          filled[m.step.label] = m.step.value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel, notices } = makePanel();
    panel.planPageSize = 5;
    await runWithTimers(panel);

    expect(notices.some((n) => n.includes('AI planning timed out (HTTP 504)'))).toBe(true);
    expect(filled['Work arrangement']).toBe('Remote');
    expect(filled['Question 6']).toBe('Answer 6');
  });

  it('gates cross-batch location-linked sponsorship even when Batch 2 omits dependsOnFieldId', async () => {
    const locLabel = 'Which country do you intend to work from?';
    const sponLabel = 'Will you now or in the future require sponsorship?';
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-cross' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: 'Austin, United States', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    // Batch 1 (5 fields): locLabel at index 0 + Q1..Q4
    // Batch 2 (1 field): sponLabel at index 5 WITHOUT dependsOnFieldId
    let planCall = 0;
    vi.mocked(requestAutofillPlan).mockImplementation(async () => {
      planCall++;
      if (planCall === 1) {
        return {
          ok: true,
          deferredPlans: [{ fieldId: '0:0:0', label: locLabel, searchQuery: 'Austin, United States' }],
          executableFills: [
            { fieldId: '0:0:1', label: 'Question 1', value: 'A1', grounded: true },
          ],
        };
      }
      return {
        ok: true,
        executableFills: [
          // Intentionally omit dependsOnFieldId
          { fieldId: '0:0:5', label: sponLabel, value: 'No', grounded: true },
        ],
      };
    });
    vi.mocked(requestAutofillChoice).mockResolvedValueOnce({ ok: true, choice: 'Austin, United States' });

    const pageFields = [
      field(0, locLabel, { combo: true, widgetType: 'combobox' }),
      field(1, 'Question 1'),
      field(2, 'Question 2'),
      field(3, 'Question 3'),
      field(4, 'Question 4'),
      field(5, sponLabel, { type: 'radio', widgetType: 'boolean_buttons', options: ['Yes', 'No'] }),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['Austin, United States'] } };
        if (m.step.action === 'select') return { kind: 'COMBOBOX_REPLY', reply: { status: 'did_not_commit' } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Backend Engineer', headline: 'Backend Engineer', text: '' } };
    });

    const { panel } = makePanel();
    panel.planPageSize = 5;
    await runWithTimers(panel);

    expect(filled['Question 1']).toBe('A1');
    expect(filled[locLabel]).toBeUndefined();
    expect(filled[sponLabel]).toBeUndefined();
  });

  it('defers Answer Bank sponsorship entry when an unfilled location combobox precedes it in DOM order', async () => {
    const locLabel = 'Which country do you intend to work from?';
    const sponLabel = 'Will you now or in the future require sponsorship?';
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-bank-defer' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: 'Toronto, Canada', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: '',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getReusableAnswers).mockResolvedValueOnce([
      { topic: 'visa_sponsorship', question: sponLabel, answer: 'No', provenance: 'candidate' },
    ]);
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    vi.mocked(requestAutofillPlan).mockResolvedValueOnce({
      ok: true,
      deferredPlans: [{ fieldId: '0:0:0', label: locLabel, searchQuery: 'Toronto, Canada' }],
      executableFills: [
        { fieldId: '0:0:1', label: sponLabel, value: 'Yes', dependsOnFieldId: '0:0:0', grounded: true },
      ],
    });
    vi.mocked(requestAutofillChoice).mockResolvedValueOnce({ ok: true, choice: 'Toronto, Canada' });

    const pageFields = [
      field(0, locLabel, { combo: true, widgetType: 'combobox' }),
      field(1, sponLabel, { type: 'radio', widgetType: 'boolean_buttons', options: ['Yes', 'No'] }),
    ];
    const events: string[] = [];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) {
          events.push(`fill:${f.label}:${f.value}`);
          filled[f.label] = f.value;
        }
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['Toronto, Canada', 'Austin, United States'] } };
        if (m.step.action === 'select') {
          events.push(`select:${m.step.label}:${m.step.value}`);
          filled[m.step.label] = m.step.value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    await runWithTimers(panel);

    expect(events).toEqual([
      `select:${locLabel}:Toronto, Canada`,
      `fill:${sponLabel}:Yes`,
    ]);
    expect(filled).toEqual({
      [locLabel]: 'Toronto, Canada',
      [sponLabel]: 'Yes',
    });
  });

  it('aborts remaining Phase B batches immediately when requestAutofillChoice throws PlanRefused or 401', async () => {
    const { PlanRefused } = await import('./planRefused');
    for (const mode of ['plan_refused', '401'] as const) {
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: 'cand-abort' },
        data: {
          full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
          phone: '', location: '', linkedin: '', github: '', portfolio: '',
          authorized_countries: 'US', visa_sponsorship_needed: '',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockReset();
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(requestAutofillChoice).mockReset();

      vi.mocked(requestAutofillPlan).mockResolvedValue({
        ok: true,
        deferredPlans: [{ fieldId: '0:0:0', label: 'Combo 1' }],
        executableFills: [{ fieldId: '0:0:5', label: 'Question 6', value: 'Answer 6', grounded: true }],
      });
      vi.mocked(requestAutofillChoice).mockRejectedValueOnce(
        mode === 'plan_refused'
          ? new PlanRefused('Upgrade required', null)
          : new ExtensionApiError('/api/extension/autofill/choose', 401, '{"error":"Unauthorized"}'),
      );

      const pageFields = [
        field(0, 'Combo 1', { combo: true, widgetType: 'combobox' }),
        field(1, 'Question 2'),
        field(2, 'Question 3'),
        field(3, 'Question 4'),
        field(4, 'Question 5'),
        field(5, 'Question 6'),
      ];
      const filled: Record<string, string> = {};
      sendMessage.mockImplementation(async (m: {
        kind: string;
        fills?: Array<{ label: string; value: string }>;
        step?: { action: string };
      }) => {
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
            uploads: [{ frame: 0, form: 0 }],
          };
        }
        if (m.kind === 'FILL_BY_LABEL') {
          for (const f of m.fills ?? []) filled[f.label] = f.value;
          return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
        }
        if (m.kind === 'COMBOBOX_STEP' && m.step) {
          if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
          if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['Opt A', 'Opt B'] } };
        }
        return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
      });

      const refused = vi.fn();
      const { panel, notices } = makePanel();
      panel.planPageSize = 5;
      panel.refused = refused;
      await runWithTimers(panel);

      // Batch 2 must NOT be planned after Batch 1's combobox threw PlanRefused / 401
      expect(requestAutofillPlan).toHaveBeenCalledTimes(1);
      expect(filled['Question 6']).toBeUndefined();
      if (mode === 'plan_refused') {
        expect(refused).toHaveBeenCalledTimes(1);
      } else {
        expect(notices.some((n) => n.includes('HTTP 401'))).toBe(true);
      }
    }
  });

  it('marks omitted upstream location combobox as failed so later batches skip location-linked sponsorship', async () => {
    const locLabel = 'Which country do you intend to work from?';
    const sponLabel = 'Will you now or in the future require sponsorship?';
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-omit-loc' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    // Batch 1 (5 fields): locLabel at index 0 is omitted from deferredPlans (explicit empty array)
    // Batch 2 (1 field): sponLabel at index 5 without dependsOnFieldId
    let planCall = 0;
    vi.mocked(requestAutofillPlan).mockImplementation(async () => {
      planCall++;
      if (planCall === 1) {
        return {
          ok: true,
          deferredPlans: [],
          executableFills: [{ fieldId: '0:0:1', label: 'Question 1', value: 'A1', grounded: true }],
        };
      }
      return {
        ok: true,
        executableFills: [{ fieldId: '0:0:5', label: sponLabel, value: 'No', grounded: true }],
      };
    });

    const pageFields = [
      field(0, locLabel, { combo: true, widgetType: 'combobox' }),
      field(1, 'Question 1'),
      field(2, 'Question 2'),
      field(3, 'Question 3'),
      field(4, 'Question 4'),
      field(5, sponLabel, { type: 'radio', widgetType: 'boolean_buttons', options: ['Yes', 'No'] }),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Backend Engineer', headline: 'Backend Engineer', text: '' } };
    });

    const { panel } = makePanel();
    panel.planPageSize = 5;
    await runWithTimers(panel);

    expect(requestAutofillChoice).not.toHaveBeenCalled();
    expect(filled['Question 1']).toBe('A1');
    expect(filled[locLabel]).toBeUndefined();
    expect(filled[sponLabel]).toBeUndefined();
  });

  it('skips location-linked sponsorship combobox in the same failed 504 batch after earlier location combobox fails', async () => {
    const locLabel = 'Which country do you intend to work from?';
    const sponLabel = 'Will you now or in the future require sponsorship?';
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-504-loc' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    vi.mocked(requestAutofillPlan).mockRejectedValueOnce(
      new ExtensionApiError('/api/extension/autofill/plan', 504, '{"error":"Gateway Timeout"}'),
    );
    vi.mocked(requestAutofillChoice).mockResolvedValue({ ok: true, choice: null });

    const pageFields = [
      field(0, locLabel, { combo: true, widgetType: 'combobox' }),
      field(1, sponLabel, { combo: true, widgetType: 'combobox' }),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['United States', 'Canada'] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Backend Engineer', headline: 'Backend Engineer', text: '' } };
    });

    const { panel } = makePanel();
    await runWithTimers(panel);

    expect(requestAutofillChoice).toHaveBeenCalledTimes(1);
    expect(vi.mocked(requestAutofillChoice).mock.calls[0]?.[0].question.label).toBe(locLabel);
    expect(filled[locLabel]).toBeUndefined();
    expect(filled[sponLabel]).toBeUndefined();
  });

  it.each([
    { status: 429, code: 'UPSTREAM_RATE_LIMITED', message: 'rate-limited' },
    { status: 503, code: 'UPSTREAM_UNAVAILABLE', message: 'The AI provider is unavailable' },
    { status: 503, code: 'AI_NOT_CONFIGURED', message: 'Server AI has no provider key configured' },
    { status: 503, code: 'CONFIG_UNAVAILABLE', message: 'NextKinHR could not load AI provider settings' },
    { status: 503, code: undefined, message: 'NextKinHR could not complete AI planning' },
  ])('retries $code ($status), explains the failure, and continues filling', async ({ status, code, message }) => {
    const proseLabel = 'Tell us about a hiring mistake you made. What did you learn?';
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-429' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();
    vi.mocked(generateAutofillAnswer).mockReset();

    const response = code
      ? JSON.stringify({ error: `Provider request failed (HTTP ${status}).`, code })
      : '<html>Service unavailable</html>';
    const failure = new ExtensionApiError('/api/extension/autofill/plan', status, response);
    vi.mocked(requestAutofillPlan)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        ok: true,
        executableFills: [{ fieldId: '0:0:5', label: 'Question 6', value: 'Answer 6', grounded: true }],
      });
    vi.mocked(generateAutofillAnswer).mockResolvedValueOnce({
      ok: true,
      answer: 'Learned to validate role criteria earlier in interviews.',
    });

    const pageFields = [
      field(0, 'Question 1'),
      field(1, 'Question 2'),
      field(2, 'Question 3'),
      field(3, 'Question 4'),
      field(4, 'Question 5'),
      field(5, 'Question 6'),
      field(6, proseLabel, { tag: 'textarea', type: 'textarea' }),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0 }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel, notices } = makePanel();
    panel.planPageSize = 5;
    await runWithTimers(panel);

    expect(requestAutofillPlan).toHaveBeenCalledTimes(3);
    expect(filled['Question 6']).toBe('Answer 6');
    expect(filled[proseLabel]).toBe('Learned to validate role criteria earlier in interviews.');
    expect(notices.some((n) => n.includes(message) && n.includes(`HTTP ${status}`))).toBe(true);
  });

  it('protects userEdited fields, never writes requiresReview fills, attaches parentFieldIds on conditional recapture, and surfaces diagnostics', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-exe' },
      data: {
        full_name: 'Ilya S', first_name: 'Ilya', last_name: 'S', email: 'i@x.io',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: '',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    const capturedBatches: Array<Array<{ id: string; parentFieldIds?: string[] }>> = [];
    vi.mocked(requestAutofillPlan).mockImplementation(async (input) => {
      capturedBatches.push(
        input.fields.map((f) => ({
          id: f.id ?? '',
          parentFieldIds: (f as typeof f & { parentFieldIds?: string[] }).parentFieldIds,
        })),
      );
      if (input.fields.some((f) => f.label === 'Work country')) {
        return {
          ok: true,
          deferredPlans: [{ fieldId: '0:f0:work_country', label: 'Work country', searchQuery: 'United States' }],
          executableFills: [
            { fieldId: '0:f0:citizenship', label: 'Citizenship', value: 'US Citizen', grounded: true, requiresReview: true },
          ],
          unresolved: [
            { fieldId: '0:f0:note', label: 'Custom note', reason: 'No verified fact', reasonCode: 'MISSING_FACT', stage: 'profile', retryable: false },
          ],
        } as unknown as Awaited<ReturnType<typeof requestAutofillPlan>>;
      }
      if (input.fields.some((f) => f.label === 'State')) {
        return {
          ok: true,
          executableFills: [{ fieldId: '0:f0:state', label: 'State', value: 'Texas', grounded: true }],
        };
      }
      return { ok: true, executableFills: [] };
    });
    vi.mocked(requestAutofillChoice).mockResolvedValueOnce({ ok: true, choice: 'United States' });

    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        const baseFields = [
          field(0, 'Work country', { fieldId: 'f0:work_country', combo: true, widgetType: 'combobox', section: 'Eligibility', value: filled['Work country'] ?? '' }),
          field(1, 'User edited note', { fieldId: 'f0:user_note', userEdited: true, currentValue: '', value: '' }),
          field(2, 'Citizenship', { fieldId: 'f0:citizenship', value: filled['Citizenship'] ?? '' }),
          field(3, 'Custom note', { fieldId: 'f0:note', value: filled['Custom note'] ?? '' }),
        ];
        if (filled['Work country'] === 'United States') {
          baseFields.push(
            field(4, 'State', { fieldId: 'f0:state', section: 'Eligibility', value: filled['State'] ?? '' }),
          );
        }
        return { kind: 'FRAMED_FORM', fields: baseFields, uploads: [{ frame: 0, form: 0 }] };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['United States', 'Canada'] } };
        if (m.step.action === 'select') {
          filled[m.step.label] = m.step.value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.ashbyhq.com/acme/1', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const diagnostics = vi.fn();
    const { panel, notices } = makePanel();
    panel.diagnostics = diagnostics;
    await runWithTimers(panel);

    expect(filled['User edited note']).toBeUndefined();
    expect(filled['Citizenship']).toBeUndefined();
    expect(filled['Work country']).toBe('United States');
    expect(filled['State']).toBe('Texas');
    expect(capturedBatches[0]?.some((f) => f.id === '0:f0:user_note')).toBe(false);
    expect(capturedBatches[1]?.find((f) => f.id === '0:f0:state')?.parentFieldIds).toEqual(['0:f0:work_country']);
    expect(notices.some((n) => n.includes('Review required before filling: Citizenship'))).toBe(true);
    expect(diagnostics).toHaveBeenCalledWith({
      requiresReview: [
        { fieldId: '0:f0:citizenship', label: 'Citizenship', value: 'US Citizen', reason: 'Requires manual review before filling' },
      ],
      unresolved: [
        { fieldId: '0:f0:citizenship', label: 'Citizenship', reason: 'Requires manual review before filling', reasonCode: 'REQUIRES_REVIEW', stage: 'planner', retryable: false },
        { fieldId: '0:f0:note', label: 'Custom note', reason: 'No verified fact', reasonCode: 'MISSING_FACT', stage: 'profile', retryable: false },
      ],
    });
  });

  it('autofills Self-ID fields via demographic preferences and Answer Bank, and handles multi-upload pages without aborting', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-selfid' },
      data: { first_name: 'Ilya', last_name: 'S', email: 'i@x.io' } as unknown as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'],
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(getDemographicPreferences).mockResolvedValueOnce({
      enabled: true,
      answers: { gender: ['Woman'], veteran: ['No'] },
    });
    vi.mocked(getReusableAnswers).mockResolvedValueOnce([
      { question: 'Race / Ethnicity', answer: 'Asian', topic: 'demographics', provenance: 'candidate' },
    ]);
    vi.mocked(requestAutofillPlan).mockResolvedValue({ ok: true, executableFills: [] });

    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: [
            field(0, 'First Name', { fieldId: 'f0:first_name', value: filled['First Name'] ?? '' }),
            field(1, 'Gender', { fieldId: 'f0:gender', tag: 'select', type: 'select', widgetType: 'native_select', options: ['Woman', 'Man', 'Prefer not to say'], value: filled['Gender'] ?? '' }),
            field(2, 'Veteran Status', { fieldId: 'f0:veteran', type: 'radio', widgetType: 'radio', options: ['Yes', 'No', 'Decline to self-identify'], value: filled['Veteran Status'] ?? '' }),
            field(3, 'Race / Ethnicity', { fieldId: 'f0:race', tag: 'select', type: 'select', widgetType: 'native_select', options: ['Asian', 'White', 'Prefer not to say'], value: filled['Race / Ethnicity'] ?? '' }),
          ],
          uploads: [
            { frame: 0, form: 0, resume: true, documentKey: 'resume' },
            { frame: 0, form: 1, resume: false, documentKey: 'cover-letter' },
          ],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel, notices } = makePanel();
    await runWithTimers(panel);

    expect(notices.filter((n) => /could not/i.test(n))).toEqual([]);
    expect(filled['First Name']).toBe('Ilya');
    expect(filled['Gender']).toBe('Woman');
    expect(filled['Veteran Status']).toBe('No');
    expect(filled['Race / Ethnicity']).toBe('Asian');
  });

  it('plans 20 identified application questions together and verifies their DOM values', async () => {
    const text = ['Team focus', 'Preferred assignment', 'Primary discipline', 'Industry focus', 'Preferred title',
      'Current specialty', 'Project domain', 'Preferred schedule', 'Prior assignments'];
    const selects = ['Office preference', 'Team size preference', 'Product area', 'Shift preference', 'Project length preference'];
    const radios = ['Assignment format?', 'Mentoring preference?', 'Collaboration preference?'];
    const boxes = ['Open to travel', 'Open to training'];
    const answers = new Map([
      ...text.map((label) => [label, label === 'Prior assignments' ? '0' : 'Engineering'] as const),
      ...selects.map((label) => [label, 'Flexible'] as const),
      ...radios.map((label) => [label, 'Yes'] as const),
      [boxes[0]!, 'Yes'] as const,
      [boxes[1]!, 'No'] as const,
      ['Project focus statement', 'Developing accessible websites.'] as const,
    ]);
    document.body.innerHTML = '<form><label>Team focus<input id="alert"></label></form>' +
      '<form aria-label="Employment application">' +
      text.map((label) => `<label>${label}<input type="${label === 'Prior assignments' ? 'number' : 'text'}"></label>`).join('') +
      selects.map((label) => `<label>${label}<select><option value="">Select</option><option>Flexible</option><option>Fixed</option></select></label>`).join('') +
      radios.map((label, i) => `<fieldset><legend>${label}</legend><label><input type="radio" name="r${i}">Yes</label><label><input type="radio" name="r${i}">No</label></fieldset>`).join('') +
      boxes.map((label) => `<label>${label}<input type="checkbox"></label>`).join('') +
      '<label>Project focus statement<textarea></textarea></label></form>';
    const facts = buildVerifiedFacts({}, Array.from(answers, ([question, answer]) => ({ question, answer })));
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({ data: {} as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'], meta: { candidateId: 'fixture' } });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    const provider = vi.fn(() => { throw new Error('All fixture answers are confirmed'); });
    vi.mocked(requestAutofillPlan).mockClear().mockImplementation(async ({ fields }) => {
      expect(new Set(fields.map((f) => f.id)).size).toBe(20);
      const plan = await planFormBatch(fields, facts, provider);
      expect(plan.executableFills.map((f) => f.label)).toEqual([...answers.keys()]);
      return { ok: true, ...plan };
    });
    sendMessage.mockImplementation(async (m) => {
      if (m.kind === 'GET_FRAMED_FORM') return { kind: 'FRAMED_FORM', uploads: [],
        fields: extractForm(document).map((f) => Object.assign(f, { frame: 0 })) };
      if (m.kind === 'FILL_BY_LABEL') return { kind: 'FILL_OUTCOMES', outcomes: fillByLabel(document, m.fills) };
      return undefined;
    });
    await runWithTimers(makePanel().panel);
    expect(requestAutofillPlan).toHaveBeenCalledTimes(1);
    expect(provider).not.toHaveBeenCalled();
    const result = extractForm(document).filter((f) => f.applicationForm);
    expect(result.map((f) => [f.label, f.value])).toEqual([...answers]);
    expect(document.querySelector<HTMLInputElement>('#alert')?.value).toBe('');
    expect(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]?.checked).toBe(false);
  });

  it('scans, plans, and autofills all 20 mixed fields (inputs, checkboxes, radios, selects, switches, and comboboxes)', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-20' },
      data: {
        full_name: 'Ada Lovelace',
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.test',
        phone: '+1 555 0100',
        location: 'Austin, TX',
        country: 'United States',
        linkedin: 'https://linkedin.com/in/ada',
        github: 'https://github.com/ada',
        portfolio: 'https://ada.dev',
      } as unknown as Awaited<ReturnType<typeof getAutofillSessionProfile>>['data'],
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(getDemographicPreferences).mockResolvedValueOnce({
      enabled: true,
      answers: { gender: ['Woman'], veteran: ['No'], disability: ['No'] },
    });

    vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => ({
      ok: true,
      deferredPlans: fields
        .filter((f) => f.combo)
        .map((f) => ({ fieldId: f.id!, label: f.label, searchQuery: 'United States' })),
      executableFills: fields
        .filter((f) => !f.combo)
        .map((f) => ({
          fieldId: f.id!,
          label: f.label,
          grounded: true,
          value:
            f.type === 'checkbox'
              ? f.widgetType === 'checkbox_group' && f.options?.length
                ? f.options[0]!
                : 'true'
              : f.options?.length
                ? f.options[0]!
                : 'Confirmed Value',
        })),
    }));
    vi.mocked(requestAutofillChoice).mockImplementation(async ({ options }) => ({
      ok: true,
      choice: options[0] ?? null,
    }));

    const pageFields = [
      field(0, 'First Name', { fieldId: 'f0:0' }),
      field(1, 'Last Name', { fieldId: 'f0:1' }),
      field(2, 'Email', { fieldId: 'f0:2', type: 'email' }),
      field(3, 'Phone', { fieldId: 'f0:3', type: 'tel' }),
      field(4, 'City', { fieldId: 'f0:4' }),
      field(5, 'LinkedIn', { fieldId: 'f0:5', type: 'url' }),
      field(6, 'GitHub', { fieldId: 'f0:6', type: 'url' }),
      field(7, 'Portfolio', { fieldId: 'f0:7', type: 'url' }),
      field(8, 'Gender', { fieldId: 'f0:8', tag: 'select', type: 'select', widgetType: 'native_select', options: ['Woman', 'Man'] }),
      field(9, 'Veteran Status', { fieldId: 'f0:9', type: 'radio', widgetType: 'radio', options: ['Yes', 'No'] }),
      field(10, 'Disability Status', { fieldId: 'f0:10', tag: 'select', type: 'select', widgetType: 'native_select', options: ['Yes', 'No'] }),
      field(11, 'Work Authorization', { fieldId: 'f0:11', type: 'radio', widgetType: 'radio', options: ['Yes', 'No'] }),
      field(12, 'Visa Sponsorship', { fieldId: 'f0:12', type: 'radio', widgetType: 'boolean_buttons', options: ['No', 'Yes'] }),
      field(13, 'Willing to relocate', { fieldId: 'f0:13', tag: 'button', type: 'checkbox', widgetType: 'checkbox' }),
      field(14, 'Preferred Work Mode', { fieldId: 'f0:14', type: 'checkbox', widgetType: 'checkbox_group', options: ['Remote', 'Hybrid'] }),
      field(15, 'Notice Period', { fieldId: 'f0:15', tag: 'select', type: 'select', widgetType: 'native_select', options: ['2 weeks', '1 month'] }),
      field(16, 'Country', { fieldId: 'f0:16', combo: true, widgetType: 'combobox' }),
      field(17, 'University', { fieldId: 'f0:17', combo: true, widgetType: 'combobox' }),
      field(18, 'Years of Experience', { fieldId: 'f0:18' }),
      field(19, 'How did you hear about us?', { fieldId: 'f0:19', tag: 'select', type: 'select', widgetType: 'native_select', options: ['LinkedIn', 'Referral'] }),
    ];

    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string; value: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0, resume: false }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: ['United States', 'MIT'] } };
        if (m.step.action === 'select') {
          filled[m.step.label] = m.step.value;
          return { kind: 'COMBOBOX_REPLY', reply: { status: 'selected' } };
        }
        if (m.step.action === 'verify') return { kind: 'COMBOBOX_REPLY', reply: { status: 'verified', committed: filled[m.step.label] } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    await runWithTimers(panel);

    for (const f of pageFields) {
      expect(filled[f.label], `missing fill for ${f.label}`).toBeTruthy();
    }
    expect(Object.keys(filled)).toHaveLength(20);
  });

  it.each([1, 5, 20, 50, 100, 200, 500])(
    'discovers, plans, fills, and verifies %i application fields via safe pagination with zero drops',
    async (count) => {
      vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
        meta: { candidateId: `cand-scale-${count}` },
        data: {
          full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
          phone: '', location: '', linkedin: '', github: '', portfolio: '',
          authorized_countries: 'US', visa_sponsorship_needed: 'No',
          desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        },
      });
      vi.mocked(getAutofillSettings).mockReset();
      vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
      vi.mocked(requestAutofillPlan).mockReset();
      vi.mocked(requestAutofillChoice).mockReset();

      vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => ({
        ok: true,
        llmRequests: 1,
        executableFills: fields.map((f) => ({
          fieldId: f.id!,
          label: f.label,
          value: `Val:${f.id}`,
          grounded: true,
        })),
      }));

      const pageFields = Array.from({ length: count }, (_, idx) =>
        field(idx, `Application Question ${idx + 1}`, { fieldId: `f0:q${idx}`, applicationForm: true }),
      );
      const filled: Record<string, string> = {};
      sendMessage.mockImplementation(async (m: {
        kind: string;
        fills?: Array<{ fieldId?: string; label: string; value: string }>;
      }) => {
        if (m.kind === 'GET_FRAMED_FORM') {
          return {
            kind: 'FRAMED_FORM',
            fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
            uploads: [{ frame: 0, form: 0, resume: false }],
          };
        }
        if (m.kind === 'FILL_BY_LABEL') {
          for (const f of m.fills ?? []) filled[f.label] = f.value;
          return {
            kind: 'FILL_OUTCOMES',
            outcomes: (m.fills ?? []).map((f) => ({
              fieldId: f.fieldId,
              label: f.label,
              status: 'filled',
              verifiedValue: f.value,
            })),
          };
        }
        return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
      });

      let lifecycleReport: { fields: FieldLifecycleRecord[]; metrics: AutofillRunMetrics } | undefined;
      const { panel } = makePanel();
      panel.walkDelayMs = 0;
      panel.lifecycleReport = (report) => {
        lifecycleReport = report;
      };
      await runWithTimers(panel);

      expect(Object.keys(filled)).toHaveLength(count);
      expect(requestAutofillPlan).toHaveBeenCalledTimes(Math.ceil(count / 150));
      expect(lifecycleReport?.fields).toHaveLength(count);
      expect(lifecycleReport?.metrics.domDiscoveryCoverage).toBe(100);
      expect(lifecycleReport?.metrics.planningCoverage).toBe(100);
      expect(lifecycleReport?.metrics.eligibleFieldCompletionRate).toBe(100);
      expect(lifecycleReport?.metrics.overallFieldCompletionRate).toBe(100);
      expect(lifecycleReport?.metrics.httpRequests.plan).toBe(Math.ceil(count / 150));
    },
  );

  it('continues convergence beyond 3 cascading conditional passes until all dependents are resolved', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-cascade' },
      data: {
        full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();

    vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => ({
      ok: true,
      executableFills: fields.map((f) => ({
        fieldId: f.id!,
        label: f.label,
        value: `Resolved:${f.label}`,
        grounded: true,
      })),
    }));

    // 5 cascading stages: Step 1 -> Step 2 -> Step 3 -> Step 4 -> Step 5 (previously cut off at pass 3)
    const steps = [
      field(0, 'Work Country Step 1', { fieldId: 'f0:s1', applicationForm: true }),
      field(1, 'Work State Step 2', { fieldId: 'f0:s2', applicationForm: true }),
      field(2, 'Work City Step 3', { fieldId: 'f0:s3', applicationForm: true }),
      field(3, 'Postal Region Step 4', { fieldId: 'f0:s4', applicationForm: true }),
      field(4, 'Visa Category Step 5', { fieldId: 'f0:s5', applicationForm: true }),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ fieldId?: string; label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        const visible: typeof steps = [steps[0]!];
        if (filled[steps[0]!.label]) visible.push(steps[1]!);
        if (filled[steps[1]!.label]) visible.push(steps[2]!);
        if (filled[steps[2]!.label]) visible.push(steps[3]!);
        if (filled[steps[3]!.label]) visible.push(steps[4]!);
        return {
          kind: 'FRAMED_FORM',
          fields: visible.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0, resume: false }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return {
          kind: 'FILL_OUTCOMES',
          outcomes: (m.fills ?? []).map((f) => ({ fieldId: f.fieldId, label: f.label, status: 'filled', verifiedValue: f.value })),
        };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    panel.walkDelayMs = 0;
    await runWithTimers(panel);

    expect(Object.keys(filled)).toHaveLength(5);
    expect(filled['Visa Category Step 5']).toBe('Resolved:Visa Category Step 5');
  });

  it('recovers transient write failures and Stage 3 framework resets while reporting missing facts truthfully', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-recover' },
      data: {
        full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();

    vi.mocked(requestAutofillPlan).mockImplementation(async ({ fields }) => ({
      ok: true,
      executableFills: fields
        .filter((f) => f.label !== 'Security Clearance Level')
        .map((f) => ({
          fieldId: f.id!,
          label: f.label,
          value: f.label === 'Postal Code' ? '78701' : 'Texas',
          grounded: true,
        })),
      missingInformation: fields
        .filter((f) => f.label === 'Security Clearance Level')
        .map((f) => ({ fieldId: f.id!, label: f.label, reason: 'No security clearance fact found in candidate profile.' })),
    }));

    const pageFields = [
      field(0, 'Postal Code', { fieldId: 'f0:postal', applicationForm: true }),
      field(1, 'Work State', { fieldId: 'f0:state', applicationForm: true }),
      field(2, 'Security Clearance Level', { fieldId: 'f0:clearance', applicationForm: true }),
    ];
    const filled: Record<string, string> = {};
    let postalAttempts = 0;
    let stateWipedOnce = false;

    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ fieldId?: string; label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        if (filled['Postal Code'] && filled['Work State'] && !stateWipedOnce) {
          // Simulate React/Workday framework clearing Work State after sibling field committed
          stateWipedOnce = true;
          delete filled['Work State'];
        }
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0, resume: false }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        const outcomes = (m.fills ?? []).map((f) => {
          if (f.label === 'Postal Code') {
            postalAttempts += 1;
            if (postalAttempts === 1) {
              return { fieldId: f.fieldId, label: f.label, status: 'not_fillable', verificationError: 'Input stayed empty after fill' };
            }
          }
          filled[f.label] = f.value;
          return { fieldId: f.fieldId, label: f.label, status: 'filled', verifiedValue: f.value };
        });
        return { kind: 'FILL_OUTCOMES', outcomes };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    let lifecycleReport: { fields: FieldLifecycleRecord[]; metrics: AutofillRunMetrics } | undefined;
    const { panel } = makePanel();
    panel.walkDelayMs = 0;
    panel.lifecycleReport = (report) => {
      lifecycleReport = report;
    };
    await runWithTimers(panel);

    expect(postalAttempts).toBe(2);
    expect(filled['Postal Code']).toBe('78701');
    expect(filled['Work State']).toBe('Texas');
    expect(filled['Security Clearance Level']).toBeUndefined();
    const clearance = lifecycleReport?.fields.find((r) => r.label === 'Security Clearance Level');
    expect(clearance?.state).toBe('missing_information');
    expect(lifecycleReport?.metrics.recoverySuccessRate).toBe(100);
    expect(lifecycleReport?.metrics.eligibleFieldCompletionRate).toBe(100);
  });

  it('threads profileRevision (candidateVersion) into planning calls and routes saved answers by target store', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-rev', profileRevision: 7 },
      data: {
        full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillPlan).mockResolvedValueOnce({
      ok: true,
      profileRevision: 7,
      executableFills: [{ fieldId: '0:0:0', label: 'Years of Rust', value: '5', grounded: true }],
    });

    const pageFields = [field(0, 'Years of Rust', { fieldId: '0:0', applicationForm: true })];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: { kind: string; fills?: Array<{ label: string; value: string }> }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0, resume: false }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    panel.walkDelayMs = 0;
    await runWithTimers(panel);

    expect(vi.mocked(requestAutofillPlan).mock.calls[0]?.[0].candidateVersion).toBe(7);

    const savedQuestions: string[] = [];
    await saveChosenAnswers(
      [
        { key: '0:0:noticePeriod', question: 'Notice period', answer: '2 weeks', target: 'screening', profileKey: 'noticePeriod' },
        { key: '0:1:phone', question: 'Phone', answer: '+1 555-0199', target: 'profile', profileKey: 'phone' },
        { key: '0:2', question: 'Why Acme?', answer: 'Open-source tooling mission', target: 'answer_bank' },
        { key: '0:3', question: 'What is your current age?', answer: '25–39 years old', target: 'demographics', profileKey: 'ageRange' },
      ],
      'tok-rev',
      { notice: () => {}, saved: (q) => savedQuestions.push(q) },
    );

    expect(saveProfileScreeningAnswer).toHaveBeenCalledWith({ notice_period_days: 14 }, 'tok-rev');
    expect(saveProfileContactPatch).toHaveBeenCalledWith({ phone: '+1 555-0199' }, 'tok-rev');
    expect(saveBankAnswer).toHaveBeenCalledWith('Why Acme?', 'Open-source tooling mission', 'tok-rev');
    expect(saveDemographicAnswer).toHaveBeenCalledWith('ageRange', '25–39 years old', 'tok-rev');
    expect(savedQuestions).toEqual(['Notice period', 'Phone', 'Why Acme?', 'What is your current age?']);
  });

  it('splits a timed-out large /plan batch into smaller recovery sub-batches so missing-DB fields never stall remaining answerable fields', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-split-504', profileRevision: 3 },
      data: {
        full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
        phone: '+1 555 0100', location: '', country: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: 'No',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();
    vi.mocked(requestAutofillChoice).mockReset();

    const planSizes: number[] = [];
    vi.mocked(requestAutofillPlan).mockImplementation(async (input) => {
      planSizes.push(input.fields.length);
      if (input.fields.length > 8) {
        throw new ExtensionApiError('/api/extension/autofill/plan', 504, '{"error":"Gateway Timeout"}');
      }
      return {
        ok: true,
        executableFills: input.fields
          .filter((f) => /Notice period|Years of SQL|Preferred work mode|US work auth/i.test(f.label))
          .map((f) => ({
            fieldId: f.id,
            label: f.label,
            value: /Notice/i.test(f.label) ? '2 weeks' : /SQL/i.test(f.label) ? '4' : /mode/i.test(f.label) ? 'Remote' : 'Yes',
            grounded: true,
          })),
      };
    });
    vi.mocked(requestAutofillChoice).mockResolvedValue({ ok: true, choice: null });

    const countryOptions249 = Array.from({ length: 249 }, (_, i) => `Country ${i + 1}`);
    const pageFields = [
      field(0, 'Country*', { combo: true, widgetType: 'combobox' }),
      field(1, 'Location (City)*'),
      field(2, 'Notice period'),
      field(3, 'Years of SQL'),
      field(4, 'Preferred work mode', { tag: 'select', options: ['Remote', 'Hybrid'] }),
      field(5, 'US work auth', { tag: 'select', options: ['Yes', 'No'] }),
      field(6, 'Security clearance details'),
      field(7, 'Portfolio passcode'),
      field(8, 'Favorite book'),
      field(9, 'Emergency contact'),
    ];
    const filled: Record<string, string> = {};
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ label: string; value: string }>;
      step?: { action: string; label: string };
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: pageFields.map((f) => Object.assign({}, f, { value: filled[f.label] ?? '' })),
          uploads: [{ frame: 0, form: 0, resume: false }],
        };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) filled[f.label] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ label: f.label, status: 'filled' })) };
      }
      if (m.kind === 'COMBOBOX_STEP' && m.step) {
        if (m.step.action === 'open') return { kind: 'COMBOBOX_REPLY', reply: { status: 'opened' } };
        if (m.step.action === 'options') return { kind: 'COMBOBOX_REPLY', reply: { status: 'open', options: countryOptions249 } };
        return { kind: 'COMBOBOX_REPLY', reply: { status: 'empty', committed: '' } };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel, notices } = makePanel();
    panel.walkDelayMs = 0;
    await runWithTimers(panel);

    expect(planSizes[0]).toBe(9);
    expect(planSizes.length).toBeGreaterThan(1);
    expect(planSizes.slice(1).every((sz) => sz <= 8)).toBe(true);
    expect(filled['Notice period']).toBe('2 weeks');
    expect(filled['Years of SQL']).toBe('4');
    expect(filled['Preferred work mode']).toBe('Remote');
    expect(filled['US work auth']).toBe('Yes');
    expect(notices.some((n) => n.includes('Could not complete: Country*'))).toBe(false);
  });

  it('expands zero-row repeatable work sections once per unmounted job, avoids duplicates, and scopes previouslyResolved by section', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-repeat' },
      data: {
        full_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com',
        phone: '', location: '', linkedin: '', github: '', portfolio: '',
        authorized_countries: 'US', visa_sponsorship_needed: '',
        desired_salary: '', notice_period: '', willing_to_relocate: '', age_18_or_older: '',
        employment_history: [
          { employer: 'Acme', title: 'Engineer', start: '2020-01', end: '2022-05' },
          { employer: 'Beta Corp', title: 'Staff Engineer', start: '2022-06', end: 'Present' },
        ],
      },
    });
    vi.mocked(getAutofillSettings).mockReset();
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockReset();

    let rowsMounted = 0;
    const filledById: Record<string, string> = {};
    const buildRows = () => {
      const out = [];
      for (let r = 0; r < rowsMounted; r++) {
        out.push(
          field(r * 2, 'Employer', { fieldId: `f0:emp_${r}`, section: 'Work Experience', sectionIndex: r, value: filledById[`f0:emp_${r}`] ?? '' }),
          field(r * 2 + 1, 'Start Date', { fieldId: `f0:start_${r}`, section: 'Work Experience', sectionIndex: r, value: filledById[`f0:start_${r}`] ?? '' }),
        );
      }
      out.push(field(10, 'Additional question', { fieldId: 'f0:extra', value: filledById['f0:extra'] ?? '' }));
      return out;
    };

    vi.mocked(requestAutofillPlan).mockImplementation(async (input) => ({
      ok: true,
      executableFills: input.fields
        .filter((f) => f.label === 'Employer' || f.label === 'Start Date' || f.label === 'Additional question')
        .map((f) => ({
          fieldId: f.id,
          label: f.label,
          value:
            f.label === 'Employer'
              ? (f.sectionIndex === 0 ? 'Acme' : 'Beta Corp')
              : f.label === 'Start Date'
                ? (f.sectionIndex === 0 ? '2020-01' : '2022-06')
                : 'Done',
          grounded: true,
        })),
    }));

    let expandCount = 0;
    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ fieldId?: string; label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        return {
          kind: 'FRAMED_FORM',
          fields: buildRows(),
          uploads: [{ frame: 0, form: 0 }],
          repeatableSections: [{ frame: 0, kind: 'work_experience', existingCount: rowsMounted, addAvailable: true }],
        };
      }
      if (m.kind === 'EXPAND_REPEATABLE_SECTION') {
        expandCount += 1;
        rowsMounted += 1;
        return { kind: 'EXPAND_REPEATABLE_SECTION_RESULT', added: true };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        for (const f of m.fills ?? []) if (f.fieldId) filledById[f.fieldId] = f.value;
        return { kind: 'FILL_OUTCOMES', outcomes: (m.fills ?? []).map((f) => ({ fieldId: f.fieldId, label: f.label, status: 'filled' })) };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/repeat', title: 'Engineer', headline: 'Engineer', text: '' } };
    });

    const { panel } = makePanel();
    panel.walkDelayMs = 0;
    await runWithTimers(panel);

    expect(expandCount).toBe(2);
    expect(filledById['f0:emp_0']).toBe('Acme');
    expect(filledById['f0:emp_1']).toBe('Beta Corp');
    expect(filledById['f0:start_0']).toBe('2020-01');
    expect(filledById['f0:start_1']).toBe('2022-06');
  });

  it('reconciles completionSummary against final DOM state when a portal clears a field and recovery fails', async () => {
    vi.mocked(getAutofillSessionProfile).mockResolvedValueOnce({
      meta: { candidateId: 'cand-reconcile' },
      data: {
        full_name: 'Ada Lovelace',
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.test',
        phone: '',
        location: '',
        linkedin: '',
        github: '',
        portfolio: '',
        authorized_countries: '',
        visa_sponsorship_needed: '',
        desired_salary: '',
        notice_period: '',
        willing_to_relocate: '',
        age_18_or_older: '',
      },
    });
    vi.mocked(getAutofillSettings).mockResolvedValueOnce({ mode: 'server', configVersion: 1 });
    vi.mocked(requestAutofillPlan).mockResolvedValueOnce({ ok: true, executableFills: [] });

    let emailClearsOnFinalRead = false;
    let fillAttemptsForEmail = 0;
    const domValues: Record<string, string> = { 'f0:first': '', 'f0:email': '' };

    sendMessage.mockImplementation(async (m: {
      kind: string;
      fills?: Array<{ fieldId?: string; label: string; value: string }>;
    }) => {
      if (m.kind === 'GET_FRAMED_FORM') {
        if (emailClearsOnFinalRead) {
          domValues['f0:email'] = '';
        }
        return {
          kind: 'FRAMED_FORM',
          uploads: [{ frame: 0, form: 0, resume: true, documentKey: 'doc-1' }],
          fields: [
            field(0, 'First Name', { fieldId: 'f0:first', required: true, value: domValues['f0:first'] }),
            field(1, 'Email', { fieldId: 'f0:email', required: true, value: domValues['f0:email'] }),
          ],
        };
      }
      if (m.kind === 'ATTACH_SAVED_RESUME') {
        return { kind: 'ATTACH_SAVED_RESUME_RESULT', status: 'attached' };
      }
      if (m.kind === 'FILL_BY_LABEL') {
        return {
          kind: 'FILL_OUTCOMES',
          outcomes: (m.fills ?? []).map((f) => {
            if (f.fieldId === 'f0:email') {
              fillAttemptsForEmail += 1;
              if (fillAttemptsForEmail === 1) {
                domValues['f0:email'] = f.value;
                emailClearsOnFinalRead = true;
                return { fieldId: f.fieldId, label: f.label, status: 'filled', verifiedValue: f.value };
              }
              return { fieldId: f.fieldId, label: f.label, status: 'not_fillable', verificationError: 'Control rejected value' };
            }
            if (f.fieldId) domValues[f.fieldId] = f.value;
            return { fieldId: f.fieldId, label: f.label, status: 'filled', verifiedValue: f.value };
          }),
        };
      }
      return { kind: 'PAGE_SNAPSHOT', snapshot: { url: 'https://jobs.example.test/apply', title: 'Apply', headline: 'Apply', text: '' } };
    });

    let capturedDebug: import('./autofillDebug').AutofillDebugReport | undefined;
    const { panel } = makePanel();
    panel.walkDelayMs = 0;
    panel.debugReport = (r) => {
      capturedDebug = r;
    };
    await runWithTimers(panel);

    expect(capturedDebug?.completionSummary).toEqual({
      requiredTotal: 2,
      requiredFilled: 1,
      requiredPercent: 50,
      optionalTotal: 0,
      optionalFilled: 0,
      newlyAutofilled: 1,
      preExistingFilled: 0,
      requiresReview: 0,
      missingInformation: 0,
      failed: 1,
      resumeStatus: 'attached',
    });
  });
});
