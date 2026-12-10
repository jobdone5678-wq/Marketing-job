import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractForm, extractUploads, fillByLabel } from './form';
import { looksLikeApplication, planLabelFills } from './fillPlan';
import { matchFieldKey } from './fieldKeys';
import type { LabelFill } from './protocol';
import { must } from './test-utils';

/** Real ATS markup with personal values blanked; see the comment in each file. */
function load(name: string) {
  const html = readFileSync(resolve(process.cwd(), 'lib/fixtures', name), 'utf8');
  document.documentElement.innerHTML = html;
}

function input(id: string) {
  return must(document.getElementById(id), id) as HTMLInputElement;
}

describe.each([
  {
    name: 'Personio',
    file: 'personio-de.html',
    // Personio appends its screen-reader hint to required labels.
    labels: [
      'Vorname',
      'Nachname',
      'E-Mail* (erforderlich)',
      'Telefon',
      'Verfügbar ab* (erforderlich)',
      'Gehaltsvorstellung* (erforderlich)',
      'Geschlecht* (erforderlich)',
    ],
    matched: {
      Vorname: 'firstName',
      Nachname: 'lastName',
      'E-Mail* (erforderlich)': 'email',
      Telefon: 'phone',
      'Gehaltsvorstellung* (erforderlich)': 'desiredSalary',
    } as Record<string, string>,
    ids: {
      Vorname: 'field-first_name',
      Nachname: 'field-last_name',
      'E-Mail* (erforderlich)': 'field-email',
      Telefon: 'field-phone',
      'Gehaltsvorstellung* (erforderlich)': 'field-salary_expectations',
    } as Record<string, string>,
    untouched: ['field-available_from', 'field-gender'],
  },
  {
    name: 'softgarden',
    file: 'softgarden-de.html',
    labels: [
      'Anrede',
      'Vorname *',
      'Nachname *',
      'E-Mail *',
      'Telefon *',
      'Wie ist Ihre Kündigungsfrist? *',
      'Bitte geben Sie Ihren Gehaltswunsch an *',
    ],
    matched: {
      'Vorname *': 'firstName',
      'Nachname *': 'lastName',
      'E-Mail *': 'email',
      'Telefon *': 'phone',
      'Wie ist Ihre Kündigungsfrist? *': 'noticePeriod',
      'Bitte geben Sie Ihren Gehaltswunsch an *': 'desiredSalary',
    } as Record<string, string>,
    ids: {
      'Wie ist Ihre Kündigungsfrist? *': 'id13',
      'Bitte geben Sie Ihren Gehaltswunsch an *': 'id14',
      'Vorname *': 'id3',
      'Nachname *': 'id4',
      'E-Mail *': 'id6',
      'Telefon *': 'id9',
    } as Record<string, string>,
    untouched: ['id1', 'idb'],
  },
])('$name fixture', ({ file, labels, matched, ids, untouched }) => {
  beforeEach(() => load(file));

  it('is recognised as an application form', () => {
    expect(looksLikeApplication(extractUploads(document))).toBe(true);
  });

  it('observes the German labels as questions', () => {
    const seen = extractForm(document).map((f) => f.label);
    for (const label of labels) expect(seen).toContain(label);
  });

  it('maps German labels to profile keys, and no other observed label to any key', () => {
    for (const { label } of extractForm(document)) {
      expect(matchFieldKey(label), label).toBe(matched[label] ?? null);
    }
  });

  it('fills matched fields through fillByLabel and leaves the rest alone', () => {
    const before = Object.fromEntries(untouched.map((id) => [id, (input(id) as HTMLInputElement).value]));
    const fills: LabelFill[] = Object.keys(matched).map((label) => ({
      label,
      value: `v-${matched[label]}`,
    }));
    const outcomes = fillByLabel(document, fills);

    expect(outcomes).toEqual(fills.map(({ label }) => ({ label, status: 'filled' })));
    for (const label of Object.keys(matched)) expect(input(must(ids[label], label)).value).toBe(`v-${matched[label]}`);
    for (const id of untouched) expect(input(id).value).toBe(before[id]);
    for (const upload of Array.from(document.querySelectorAll<HTMLInputElement>('input[type=file]'))) {
      expect(upload.files?.length ?? 0).toBe(0);
    }
  });
});

