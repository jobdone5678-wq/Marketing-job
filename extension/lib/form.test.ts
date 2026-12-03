import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { attachSavedResume, extractForm, extractUploads, fillByLabel, markUserEdited } from './form';
import { revealField } from './revealField';
import { planLabelFills, fillsForFrame, looksLikeApplication, scopeToApplication } from './fillPlan';
import { labeledInput, must, reset, formWith } from './test-utils';

describe('extractForm', () => {
  beforeEach(reset);

  it.each(['ashby', 'greenhouse', 'lever', 'workday', 'icims', 'smartrecruiters', 'taleo'])(
    'fills only the application email in the %s fixture', (portal) => {
      const html = readFileSync(resolve('../tests/fixtures', `${portal}-universal.html`), 'utf8');
      document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
      document.body.insertAdjacentHTML('afterbegin', '<form><label>Email address<input id="newsletter" type="email"></label></form>');
      const fields = extractForm(document).map((f) => Object.assign(f, { frame: 0 }));
      const uploads = extractUploads(document).map((u) => Object.assign(u, { frame: 0 }));
      const email = scopeToApplication(fields, uploads).filter((f) => f.type === 'email');
      expect(email).toHaveLength(1);
      const fills = planLabelFills(email, { email: 'candidate@example.test' });
      expect(fillByLabel(document, fills)[0]?.status).toBe('filled');
      expect(document.querySelector<HTMLInputElement>('#newsletter')?.value).toBe('');
      expect(extractForm(document).find((f) => f.fieldId === email[0]?.fieldId)?.value).toBe('candidate@example.test');
    },
  );

  it.each(['aria-label="Employment application"', 'id="job-application-form"', 'aria-labelledby="heading"', ''])(
    'isolates an upload-free application step from a signup (%s)', (attributes) => {
      document.body.innerHTML = `<h2 id="heading">Job application</h2>
        <form aria-label="Job alerts"><label>Email<input></label><button>Subscribe</button></form>
        <form ${attributes}><label>Phone<input></label><button type="submit">${attributes ? 'Continue' : 'Submit application'}</button></form>`;
      const fields = extractForm(document).map((field) => Object.assign({}, field, { frame: 0 }));
      expect(scopeToApplication(fields, []).map((field) => field.label)).toEqual(['Phone']);
    },
  );

  it('indexes fillable fields with their label, type and required flag', () => {
    labeledInput('fn', 'First Name', { type: 'text', name: 'first', required: '' });
    labeledInput('em', 'Email Address', { type: 'email', name: 'email' });

    const fields = extractForm(document);

    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({ index: 0, type: 'text', label: 'First Name', name: 'first', required: true });
    expect(fields[1]).toMatchObject({ index: 1, type: 'email', label: 'Email Address', required: false });
  });

  it('treats aria-required as required, which is how ATS forms mark it', () => {
    labeledInput('a', 'Employer', { type: 'text', 'aria-required': 'true' });
    labeledInput('b', 'Nickname', { type: 'text' });

    expect(extractForm(document).map((f) => [f.label, f.required])).toEqual([
      ['Employer', true],
      ['Nickname', false],
    ]);
  });

  it('excludes hidden and submit controls and accounts for disabled fields', () => {
    labeledInput('a', 'Keep', { type: 'text' });
    labeledInput('b', 'Hidden', { type: 'hidden' });
    labeledInput('c', 'Submit', { type: 'submit' });
    labeledInput('d', 'Disabled', { type: 'text', disabled: '' });

    const fields = extractForm(document);
    expect(fields.map((f) => f.label)).toEqual(['Keep', 'Disabled']);
    expect(fields[1]?.unavailable).toBe('disabled');
  });

  it('skips controls the user cannot see', () => {
    labeledInput('a', 'Keep', { type: 'text' });
    // A real Greenhouse form carries one of these: a hidden recaptcha textarea.
    const recaptcha = document.createElement('textarea');
    recaptcha.setAttribute('name', 'g-recaptcha-response');
    recaptcha.style.display = 'none';
    // …and controls buried in a collapsed section.
    const collapsed = document.createElement('div');
    collapsed.style.display = 'none';
    const buried = document.createElement('input');
    buried.setAttribute('aria-label', 'Buried');
    collapsed.append(buried);
    document.body.append(recaptcha, collapsed);

    expect(extractForm(document).map((f) => f.label)).toEqual(['Keep']);
  });

  it('captures select options', () => {
    const label = document.createElement('label');
    label.setAttribute('for', 'country');
    label.textContent = 'Country';
    const select = document.createElement('select');
    select.id = 'country';
    for (const c of ['United States', 'Canada']) {
      const opt = document.createElement('option');
      opt.textContent = c;
      select.append(opt);
    }
    document.body.append(label, select);

    const [field] = extractForm(document);
    expect(field).toMatchObject({ tag: 'select', label: 'Country', options: ['United States', 'Canada'] });
  });
});

describe('extractUploads', () => {
  beforeEach(reset);

  it('reports a resume upload with the form that owns it', () => {
    formWith('alerts', ['Email']);
    formWith('application', ['First Name'], true);

    expect(extractUploads(document)).toEqual([{ form: 1 }]);
  });

  it('reports an upload standing outside any form, as Ashby renders it', () => {
    const file = document.createElement('input');
    file.type = 'file';
    document.body.append(file);

    expect(extractUploads(document)).toEqual([{ form: -1 }]);
  });

  it('ignores an upload the user cannot see', () => {
    const file = document.createElement('input');
    file.type = 'file';
    file.hidden = true;
    document.body.append(file);

    expect(extractUploads(document)).toEqual([]);
  });

  it('attaches a saved PDF to the scoped résumé field and preserves existing files', () => {
    document.body.innerHTML = `
      <form><label for="cv">Résumé</label><input hidden id="cv" type="file" accept=".pdf">
      <label>Cover letter <input type="file" accept=".pdf"></label></form>
      <form><label>Résumé <input type="file"></label></form>
    `;
    const [resume, cover, other] = Array.from(document.querySelectorAll<HTMLInputElement>('input'));
    if (!resume || !cover || !other) throw new Error('Missing upload inputs');
    const changes: string[] = [];
    resume.addEventListener('change', () => changes.push(resume.files?.[0]?.name ?? ''));
    const file = { filename: 'Saved.pdf', mimeType: 'application/pdf', base64: btoa('%PDF-1.7') };
    expect(extractUploads(document)[0]).toMatchObject({ form: 0, resume: true });
    expect(extractUploads(document)[1]).not.toHaveProperty('resume');
    expect(attachSavedResume(document, 0, { ...file, filename: 'Saved.docx', mimeType: 'application/octet-stream' })).toBe('incompatible');
    expect(attachSavedResume(document, 0, file)).toBe('attached');
    expect(attachSavedResume(document, 0, { ...file, filename: 'Other.pdf' })).toBe('already_attached');
    expect(extractUploads(document)[0]).toMatchObject({ hasFile: true });
    expect(changes).toEqual(['Saved.pdf']);
    expect(cover.files).toHaveLength(0);
    expect(other.files).toHaveLength(0);
  });
});