it('finds the Personio résumé picker when the native input is hidden behind its upload button', () => {
  load('personio-de.html');
  input('doc-input-cv').hidden = true;
  expect(extractUploads(document).filter((upload) => upload.resume)).toEqual([{ form: 0, resume: true }]);
});

it('matches a personal website without treating an employer website as the candidate’s', () => {
  expect(matchFieldKey('Personal Website')).toBe('portfolio');
  expect(matchFieldKey('Employer Website')).toBeNull();
});

describe('Keka careers fixture', () => {
  beforeEach(() => load('keka-apply.html'));

  it('recognises the "Mobile Phone" label and maps it to the phone key', () => {
    // Keka labels the phone field "Mobile Phone"; it must map to the phone key
    // rather than falling through to the AI planner (which left the REQUIRED
    // field unfilled on the live portal). The other identity fields confirm the
    // capture reads cleanly end to end.
    const byLabel = new Map(extractForm(document).map((f) => [f.label, matchFieldKey(f.label)] as const));
    expect(byLabel.get('Mobile Phone')).toBe('phone');
    expect(byLabel.get('First Name *')).toBe('firstName');
    expect(byLabel.get('Last Name *')).toBe('lastName');
    expect(byLabel.get('Email *')).toBe('email');
    expect(byLabel.get('Expected Salary')).toBe('desiredSalary');
  });

  it('writes the profile phone into the number input through the deterministic plan', () => {
    // The full extension path: extractForm → planLabelFills (which runs
    // matchFieldKey) → fillByLabel. profileToValues passes the profile phone
    // through unchanged, so the label-keyed value is the raw phone. A split phone
    // field keeps the national number beside its own country-code control, so 10
    // digits is realistic and within the input's maxlength of 13.
    const fields = extractForm(document);
    const fills = planLabelFills(fields, { phone: '9849012345' });
    const phoneFill = fills.find((f) => f.label === 'Mobile Phone');
    expect(phoneFill?.value).toBe('9849012345');

    const outcomes = fillByLabel(document, fills);
    const phoneOutcome = outcomes.find((o) => o.label === 'Mobile Phone');
    expect(phoneOutcome?.status).toBe('filled');
    expect(input('mobilePhone.number').value).toBe('9849012345');
  });
});

describe('Ashby careers fixture', () => {
  beforeEach(() => load('ashby-apply.html'));

  const SPONSORSHIP =
    'Will you now or in the future require sponsorship for employment visa status to work in this location?';
  const RENEWALS = 'Do you have 2+ years of experience managing a Renewals team at a B2B SaaS company?';

  it('recognises the form as an application through its résumé upload', () => {
    expect(looksLikeApplication(extractUploads(document))).toBe(true);
  });

  it('extracts the submit-type Yes/No button groups Ashby hides behind a mirror checkbox', () => {
    // Ashby renders Yes/No as <button type="submit" aria-pressed> beside a hidden
    // tabindex="-1" mirror checkbox. Both the `submit_or_reset` exclusion and the
    // mirror input made the question vanish before this fix, so it never reached
    // the checklist or the planner — exactly the "it isn't filling" report.
    const fields = extractForm(document);
    const byLabel = new Map(fields.map((f) => [f.label, f] as const));
    for (const label of [SPONSORSHIP, RENEWALS]) {
      const q = byLabel.get(label);
      expect(q, label).toBeDefined();
      expect(q?.widgetType).toBe('boolean_buttons');
      expect(q?.options).toEqual(['Yes', 'No']);
      expect(q?.value).toBe('');
      // Required is marked only by the `_required_` label class (asterisk is CSS),
      // so without reading that marker the checklist would under-count required.
      expect(q?.required, label).toBe(true);
    }

    // The Renewals row's `_description_` hint sits between the label and the
    // buttons; the question must stay the label, with the hint as helper text.
    expect(byLabel.get(RENEWALS)?.helperText).toContain('managing a Customer Success team');

    // The hidden mirror checkbox must not surface as a second, duplicate question.
    const labels = fields.map((f) => f.label);
    expect(new Set(labels).size).toBe(labels.length);

    // Identity text inputs still read cleanly and map to profile keys.
    expect(matchFieldKey(must(byLabel.get('Name')).label)).toBe('fullName');
    expect(matchFieldKey(must(byLabel.get('Email')).label)).toBe('email');
    expect(matchFieldKey(must(byLabel.get('LinkedIn Profile')).label)).toBe('linkedin');
  });

  it('fills a Yes/No group by clicking the matching option button', () => {
    const group = must(document.querySelectorAll('.ashby-application-form-input-yesno')[1]);
    const [yesBtn, noBtn] = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    // Ashby's own JS flips aria-pressed on click; happy-dom has none, so stand in for it.
    must(yesBtn).addEventListener('click', () => {
      must(yesBtn).setAttribute('aria-pressed', 'true');
      must(noBtn).setAttribute('aria-pressed', 'false');
    });
    const outcomes = fillByLabel(document, [{ label: RENEWALS, value: 'Yes', onlyEmpty: true }]);
    expect(outcomes[0]?.status).toBe('filled');
    expect(must(yesBtn).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Zoho Recruit careers fixture', () => {
  beforeEach(() => load('zoho-recruit-apply.html'));

  it('recognises the form as an application through its résumé upload', () => {
    expect(looksLikeApplication(extractUploads(document))).toBe(true);
  });

  it('resolves Zoho’s detached `.crm-from-label` through the row adapter and maps each identity field', () => {
    // Zoho gives the <input> no id/placeholder/aria and leaves the label in a
    // sibling branch, so every field fell back to its opaque `rec-form_<id>` name
    // and matched nothing on the live portal. adapterQuestionLabel recovers the
    // human label from the `.crc-form-row` wrapper.
    const fields = extractForm(document);
    const byLabel = new Map(fields.map((f) => [f.label, matchFieldKey(f.label)] as const));
    expect(byLabel.get('First Name *')).toBe('firstName');
    expect(byLabel.get('Last Name *')).toBe('lastName');
    expect(byLabel.get('Email *')).toBe('email');
    expect(byLabel.get('Mobile *')).toBe('phone');
    expect(byLabel.get('LinkedIn *')).toBe('linkedin');
    // No field is left showing its raw Zoho field name.
    expect(fields.some((f) => f.label.startsWith('rec-form_'))).toBe(false);
    // Labels stay unique, so none is dropped as a duplicate (UNFILLABLE).
    const labels = fields.map((f) => f.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('writes the profile into the Lyte inputs through the deterministic plan', () => {
    const fields = extractForm(document);
    const fills = planLabelFills(fields, {
      firstName: 'Rajesh',
      lastName: 'Talagana',
      email: 'rajesh@example.com',
      phone: '9849012345',
    });
    const outcomes = fillByLabel(document, fills);
    for (const label of ['First Name *', 'Last Name *', 'Email *', 'Mobile *']) {
      expect(outcomes.find((o) => o.label === label)?.status).toBe('filled');
    }
    expect(input('zoho-firstname').value).toBe('Rajesh');
    expect(input('zoho-lastname').value).toBe('Talagana');
    expect(input('zoho-email').value).toBe('rajesh@example.com');
    expect(input('zoho-mobile').value).toBe('9849012345');
  });
});