describe('looksLikeApplication', () => {
  // Measured across Greenhouse (board, embed, and site-with-iframe), Lever and
  // Ashby: every open application offered a resume upload, and every page that
  // was not showing one offered none — including Roku's job-alert signup, which
  // is otherwise indistinguishable from a small application (5 fields, 3 of them
  // required).
  it('recognises a form offering a resume upload', () => {
    expect(looksLikeApplication([{ form: 0 }])).toBe(true);
  });

  it('rejects a page whose only visible form asks for nothing to upload', () => {
    expect(looksLikeApplication([])).toBe(false);
  });
});

describe('scopeToApplication', () => {
  it('includes the marked screening form and excludes an unrelated newsletter', () => {
    const fields = [
      { frame: 0, form: 0, label: 'Email' },
      { frame: 1, form: 0, label: 'Phone', applicationForm: true as const },
      { frame: 1, form: 1, label: 'Newsletter email' },
    ];
    expect(scopeToApplication(fields, [{ frame: 0, form: 0, resume: true }])).toEqual(fields.slice(0, 2));
  });
  const fields = [
    { frame: 0, form: 1, label: 'First Name' },
    { frame: 0, form: 1, label: 'Email' },
    { frame: 0, form: 2, label: 'Email' },
  ];

  it('keeps the form the upload sits in, leaving a second form alone', () => {
    // Roku carries both an application and a job-alert signup, each asking for a
    // name and an email; only the application takes a resume.
    expect(scopeToApplication(fields, [{ frame: 0, form: 1 }])).toEqual([
      { frame: 0, form: 1, label: 'First Name' },
      { frame: 0, form: 1, label: 'Email' },
    ]);
  });

  it('scopes to the frame as well, since an ATS iframe carries its own form 0', () => {
    const framed = [
      { frame: 0, form: 0, label: 'Search' },
      { frame: 18, form: 0, label: 'First Name' },
    ];
    expect(scopeToApplication(framed, [{ frame: 18, form: 0 }])).toEqual([{ frame: 18, form: 0, label: 'First Name' }]);
  });

  it('keeps unrelated fields outside an upload-only step', () => {
    expect(scopeToApplication(fields, [{ frame: 3, form: 9 }])).toEqual([]);
  });
});

describe('planLabelFills', () => {
  it('preserves identical local ids belonging to different frames', () => {
    const fields = [0, 1].map((frame) => ({ frame, fieldId: 'f0:email', label: 'Email' }));
    expect(planLabelFills(fields, { email: 'a@example.com' }).map((f) => f.frame)).toEqual([0, 1]);
  });
  const values = { firstName: 'Ilya', email: 'ilya@example.com', github: '' };

  it('addresses each recognised question by its own label', () => {
    expect(planLabelFills([{ label: 'First Name' }, { label: 'Email Address' }], values)).toEqual([
      { label: 'First Name', value: 'Ilya' },
      { label: 'Email Address', value: 'ilya@example.com' },
    ]);
  });

  it('leaves a question the profile knows nothing about alone', () => {
    expect(planLabelFills([{ label: 'Why do you want to work here?' }], values)).toEqual([]);
  });

  it('skips a key the profile carries no value for', () => {
    expect(planLabelFills([{ label: 'GitHub' }], values)).toEqual([]);
  });

  it('asks for a repeated label once', () => {
    // A careers page routinely carries two forms — the application and a
    // job-alert signup — each with its own "Email". `fillByLabel` answers the
    // first question carrying the label, so asking twice only doubles the wire.
    expect(planLabelFills([{ label: 'Email' }, { label: 'email ' }], values)).toEqual([
      { label: 'Email', value: 'ilya@example.com' },
    ]);
  });

  it("carries the field's frame and form onto the fill, so it can be scoped later", () => {
    expect(planLabelFills([{ label: 'First Name', frame: 18, form: 0 }], values)).toEqual([
      { label: 'First Name', value: 'Ilya', frame: 18, form: 0 },
    ]);
  });
});

describe('fillsForFrame', () => {
  const fills = [
    { label: 'First Name', value: 'Ilya', frame: 18, form: 0 },
    { label: 'Email', value: 'ilya@example.com', frame: 0, form: 1 },
    { label: 'Referral code', value: 'ABC' },
  ];

  it('keeps only the fills addressed to the frame, plus the frame-agnostic ones', () => {
    expect(fillsForFrame(fills, 18)).toEqual([
      { label: 'First Name', value: 'Ilya', frame: 18, form: 0 },
      { label: 'Referral code', value: 'ABC' },
    ]);
  });

  it('withholds a frame-addressed fill from every other frame', () => {
    expect(fillsForFrame(fills, 7)).toEqual([{ label: 'Referral code', value: 'ABC' }]);
  });
});

describe('extractForm combo flag', () => {
  beforeEach(reset);

  it('flags custom-widget comboboxes and leaves plain controls alone', () => {
    labeledInput('plain', 'City', { type: 'text' });
    labeledInput('rs', 'Country', { type: 'text', role: 'combobox', 'aria-autocomplete': 'list' });

    const fields = extractForm(document);

    expect(fields.map((f) => [f.label, f.combo])).toEqual([
      ['City', false],
      ['Country', true],
    ]);
  });

  it("reports a native select's chosen option as its text, not its code", () => {
    // The option's value attribute is the ATS's internal id; the text is the answer.
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Veteran status');
    const choices: [string, string][] = [
      ['', 'Select...'],
      ['4417', 'I am not a veteran'],
    ];
    for (const [value, text] of choices) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    document.body.append(select);
    expect(must(extractForm(document)[0]).value).toBe('');

    select.value = '4417';
    expect(must(extractForm(document)[0]).value).toBe('I am not a veteran');
  });

  it('reports a lone checkbox as Yes when ticked and empty when not', () => {
    // Its value attribute is "on" either way, so reading that made an unticked
    // consent box look answered.
    const box = labeledInput('arb', 'Agreement to Arbitrate', { type: 'checkbox' });
    expect(must(extractForm(document)[0]).value).toBe('');

    (box as HTMLInputElement).checked = true;
    expect(must(extractForm(document)[0]).value).toBe('Yes');
  });

  it('does not flag a native select as a custom widget', () => {
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Country');
    document.body.append(select);

    expect(must(extractForm(document)[0]).combo).toBe(false);
  });

  it("carries a widget's options when it exposes them without being opened", () => {
    const combo = labeledInput('wa', 'Work authorization', {
      type: 'text',
      role: 'combobox',
      'aria-controls': 'wa-listbox',
    });
    const listbox = document.createElement('div');
    listbox.id = 'wa-listbox';
    listbox.setAttribute('role', 'listbox');
    for (const text of ['Yes', 'No']) {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = text;
      listbox.append(option);
    }
    document.body.append(listbox);

    const [field] = extractForm(document);
    expect(field).toMatchObject({ label: 'Work authorization', combo: true, options: ['Yes', 'No'] });
    expect(combo.value).toBe('');
  });

  it('reports no options for a widget that only renders them once opened', () => {
    // A react-select while closed: its listbox does not exist yet, so
    // aria-controls is absent. The agent must reach for combobox.open.
    labeledInput('co', 'Country', { type: 'text', role: 'combobox', 'aria-autocomplete': 'list' });

    const field = must(extractForm(document)[0]);
    expect(field.combo).toBe(true);
    expect(field.options).toBeUndefined();
  });

  it('reports the value a widget displays, since its input stays empty after a commit', () => {
    // A react-select keeps the chosen answer in its own markup, never in the
    // input. Reading the input alone made every answered dropdown look unanswered
    // — the checklist never ticked it and the answers could not be offered for saving.
    const control = document.createElement('div');
    const chosen = document.createElement('div');
    chosen.className = 'css-1dimb5e-singleValue';
    chosen.textContent = 'No';
    const label = document.createElement('label');
    label.setAttribute('for', 'iv');
    label.textContent = 'Have you interviewed with us before?';
    const input = document.createElement('input');
    input.id = 'iv';
    input.setAttribute('role', 'combobox');
    control.append(chosen, input);
    document.body.append(label, control);

    expect(must(extractForm(document)[0])).toMatchObject({ combo: true, value: 'No' });
  });

  it('reports no value for a widget showing its placeholder', () => {
    const control = document.createElement('div');
    const placeholder = document.createElement('div');
    placeholder.className = 'css-1jqq78o-placeholder';
    placeholder.textContent = 'Select...';
    const input = document.createElement('input');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', 'Gender');
    control.append(placeholder, input);
    document.body.append(control);

    expect(must(extractForm(document)[0]).value).toBe('');
  });

  it("does not lift a neighbouring widget's options onto a closed one", () => {
    // Two widgets, one open. A page-wide [role=option] sweep would hand the
    // open widget's countries to the closed sponsorship question.
    labeledInput('sp', 'Do you require sponsorship', { type: 'text', role: 'combobox' });
    labeledInput('ct', 'Country', { type: 'text', role: 'combobox', 'aria-controls': 'ct-listbox' });
    const listbox = document.createElement('div');
    listbox.id = 'ct-listbox';
    listbox.setAttribute('role', 'listbox');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = 'Germany';
    listbox.append(option);
    document.body.append(listbox);

    const fields = extractForm(document);
    expect(must(fields[0]).options).toBeUndefined();
    expect(must(fields[1]).options).toEqual(['Germany']);
  });
});

describe('revealField', () => {
  beforeEach(reset);

  /** A form whose control carries an inline style of its own, so a reveal that
   *  fails to restore it is visible. */
  function labelled(label: string, style = 'color: rebeccapurple') {
    const form = document.createElement('form');
    const el = document.createElement('input');
    el.type = 'text';
    el.id = 'reveal-target';
    el.setAttribute('style', style);
    const lab = document.createElement('label');
    lab.setAttribute('for', el.id);
    lab.textContent = label;
    form.append(lab, el);
    document.body.append(form);
    return el;
  }

  it('scrolls the question it names into view', () => {
    const el = labelled('Email');
    let scrolled: ScrollIntoViewOptions | undefined;
    el.scrollIntoView = (opts?: boolean | ScrollIntoViewOptions) => {
      scrolled = opts as ScrollIntoViewOptions;
    };

    expect(revealField(document, { label: 'Email' })).toBe(true);
    expect(scrolled?.block).toBe('center');
  });

  it('reports a label the page does not carry, and touches nothing', () => {
    labelled('Email');

    expect(revealField(document, { label: 'Favourite colour' })).toBe(false);
  });

  // The outline is written onto a page NextKinHR does not own, so it has to leave
  // the element exactly as it found it — including an inline style of its own.
  it('restores the inline style it borrowed', async () => {
    const el = labelled('Email', 'color: rebeccapurple');
    el.scrollIntoView = () => {};

    revealField(document, { label: 'Email', outlineMs: 5 });
    expect(el.getAttribute('style')).not.toBe('color: rebeccapurple');

    await new Promise((r) => setTimeout(r, 20));
    expect(el.getAttribute('style')).toBe('color: rebeccapurple');
  });

  it('focuses the control only when asked', () => {
    const el = labelled('Email');
    el.scrollIntoView = () => {};

    revealField(document, { label: 'Email' });
    expect(document.activeElement).not.toBe(el);

    revealField(document, { label: 'Email', focus: true });
    expect(document.activeElement).toBe(el);
  });
});

describe('revealField, revealed twice', () => {
  beforeEach(reset);

  // Two reveals of the same control inside the outline's lifetime: without a
  // per-control record of what was borrowed, the second call saves the FIRST
  // call's outline as the original and restores it for good.
  it('still gives the page its own style back', async () => {
    const form = document.createElement('form');
    const el = document.createElement('input');
    el.type = 'text';
    el.id = 'twice';
    el.setAttribute('style', 'color: rebeccapurple');
    const lab = document.createElement('label');
    lab.setAttribute('for', el.id);
    lab.textContent = 'Email';
    form.append(lab, el);
    document.body.append(form);
    el.scrollIntoView = () => {};

    revealField(document, { label: 'Email', outlineMs: 30 });
    revealField(document, { label: 'Email', outlineMs: 30 });

    await new Promise((r) => setTimeout(r, 80));
    expect(el.getAttribute('style')).toBe('color: rebeccapurple');
  });
});

describe('LinkedIn-style radios named after their question', () => {
  const q = 'Will you now or in the future require sponsorship?*';
  const radio = (id: string, option: string) =>
    `<div><div><input id="${id}" type="radio" name="g" aria-label="${q}"><label for="${id}"></label></div><p>${option}</p></div>`;

  it('lists the question once, with the visible option text as options, and reads the * as required', () => {
    document.body.innerHTML = `<fieldset role="radiogroup">${radio('a', 'Yes')}${radio('b', 'No')}</fieldset>`;
    const fields = extractForm(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ label: q, options: ['Yes', 'No'], required: true });
  });

  it('does not group radios whose aria-labels name their own options', () => {
    document.body.innerHTML = `<fieldset role="radiogroup">
      <input type="radio" name="g" aria-label="Yes"><input type="radio" name="g" aria-label="No"></fieldset>`;
    expect(extractForm(document).map((f) => f.label)).not.toContain('Yes, No');
    expect(extractForm(document).some((f) => f.label === 'Yes' && f.options?.includes('No'))).toBe(false);
  });
});

describe('control naming', () => {
  it('reads Race and work-location headings above generic combobox prompts', () => {
    document.body.innerHTML = '<form><div><span>Race</span><div><input role="combobox" placeholder="Select ..."></div></div>' +
      '<div><p>Which country do you intend to work from?*</p><small>Please list your city and country.</small>' +
      '<div><input role="combobox" placeholder="Start typing..."></div></div></form>';
    expect(extractForm(document).map(({ label, helperText }) => [label, helperText])).toEqual([
      ['Race', undefined], ['Which country do you intend to work from?*', 'Please list your city and country.'],
    ]);
  });

  it('groups ethnicity and communities prompts with trailing instructions into checkbox_group', () => {
    document.body.innerHTML = '<form>' +
      '<div><h3>Which ethnicity(ies) do you identify with? Please select all that apply.</h3>' +
      '<div><label><input type="checkbox" name="asian">Asian</label>' +
      '<label><input type="checkbox" name="white">White</label></div></div>' +
      '<div><h3>Which of the following communities do you belong to? Please select all that apply.</h3>' +
      '<div><label><input type="checkbox" name="vet">Veteran</label>' +
      '<label><input type="checkbox" name="parent">Parent</label></div></div></form>';
    expect(extractForm(document)).toMatchObject([
      {
        label: 'Which ethnicity(ies) do you identify with? Please select all that apply.',
        widgetType: 'checkbox_group',
        multiple: true,
        options: ['Asian', 'White'],
      },
      {
        label: 'Which of the following communities do you belong to? Please select all that apply.',
        widgetType: 'checkbox_group',
        multiple: true,
        options: ['Veteran', 'Parent'],
      },
    ]);
  });

  it('uses the field ID for discovery and writes when a control has no label or name', () => {
    document.body.innerHTML = '<form><input id="country"><input name="city" id="backup-city"></form>';
    expect(extractForm(document).map(({ label }) => label)).toEqual(['country', 'city']);
    expect(fillByLabel(document, [{ label: 'country', value: 'Canada' }])[0]?.status).toBe('filled');
    expect(document.querySelector<HTMLInputElement>('#country')?.value).toBe('Canada');
  });

  it('commits only the offered demographic choices to a native multi-select and checkbox group', () => {
    document.body.innerHTML = `<form><label>Race or ethnicity <select multiple>
      <option>Asian</option><option>Black or African American</option><option>White</option>
      </select></label><fieldset><legend>What are your pronouns?</legend>
      <label><input type="checkbox" name="she">She/her</label>
      <label><input type="checkbox" name="they">They/them</label></fieldset></form>`;
    const result = fillByLabel(document, [
      { label: 'Race or ethnicity', value: '', choices: ['Asian', 'Black or African American'], onlyEmpty: true },
      { label: 'What are your pronouns?', value: '', choices: ['She/her', 'They/them'], onlyEmpty: true },
    ]);
    expect(result.map(({ status }) => status)).toEqual(['filled', 'filled']);
    expect(extractForm(document).map((field) => field.value)).toEqual(['Asian, Black or African American', 'She/her, They/them']);
    expect(fillByLabel(document, [
      { label: 'Race or ethnicity', value: '', choices: ['White'], onlyEmpty: true },
    ])[0]?.status).toBe('not_fillable');
  });

  it('fills a named fieldset of independently named ARIA and native checkboxes with an Other text field', () => {
    document.body.innerHTML = `<form><fieldset>
      <legend>Which countries are you authorized to work in?</legend>
      <label><input type="checkbox" name="india">India</label>
      <div role="checkbox" aria-checked="false">Canada</div>
      <label>Other <input name="other"></label>
    </fieldset></form>`;
    const otherChoice = must(document.querySelector('[role="checkbox"]') ?? undefined);
    otherChoice.addEventListener('click', () => otherChoice.setAttribute('aria-checked', 'true'));
    const [rawField, rawOther] = extractForm(document);
    const field = must(rawField);
    const other = must(rawOther);
    expect(field.options).toEqual(['India', 'Canada']);
    expect(other.label).toBe('Other');
    expect(fillByLabel(document, [{ label: field.label, value: 'India, Canada' }])[0]?.status).toBe('filled');
    expect(extractForm(document)[0]?.value).toBe('India, Canada');
  });

  it('accepts clear binary answer variants and unique country dialing-code options', () => {
    document.body.innerHTML = `<form>
      <select aria-label="Do you require sponsorship?"><option value="">Select...</option>
        <option>I require sponsorship</option><option>I do not require sponsorship</option></select>
      <select aria-label="Country"><option value="">Select...</option><option>United States (+1)</option></select>
    </form>`;
    expect(fillByLabel(document, [
      { label: 'Do you require sponsorship?', value: 'No' },
      { label: 'Country', value: 'US' },
    ]).map(({ status }) => status)).toEqual(['filled', 'filled']);
    expect(extractForm(document).map(({ value }) => value)).toEqual(['I do not require sponsorship', 'United States (+1)']);
  });

  it('groups independent ATS Yes/No questions beneath their visible headings', () => {
    document.body.innerHTML = `<form>
      <div><div>Do you require sponsorship? *</div><div>
        <label><input type="radio" name="sponsor_yes" value="y">Yes</label>
        <label><input type="radio" name="sponsor_no" value="n">No</label>
      </div></div>
      <div><span>Are you willing to relocate?</span><ul>
        <li><label><input type="radio" name="move">Yes</label></li>
        <li><label><input type="radio" name="move">No</label></li>
      </ul></div>
    </form>`;
    expect(extractForm(document).map(({ label, options }) => ({ label, options }))).toEqual([
      { label: 'Do you require sponsorship? *', options: ['Yes', 'No'] },
      { label: 'Are you willing to relocate?', options: ['Yes', 'No'] },
    ]);
    const target = must(document.querySelector<HTMLInputElement>('input[value="n"]') ?? undefined);
    const clicks: string[] = [];
    target.addEventListener('click', () => clicks.push('No'));
    expect(fillByLabel(document, [{ label: 'Do you require sponsorship? *', value: 'false' }])[0]?.status).toBe('filled');
    expect(clicks).toEqual(['No']);
    expect(extractForm(document).map(({ value }) => value)).toEqual(['No', '']);
  });

  it('fills an ATS checkbox group from offered choices only', () => {
    document.body.innerHTML = `<div><span>Which countries are you authorized to work in?</span>
      <div><label><input type="checkbox" name="countries">India</label>
      <label><input type="checkbox" name="countries">Canada</label></div></div>`;
    const label = 'Which countries are you authorized to work in?';
    expect(fillByLabel(document, [{ label, value: 'India, Canada' }])[0]?.status).toBe('filled');
    expect(extractForm(document)[0]?.value).toBe('India, Canada');
  });

  it('answers work authorization only for the confirmed country named in the question', () => {
    expect(planLabelFills([{ label: 'Are you legally authorized to work in the United States?' }], {}, 'US, CA'))
      .toEqual([{ label: 'Are you legally authorized to work in the United States?', value: 'Yes' }]);
    expect(planLabelFills([
      { label: 'Are you legally authorized to work in Germany?' },
      { label: 'Are you legally authorized to work in the United States without sponsorship?' },
      { label: 'Are you legally authorized to work?' },
    ], {}, 'US, CA')).toEqual([]);
  });

  it('replaces a nonempty dropdown placeholder and preserves a real existing answer', () => {
    document.body.innerHTML = `<select aria-label="Are you willing to relocate?">
      <option value="placeholder" disabled selected>Select...</option>
      <option value="y">Yes</option><option value="n">No</option>
    </select>`;
    const label = 'Are you willing to relocate?';
    expect(extractForm(document)[0]).toMatchObject({ value: '', options: ['Yes', 'No'] });
    expect(fillByLabel(document, [{ label, value: 'true', onlyEmpty: true }])[0]?.status).toBe('filled');
    expect(fillByLabel(document, [{ label, value: 'No', onlyEmpty: true }])[0]?.status).toBe('not_fillable');
    expect(extractForm(document)[0]?.value).toBe('Yes');
  });

  it('excludes location status text from the field label', () => {
    document.body.innerHTML = `<label>Current location *<input role="combobox">
      <span role="status">No location found. Try entering a different location</span></label>`;
    expect(extractForm(document)[0]?.label).toBe('Current location *');
  });

  it('does not count a rejected location search as a committed answer', () => {
    document.body.innerHTML = `<form><label>Current location *<input role="combobox" value="Austin">
      <div>No location found. Try entering a different location</div><span>Loading</span></label>
      <label>Intended work country <select><option>Canada</option></select></label></form>`;
    expect(extractForm(document).map(({ label, value }) => ({ label, value }))).toEqual([
      { label: 'Current location *', value: '' },
      { label: 'Intended work country', value: 'Canada' },
    ]);
  });

  it('finds distinct screening questions above identical response placeholders', () => {
    document.body.innerHTML = `<form>
      <div><h3>Describe a recent project.</h3><small>Give one example.</small><textarea placeholder="Type your response"></textarea></div>
      <div><h3>Why are you interested in this role?</h3><div><textarea aria-label="Type your response"></textarea></div></div>
    </form>`;
    expect(extractForm(document).map(({ label }) => label)).toEqual([
      'Describe a recent project.', 'Why are you interested in this role?',
    ]);
  });

  it('keeps optional ethnicity and pronoun choices in their own questions', () => {
    document.body.innerHTML = `<form>
      <section><h3>Race or ethnicity</h3><div>Select all that apply</div><div>
        <label><input type="checkbox" name="a">Asian or Asian American</label>
        <label><input type="checkbox" name="b">White</label>
        <label>Other <input type="text"></label>
      </div></section>
      <section><h3>Pronouns</h3><div>Select all that apply</div><div>
        <label><input type="checkbox" name="he">He/him</label>
        <label><input type="checkbox" name="she">She/her</label>
      </div></section>
    </form>`;
    expect(extractForm(document).map(({ label, options }) => ({ label, options }))).toEqual([
      { label: 'Race or ethnicity', options: ['Asian or Asian American', 'White'] },
      { label: 'Other', options: undefined },
      { label: 'Pronouns', options: ['He/him', 'She/her'] },
    ]);
  });

  it('reads a wrapped dropdown question separately from its options', () => {
    document.body.innerHTML = `<label>Veteran status *
      <select><option value="">Select...</option><option>I am a veteran</option>
      <option>Decline to self-identify</option></select></label>`;
    expect(extractForm(document)[0]).toMatchObject({
      label: 'Veteran status *',
      options: ['I am a veteran', 'Decline to self-identify'],
    });
  });
  it('prefers the visible label over the placeholder', () => {
    document.body.innerHTML =
      '<div><label>Location (city)*</label><input type="text" placeholder="Enter city or location"></div>';
    expect(extractForm(document)[0]?.label).toBe('Location (city)*');
  });

  it('prefers the visible label over an aria-label that repeats the placeholder', () => {
    document.body.innerHTML =
      '<div><label>Location (city)*</label><input type="text" aria-label="Enter city" placeholder="Enter city"></div>';
    expect(extractForm(document)[0]?.label).toBe('Location (city)*');
  });

  it('extracts helperText via aria-describedby and adjacent subtitle without polluting label', () => {
    document.body.innerHTML = `
      <div>
        <label for="work-loc">Which country do you intend to work from?*</label>
        <p id="work-loc-hint">Please list your city and country.</p>
        <input id="work-loc" role="combobox" aria-describedby="work-loc-hint" aria-expanded="false" />
      </div>`;
    const f = must(extractForm(document)[0]);
    expect(f.label).toBe('Which country do you intend to work from?*');
    expect(f.helperText).toBe('Please list your city and country.');
    expect(f.widgetType).toBe('combobox');
  });

  it('extracts helperText from adjacent subtitle without aria-describedby and skips location rejections', () => {
    document.body.innerHTML = `
      <div>
        <label for="reloc-note">Relocation preferences</label>
        <p>Include cities or regions you would consider.</p>
        <textarea id="reloc-note"></textarea>
      </div>
      <div>
        <label for="city-box">Current location*</label>
        <span id="city-status" role="status">No location found. Try entering a different location</span>
        <input id="city-box" role="combobox" aria-describedby="city-status" />
      </div>`;
    const fields = extractForm(document);
    expect(fields[0]?.helperText).toBe('Include cities or regions you would consider.');
    expect(fields[0]?.widgetType).toBe('textarea');
    expect(fields[1]?.helperText).toBeUndefined();
    expect(fields[1]?.widgetType).toBe('combobox');
  });

  it('discovers combobox buttons lacking type="button" while skipping submit buttons', () => {
    document.body.innerHTML = `
      <form>
        <label for="race">Race</label>
        <button id="race" role="combobox" aria-expanded="false">Select ...</button>
        <button type="submit">Submit application</button>
      </form>`;
    const fields = extractForm(document);
    expect(fields).toHaveLength(1);
    const first = must(fields[0]);
    expect(first.label).toBe('Race');
    expect(first.combo).toBe(true);
    expect(first.widgetType).toBe('combobox');
  });

  it('extracts Ashby-style segmented [Yes] [No] button pairs as boolean_buttons', () => {
    document.body.innerHTML = `
      <div>
        <span>Will you now or in the future require sponsorship for employment visa status to work in this location?*</span>
        <div>
          <button type="button" aria-pressed="false">Yes</button>
          <button type="button" aria-pressed="false">No</button>
        </div>
      </div>`;
    const f = must(extractForm(document)[0]);
    expect(f.label).toContain('require sponsorship');
    expect(f.widgetType).toBe('boolean_buttons');
    expect(f.options).toEqual(['Yes', 'No']);
    expect(f.value).toBe('');
  });

  it('skips segmented [Yes] [No] buttons inside a <form> when type defaults to submit, while keeping type-less buttons outside a <form>', () => {
    document.body.innerHTML = `
      <form>
        <span>Inside form without explicit type?</span>
        <div>
          <button>Yes</button>
          <button>No</button>
        </div>
      </form>
      <div>
        <span>Outside form without explicit type?</span>
        <div>
          <button>Yes</button>
          <button>No</button>
        </div>
      </div>`;
    const fields = extractForm(document);
    expect(fields).toHaveLength(1);
    const first = must(fields[0]);
    expect(first.label).toBe('Outside form without explicit type?');
    expect(first.widgetType).toBe('boolean_buttons');
    expect(first.form).toBe(-1);
  });

  it('reads boolean_buttons selected state from aria-pressed, aria-checked, or data-selected/class fallback', () => {
    document.body.innerHTML = `
      <div>
        <span>Question one?</span>
        <div>
          <button type="button" aria-pressed="true">Yes</button>
          <button type="button" aria-pressed="false">No</button>
        </div>
      </div>
      <div>
        <span>Question two?</span>
        <div>
          <button type="button" aria-checked="false">Yes</button>
          <button type="button" aria-checked="true">No</button>
        </div>
      </div>
      <div>
        <span>Question three?</span>
        <div>
          <button type="button" class="pill active">Yes</button>
          <button type="button" class="pill">No</button>
        </div>
      </div>
      <div>
        <span>Question four?</span>
        <div>
          <button type="button" aria-pressed="false" class="active">Yes</button>
          <button type="button" aria-pressed="false">No</button>
        </div>
      </div>
      <div>
        <span>Question five?</span>
        <div>
          <button type="button" data-selected="false" class="pill active">Yes</button>
          <button type="button" data-active="true" class="pill">No</button>
        </div>
      </div>
      <div>
        <span>Question six?</span>
        <div>
          <button type="button" data-checked="false" class="pill checked">Yes</button>
          <button type="button" data-selected="true">No</button>
        </div>
      </div>`;
    expect(extractForm(document).map((f) => [f.label, f.value, f.widgetType])).toEqual([
      ['Question one?', 'Yes', 'boolean_buttons'],
      ['Question two?', 'No', 'boolean_buttons'],
      ['Question three?', 'Yes', 'boolean_buttons'],
      ['Question four?', '', 'boolean_buttons'],
      ['Question five?', 'No', 'boolean_buttons'],
      ['Question six?', 'No', 'boolean_buttons'],
    ]);
  });

  it('reports accurate widgetType for all supported control kinds', () => {
    document.body.innerHTML = `
      <form>
        <label>Name <input type="text" /></label>
        <label>Bio <textarea></textarea></label>
        <label>Country <select><option>US</option></select></label>
        <fieldset><legend>Relocate?</legend>
          <label><input type="radio" name="reloc" />Yes</label>
          <label><input type="radio" name="reloc" />No</label>
        </fieldset>
        <label><input type="checkbox" /> I agree</label>
        <label>City <input role="combobox" /></label>
      </form>`;
    expect(extractForm(document).map((f) => f.widgetType)).toEqual([
      'text',
      'textarea',
      'select',
      'radio',
      'checkbox',
      'combobox',
    ]);
  });

  it('captures unique fieldId, snapshotId, section, placeholder, currentValue, userEdited, optionsState, and parentFieldIds', () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Employment</legend>
          <label>Years <input type="text" name="years" placeholder="e.g. 3" /></label>
          <label>Years <input type="text" name="years" /></label>
        </fieldset>
        <section>
          <h2>Work Eligibility</h2>
          <label for="work-country">Which country do you intend to work from?</label>
          <input id="work-country" role="combobox" aria-expanded="false" />
          <label for="spon">Will you require sponsorship?</label>
          <select id="spon"><option value="">Select</option><option>Yes</option><option>No</option></select>
        </section>
      </form>`;

    const yearsInputs = document.querySelectorAll<HTMLInputElement>('input[name="years"]');
    const firstYearsInput = yearsInputs[0];
    const secondYearsInput = yearsInputs[1];
    if (!firstYearsInput || !secondYearsInput) throw new Error('Missing years inputs');
    firstYearsInput.value = '4';
    markUserEdited(firstYearsInput);

    const fields = extractForm(document);
    expect(fields).toHaveLength(4);
    expect(new Set(fields.map((f) => f.fieldId)).size).toBe(4);
    const snapshotId = fields[0]?.snapshotId;
    expect(fields.every((f) => Boolean(f.snapshotId) && f.snapshotId === snapshotId)).toBe(true);
    expect(fields[0]).toMatchObject({
      label: 'Years',
      section: 'Employment',
      placeholder: 'e.g. 3',
      currentValue: '4',
      userEdited: true,
      optionsState: 'unknown',
    });
    expect(fields[1]).toMatchObject({
      label: 'Years',
      section: 'Employment',
      currentValue: '',
      userEdited: false,
    });
    expect(fields[2]).toMatchObject({
      section: 'Work Eligibility',
      optionsState: 'deferred',
    });
    const parentFieldId = fields[2]?.fieldId;
    if (!parentFieldId) throw new Error('Missing parent fieldId');
    expect(fields[3]).toMatchObject({
      section: 'Work Eligibility',
      optionsState: 'loaded',
      parentFieldIds: [parentFieldId],
    });

    // Protects userEdited and requiresReview fills, and verifies DOM write by fieldId
    const firstYearsId = fields[0]?.fieldId;
    const secondYearsId = fields[1]?.fieldId;
    const fourthFieldId = fields[3]?.fieldId;
    if (!firstYearsId || !secondYearsId || !fourthFieldId) throw new Error('Missing extracted fieldIds');
    const outcomes = fillByLabel(document, [
      { fieldId: firstYearsId, label: 'Years', value: '99' },
      { fieldId: secondYearsId, label: 'Years', value: '2' },
      { fieldId: fourthFieldId, label: 'Will you require sponsorship?', value: 'No', requiresReview: true },
    ]);
    expect(outcomes).toEqual([
      { fieldId: firstYearsId, label: 'Years', status: 'not_fillable' },
      { fieldId: secondYearsId, label: 'Years', status: 'filled', verifiedValue: '2' },
      { fieldId: fourthFieldId, label: 'Will you require sponsorship?', status: 'not_fillable', verificationError: 'Requires manual review' },
    ]);
    expect(firstYearsInput.value).toBe('4');
    expect(secondYearsInput.value).toBe('2');
  });

  it('does not write a stale fieldId into a different question after the DOM changes', () => {
    reset();
    const form = document.createElement('form');
    const first = document.createElement('input');
    first.type = 'text';
    first.name = 'dup';
    first.setAttribute('aria-label', 'First');
    const second = document.createElement('input');
    second.type = 'text';
    second.name = 'dup';
    second.setAttribute('aria-label', 'Second');
    form.append(first, second);
    document.body.append(form);

    const [firstField] = extractForm(document);
    expect(firstField?.fieldId).toBe('f0:dup');
    // A conditional field disappears before the plan is applied: the surviving
    // question now owns the id the plan meant for the removed one.
    first.remove();

    const outcomes = fillByLabel(document, [{ fieldId: 'f0:dup', label: 'First', value: 'Austin' }]);
    expect(outcomes[0]?.status).toBe('not_found');
    expect(second.value).toBe('');
  });

  it('refuses a same-label replacement when the addressed control disappears', () => {
    reset();
    const original = labeledInput('original', 'Years', { type: 'text' });
    const [field] = extractForm(document);
    original.remove();
    const sibling = labeledInput('other', 'Years', { type: 'text' });
    expect(fillByLabel(document, [{ fieldId: field?.fieldId, label: 'Years', value: '3' }])[0]?.status).toBe('not_found');
    expect(sibling.value).toBe('');
  });

  it('reports DOM verification failure when a controlled input reverts its written value', () => {
    reset();
    const input = labeledInput('reverted', 'City', { type: 'text' });
    input.addEventListener('input', () => {
      input.value = '';
    });
    const [field] = extractForm(document);
    const [outcome] = fillByLabel(document, [{ fieldId: field?.fieldId, label: 'City', value: 'Austin' }]);
    expect(outcome?.status).toBe('not_fillable');
    expect(outcome?.verificationError).toContain('empty');
  });

  it('extracts readonly combobox inputs (direct and wrapped) and non-? headings across multiple radio groups in one fieldset', () => {
    reset();
    const form = document.createElement('form');

    // Direct <input role="combobox" readonly>
    const countryLabel = document.createElement('label');
    countryLabel.htmlFor = 'combo-direct';
    countryLabel.textContent = 'Country';
    const directCombo = document.createElement('input');
    directCombo.id = 'combo-direct';
    directCombo.setAttribute('role', 'combobox');
    directCombo.readOnly = true;

    // Wrapped <div role="combobox"><input readonly></div>
    const locationLabel = document.createElement('label');
    locationLabel.htmlFor = 'combo-wrapped';
    locationLabel.textContent = 'Office location';
    const wrapper = document.createElement('div');
    wrapper.setAttribute('role', 'combobox');
    const wrappedInput = document.createElement('input');
    wrappedInput.id = 'combo-wrapped';
    wrappedInput.readOnly = true;
    wrapper.append(wrappedInput);

    // One <fieldset> holding two distinct radio groups introduced by non-? headings
    const fs = document.createElement('fieldset');
    const g1 = document.createElement('div');
    const h1 = document.createElement('h4');
    h1.textContent = 'Gender Identity';
    const r1a = document.createElement('input');
    r1a.type = 'radio';
    r1a.name = 'gender';
    r1a.id = 'g-f';
    const l1a = document.createElement('label');
    l1a.htmlFor = 'g-f';
    l1a.textContent = 'Female';
    const r1b = document.createElement('input');
    r1b.type = 'radio';
    r1b.name = 'gender';
    r1b.id = 'g-m';
    const l1b = document.createElement('label');
    l1b.htmlFor = 'g-m';
    l1b.textContent = 'Male';
    g1.append(h1, r1a, l1a, r1b, l1b);

    const g2 = document.createElement('div');
    const h2 = document.createElement('h4');
    h2.textContent = 'Veteran Status';
    const r2a = document.createElement('input');
    r2a.type = 'radio';
    r2a.name = 'veteran';
    r2a.id = 'v-y';
    const l2a = document.createElement('label');
    l2a.htmlFor = 'v-y';
    l2a.textContent = 'Yes';
    const r2b = document.createElement('input');
    r2b.type = 'radio';
    r2b.name = 'veteran';
    r2b.id = 'v-n';
    const l2b = document.createElement('label');
    l2b.htmlFor = 'v-n';
    l2b.textContent = 'No';
    g2.append(h2, r2a, l2a, r2b, l2b);

    fs.append(g1, g2);
    form.append(countryLabel, directCombo, locationLabel, wrapper, fs);
    document.body.append(form);

    const fields = extractForm(document);
    expect(fields.find((f) => f.label === 'Country')).toMatchObject({ combo: true });
    expect(fields.find((f) => f.label === 'Office location')).toMatchObject({ combo: true });
    expect(fields.find((f) => f.label === 'Gender Identity')?.options).toEqual(['Female', 'Male']);
    expect(fields.find((f) => f.label === 'Veteran Status')?.options).toEqual(['Yes', 'No']);
  });

  it('extracts and toggles [role="switch"] controls as checkbox widgets', () => {
    reset();
    const form = document.createElement('form');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', 'false');
    toggle.setAttribute('aria-label', 'Willing to relocate');
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-checked') !== 'true';
      toggle.setAttribute('aria-checked', String(next));
    });
    form.append(toggle);
    document.body.append(form);

    const fields = extractForm(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      label: 'Willing to relocate',
      type: 'checkbox',
      widgetType: 'checkbox',
      value: '',
    });

    const [outcome] = fillByLabel(document, [
      { fieldId: fields[0]?.fieldId, label: 'Willing to relocate', value: 'Yes' },
    ]);
    expect(outcome?.status).toBe('filled');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('tracks repeated Work History cards via sectionIndex and distinguishes duplicate card labels by fieldId', () => {
    reset();
    const form = document.createElement('form');
    const sec1 = document.createElement('section');
    sec1.setAttribute('aria-label', 'Work Experience');
    sec1.innerHTML = `
      <fieldset data-automation-id="workExperience-1">
        <legend>Work Experience 1</legend>
        <label for="c1">Company</label><input id="c1" name="company_0" type="text" />
        <label for="s1">Start Date</label><input id="s1" name="start_0" type="month" />
      </fieldset>
      <fieldset data-automation-id="workExperience-2">
        <legend>Work Experience 2</legend>
        <label for="c2">Company</label><input id="c2" name="company_1" type="text" />
        <label for="s2">Start Date</label><input id="s2" name="start_1" type="month" />
      </fieldset>
    `;
    form.append(sec1);
    document.body.append(form);

    const fields = extractForm(document);
    const companies = fields.filter((f) => f.label === 'Company');
    const starts = fields.filter((f) => f.label === 'Start Date');
    expect(companies).toHaveLength(2);
    expect(starts).toHaveLength(2);
    expect(companies.map((c) => c.sectionIndex)).toEqual([0, 1]);
    expect(starts[0]?.widgetType).toBe('date');

    const outcomes = fillByLabel(document, [
      { fieldId: companies[0]?.fieldId, label: 'Company', value: 'Acme Corp' },
      { fieldId: companies[1]?.fieldId, label: 'Company', value: 'Globex Inc' },
      { fieldId: starts[0]?.fieldId, label: 'Start Date', value: '2022-03-15' },
    ]);
    expect(outcomes.map((o) => o.status)).toEqual(['filled', 'filled', 'filled']);
    expect((document.getElementById('c1') as HTMLInputElement).value).toBe('Acme Corp');
    expect((document.getElementById('c2') as HTMLInputElement).value).toBe('Globex Inc');
    expect((document.getElementById('s1') as HTMLInputElement).value).toBe('2022-03');
  });

  it('fills <select multiple> with choices and verifies all chosen options are selected', () => {
    reset();
    const form = document.createElement('form');
    form.innerHTML = `
      <label for="langs">Spoken Languages</label>
      <select id="langs" name="languages" multiple>
        <option value="en">English</option>
        <option value="es">Spanish</option>
        <option value="de">German</option>
      </select>
    `;
    document.body.append(form);

    const fields = extractForm(document);
    expect(fields[0]?.widgetType).toBe('select');
    const [outcome] = fillByLabel(document, [
      { fieldId: fields[0]?.fieldId, label: 'Spoken Languages', value: 'English', choices: ['English', 'German'] },
    ]);
    expect(outcome?.status).toBe('filled');
    const sel = document.getElementById('langs') as HTMLSelectElement;
    expect(Array.from(sel.selectedOptions).map((o) => o.textContent)).toEqual(['English', 'German']);
  });

  it('recognizes dropzone-wrapped hidden file inputs and React async S3 upload clearing on change', () => {
    reset();
    const form = document.createElement('form');
    form.innerHTML = `
      <div class="field file-upload">
        <span id="cv_lbl">Resume/CV*</span>
        <button type="button">Attach</button>
        <div class="hidden-file-wrap">
          <input id="resume" type="file" hidden aria-labelledby="cv_lbl" accept=".pdf,.docx" />
        </div>
      </div>
    `;
    document.body.append(form);
    const input = document.getElementById('resume') as HTMLInputElement;
    const wrapper = form.querySelector('.file-upload') as HTMLElement;
    input.addEventListener('change', () => {
      // Simulate React dropzone immediately consuming the File and rendering an uploaded pill
      input.value = '';
      const pill = document.createElement('span');
      pill.textContent = 'Resume.docx';
      wrapper.append(pill);
    });

    expect(extractUploads(document)).toEqual([{ form: 0, resume: true }]);
    expect(
      attachSavedResume(document, 0, {
        filename: 'Resume.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        base64: btoa('PK\u0003\u0004'),
      }),
    ).toBe('attached');
  });

  it('reports granular resume failure reason codes and DOM exclusion stats', async () => {
    const { attachSavedResumeDetailed, collectFillableWithStats } = await import('./form');
    reset();
    document.body.innerHTML = `
      <form>
        <label for="first">First Name</label>
        <input id="first" type="text" />
        <input id="secret" type="hidden" value="x" />
        <button type="submit">Submit</button>
        <label for="cv">Resume</label>
        <input id="cv" type="file" accept=".pdf" />
      </form>
    `;
    const statsResult = collectFillableWithStats(document);
    expect(statsResult.stats.rawControls).toBe(4);
    expect(statsResult.stats.excluded.non_fillable_type).toBe(2);
    expect(statsResult.stats.excluded.submit_or_reset).toBe(1);

    expect(
      attachSavedResumeDetailed(document, 0, {
        filename: 'Resume.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        base64: btoa('PK\u0003\u0004'),
      }),
    ).toMatchObject({ status: 'incompatible', reasonCode: 'incompatible_file_type' });

    expect(
      attachSavedResumeDetailed(document, 0, {
        filename: 'Resume.pdf',
        mimeType: 'application/pdf',
        base64: '!!!invalid!!!',
      }),
    ).toMatchObject({ status: 'failed', reasonCode: 'invalid_document_data' });

    const cvInput = document.getElementById('cv') as HTMLInputElement;
    cvInput.addEventListener('change', () => {
      cvInput.setAttribute('aria-invalid', 'true');
    });
    expect(
      attachSavedResumeDetailed(document, 0, {
        filename: 'Resume.pdf',
        mimeType: 'application/pdf',
        base64: btoa('%PDF-1.4'),
      }),
    ).toMatchObject({ status: 'failed', reasonCode: 'portal_upload_rejected' });
  });

  it('verifies formatted phone read-back and excludes React-Select aria-hidden/dummy validator inputs', () => {
    document.body.innerHTML = `
      <form>
        <label for="phone">Phone*</label>
        <input id="phone" type="tel" required />
        <label for="country">Country*</label>
        <div class="select__control">
          <input id="country" role="combobox" aria-expanded="false" />
          <input class="required-dummy" tabindex="-1" aria-hidden="true" required />
        </div>
      </form>
    `;
    const phone = document.getElementById('phone') as HTMLInputElement;
    phone.addEventListener('change', () => {
      phone.value = '+1 415-555-0199';
    });

    const extracted = extractForm(document);
    expect(extracted.map((f) => f.label)).toEqual(['Phone*', 'Country*']);

    const outcomes = fillByLabel(document, [{ fieldId: extracted[0]?.fieldId, label: 'Phone*', value: '+1 415 555 0199' }]);
    expect(outcomes).toEqual([{ fieldId: extracted[0]?.fieldId, label: 'Phone*', status: 'filled', verifiedValue: '+1 415-555-0199' }]);
  });

  it('verifies async Greenhouse-style file upload after input unmounts and renders filename in outer .file-upload container', async () => {
    document.body.innerHTML = `
      <form>
        <div class="file-upload">
          <div class="file-upload__wrapper">
            <div class="button-container">
              <div class="secondary-button">
                <div>
                  <button type="button" class="btn">Attach</button>
                  <label for="resume">Resume/CV*</label>
                  <input id="resume" type="file" accept=".pdf,.docx" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </form>
    `;
    const input = document.getElementById('resume') as HTMLInputElement;
    const wrapper = document.querySelector('.file-upload__wrapper')!;
    input.addEventListener('change', () => {
      wrapper.innerHTML = '';
      setTimeout(() => {
        wrapper.innerHTML = '<span>Ada_Lovelace_Resume.pdf</span><button type="button" aria-label="Remove file"></button>';
      }, 120);
    });

    const { attachSavedResumeVerified } = await import('./form');
    const result = await attachSavedResumeVerified(document, 0, {
      filename: 'Ada_Lovelace_Resume.pdf',
      mimeType: 'application/pdf',
      base64: btoa('%PDF-1.4\n'),
    }, 1000);
    expect(result).toEqual({ status: 'attached' });
  });

  it('extracts human-readable labels for Lever custom select, checkbox, and radio cards instead of raw cards[UUID] names', () => {
    document.body.innerHTML = `
      <form id="application-form">
        <ul>
          <li class="application-question custom-question">
            <div>
              <div class="application-label full-width multiple-select">
                <div class="text">Language Skill(s) (Check all that apply)<span class="required">✱</span></div>
              </div>
              <div class="application-field full-width required-field">
                <ul data-qa="checkboxes">
                  <li><label><input type="checkbox" name="cards[a69a985a][field0]" value="English (ENG)" required><span>English (ENG)</span></label></li>
                  <li><label><input type="checkbox" name="cards[a69a985a][field0]" value="Hindi (HIN)" required><span>Hindi (HIN)</span></label></li>
                </ul>
              </div>
            </div>
          </li>
          <li class="application-question custom-question">
            <div>
              <div class="application-label full-width dropdown">
                <div class="text">Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.<span class="required">✱</span></div>
              </div>
              <div class="application-field full-width required-field">
                <div class="application-dropdown">
                  <select name="cards[3da58b41-acf5-40a1-945e-c7f047ef8050][field0]" required>
                    <option value="">Select...</option>
                    <option value="MIT">MIT</option>
                  </select>
                </div>
              </div>
            </div>
          </li>
          <li class="application-question custom-question">
            <div>
              <div class="application-label full-width dropdown">
                <div class="text">Please tell us how you heard about this opportunity.<span class="required">✱</span></div>
              </div>
              <div class="application-field full-width required-field">
                <div class="application-dropdown">
                  <select name="cards[a6197d84-549e-4a91-8bb0-6af972510013][field0]" required>
                    <option value="">Select...</option>
                    <option value="LinkedIn">LinkedIn</option>
                  </select>
                </div>
              </div>
            </div>
          </li>
          <li class="application-question custom-question">
            <div>
              <div class="application-label full-width multiple-choice">
                <div class="text">As part of our interview process, we may use AI notetakers to transcribe conversations for accuracy and efficiency. Your decision to opt in or out of this tooling will not impact your candidacy.<span class="required">✱</span></div>
              </div>
              <div class="application-field full-width required-field">
                <ul data-qa="multiple-choice">
                  <li><label><input type="radio" name="cards[73796cde][field0]" value="Yes, I consent" required><span>Yes, I consent</span></label></li>
                  <li><label><input type="radio" name="cards[73796cde][field0]" value="No, I do not consent" required><span>No, I do not consent</span></label></li>
                </ul>
              </div>
            </div>
          </li>
        </ul>
      </form>
    `;

    const fields = extractForm(document);
    expect(fields.map((f) => f.label)).toEqual([
      'Language Skill(s) (Check all that apply)✱',
      'Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.✱',
      'Please tell us how you heard about this opportunity.✱',
      'As part of our interview process, we may use AI notetakers to transcribe conversations for accuracy and efficiency. Your decision to opt in or out of this tooling will not impact your candidacy.✱',
    ]);
    expect(fields.some((f) => f.label.startsWith('cards['))).toBe(false);
  });

  it('ignores Ashby autofill-pane dropzones so extractUploads finds a single application resume input', () => {
    document.body.innerHTML = `
      <form>
        <div class="_autofillPane_1dcj3_450 ashby-application-form-autofill-pane">
          <div role="presentation" class="_root_xd2v0_1">
            <input type="file" accept=".pdf,.docx" tabindex="-1">
            <div>Autofill from resume<button type="button">Upload file</button></div>
          </div>
        </div>
        <label for="_systemfield_resume">Resume</label>
        <div role="presentation">
          <input type="file" id="_systemfield_resume" required accept=".pdf,.docx">
          <button type="button">Upload File</button>
        </div>
      </form>
    `;

    const uploads = extractUploads(document);
    expect(uploads.filter((u) => u.resume)).toEqual([{ form: 0, resume: true }]);
  });
});
