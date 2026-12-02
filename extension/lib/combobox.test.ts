import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as combobox from './combobox';
import { extractForm } from './form';

describe('ATS dropdown controls', () => {
  beforeEach(reset);

  it('opens, selects and verifies an ARIA button dropdown', async () => {
    document.body.innerHTML = `<form><label for="region">Region</label>
      <button id="region" type="button" role="combobox" aria-controls="regions" aria-expanded="false">Select...</button>
      <div role="listbox" id="regions" hidden><div role="option">India</div></div></form>`;
    const button = document.querySelector<HTMLButtonElement>('#region');
    const list = document.querySelector<HTMLElement>('#regions');
    if (!button || !list) throw new Error('Missing fixture elements');
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      list.hidden = false;
    });
    list.addEventListener('click', () => {
      button.textContent = 'India';
      button.setAttribute('aria-expanded', 'false');
      list.hidden = true;
    });
    expect(extractForm(document)[0]).toMatchObject({ label: 'Region', combo: true, value: '' });
    expect(await combobox.open(document, 'Region')).toEqual({ status: 'opened' });
    expect(combobox.options(document, 'Region').options).toEqual(['India']);
    expect(await combobox.select(document, 'Region', 'India')).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'Region', 'India').status).toBe('verified');
  });

  it('clears a temporary typeahead search when no offered option is selected', async () => {
    document.body.innerHTML = '<label for="city">Current location</label><input id="city" role="combobox" aria-expanded="false">';
    const input = document.querySelector<HTMLInputElement>('#city');
    if (!input) throw new Error('Missing #city input');
    input.addEventListener('input', () => {
      input.setAttribute('aria-expanded', String(Boolean(input.value)));
      document.querySelector('#result')?.remove();
      if (!input.value) return;
      input.setAttribute('aria-controls', 'result');
      document.body.insertAdjacentHTML('beforeend', '<div id="result" role="listbox"><div role="option">New Delhi</div></div>');
    });
    const label = 'Current location';
    expect(await combobox.runStep(document, { action: 'query', label, value: 'Delhi' })).toEqual({ status: 'queried' });
    expect(combobox.options(document, label).options).toEqual(['New Delhi']);
    expect(extractForm(document)[0]?.value).toBe('');
    await combobox.runStep(document, { action: 'clear', label, value: '' });
    expect(input.value).toBe('');
  });
});

function reset() {
  document.body.replaceChildren();
}

interface FixtureOptions {
  /**
   * What the widget displays once an option is committed, given the option's
   * text. Defaults to the option itself; a live phone-code widget commits
   * "+358" for the option "Åland Islands +358".
   */
  commitAs?: (option: string) => string;
  /** A widget that ignores dispatched events — the CDP-or-nothing case. */
  deaf?: boolean;
}

/**
 * A react-select-shaped widget, built to the two properties the live probe found
 * on Greenhouse's forms: its listbox does not exist until the control is
 * pressed, and it appears on a *later tick*, because React does not re-render
 * synchronously. A fixture that opened synchronously would let a primitive that
 * merely dispatches-and-reads pass.
 */
function reactSelect(labelText: string, options: string[], { commitAs = (o) => o, deaf = false }: FixtureOptions = {}) {
  const slug = `w${document.body.children.length}`;
  const label = document.createElement('label');
  label.setAttribute('for', slug);
  label.textContent = labelText;

  const control = document.createElement('div');
  control.className = 'select__control css-13cymwt-control';
  const placeholder = document.createElement('div');
  placeholder.className = 'css-1jqq78o-placeholder';
  placeholder.textContent = 'Select...';
  const input = document.createElement('input');
  input.id = slug;
  input.type = 'text';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  control.append(placeholder, input);
  document.body.append(label, control);

  const listboxId = `react-select-${slug}-listbox`;

  function commit(optionText: string) {
    document.getElementById(listboxId)?.remove();
    input.removeAttribute('aria-controls');
    input.setAttribute('aria-expanded', 'false');
    placeholder.remove();
    const chosen = control.querySelector('.css-1dimb5e-singleValue') ?? document.createElement('div');
    chosen.className = 'css-1dimb5e-singleValue';
    chosen.textContent = commitAs(optionText);
    control.prepend(chosen);
  }

  function openMenu() {
    if (document.getElementById(listboxId)) return;
    const listbox = document.createElement('div');
    listbox.id = listboxId;
    listbox.setAttribute('role', 'listbox');
    for (const text of options) {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = text;
      // react-select commits on the option's own press, again a tick later.
      option.addEventListener('mousedown', () => setTimeout(() => commit(text), 0));
      listbox.append(option);
    }
    // The menu is portalled to the body, which is why a widget's options must be
    // reached through its aria-controls rather than by looking inside it.
    document.body.append(listbox);
    input.setAttribute('aria-controls', listboxId);
    input.setAttribute('aria-expanded', 'true');
  }

  if (!deaf) control.addEventListener('mousedown', () => setTimeout(openMenu, 0));
  return { input, control };
}

describe('combobox.open', () => {
  beforeEach(reset);

  it('reveals the listbox of the widget carrying the label', async () => {
    const { input } = reactSelect('Country', ['Germany', 'Poland']);

    expect(await combobox.open(document, 'Country')).toEqual({ status: 'opened' });
    expect(input.getAttribute('aria-expanded')).toBe('true');
  });

  it('reports a widget that ignores the events it can dispatch', async () => {
    reactSelect('Country', ['Germany'], { deaf: true });

    expect(await combobox.open(document, 'Country')).toEqual({ status: 'did_not_open' });
  });

  it('reports not-found for a label that addresses no widget', async () => {
    reactSelect('Country', ['Germany']);

    expect(await combobox.open(document, 'Favourite colour')).toEqual({ status: 'not_found' });
  });

  it('opens the widget the label names, not its neighbour', async () => {
    const { input: country } = reactSelect('Country', ['Germany']);
    const { input: sponsorship } = reactSelect('Do you require sponsorship', ['Yes', 'No']);

    await combobox.open(document, 'Do you require sponsorship');

    expect(sponsorship.getAttribute('aria-expanded')).toBe('true');
    expect(country.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('combobox.options', () => {
  beforeEach(reset);

  it('returns the option texts an open widget offers', async () => {
    reactSelect('Country', ['Germany', 'Poland', 'Spain']);
    await combobox.open(document, 'Country');

    expect(combobox.options(document, 'Country')).toEqual({
      status: 'open',
      options: ['Germany', 'Poland', 'Spain'],
    });
  });

  it('reports a closed widget as closed rather than as offering nothing', () => {
    reactSelect('Country', ['Germany', 'Poland']);

    // The remedy differs from an open-but-empty widget's, so the two must not
    // collapse into the same answer.
    expect(combobox.options(document, 'Country')).toEqual({ status: 'not_open', options: [] });
  });

  it('distinguishes an open widget that offers nothing — the typeahead case', async () => {
    // Stripe's "Location (City)" opens and fetches its options over the network,
    // so it is open and empty. Out of scope, and it must say so.
    reactSelect('Location (City)', []);
    await combobox.open(document, 'Location (City)');

    expect(combobox.options(document, 'Location (City)')).toEqual({ status: 'open', options: [] });
  });

  it('reports not-found for an unknown label', () => {
    expect(combobox.options(document, 'Favourite colour')).toEqual({ status: 'not_found', options: [] });
  });

  it('trusts the widget over the mere presence of a listbox', () => {
    // A Downshift-style widget keeps its listbox in the DOM and hides it, saying
    // so with aria-expanded. Reading the list anyway would report options the
    // user cannot see for a widget nobody opened.
    const { input } = reactSelect('Country', ['Germany', 'Poland']);
    const listbox = document.createElement('div');
    listbox.id = 'persistent-listbox';
    listbox.setAttribute('role', 'listbox');
    listbox.style.display = 'none';
    for (const text of ['Germany', 'Poland']) {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = text;
      listbox.append(option);
    }
    document.body.append(listbox);
    input.setAttribute('aria-controls', 'persistent-listbox');

    expect(combobox.options(document, 'Country')).toEqual({ status: 'not_open', options: [] });
  });

  it('reads the listbox when aria-controls names several elements', async () => {
    // ARIA allows an id *list*, and getElementById on the whole string finds
    // nothing — which would silently report an open widget as offering nothing.
    const { input } = reactSelect('Country', ['Germany', 'Poland']);
    await combobox.open(document, 'Country');
    const status = document.createElement('div');
    status.id = 'live-status';
    document.body.append(status);
    input.setAttribute('aria-controls', `live-status ${input.getAttribute('aria-controls')}`);

    expect(combobox.options(document, 'Country')).toEqual({ status: 'open', options: ['Germany', 'Poland'] });
  });
});

describe('combobox.select', () => {
  beforeEach(reset);

  it('commits an offered option by acting on it, and the widget closes', async () => {
    const { input } = reactSelect('Country', ['Germany', 'Poland', 'Spain']);
    await combobox.open(document, 'Country');

    expect(await combobox.select(document, 'Country', 'Poland')).toEqual({ status: 'selected' });
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('refuses a value the widget does not offer, committing nothing', async () => {
    reactSelect('Do you require sponsorship', ['Yes', 'No']);
    await combobox.open(document, 'Do you require sponsorship');

    expect(await combobox.select(document, 'Do you require sponsorship', 'Norfolk Island')).toEqual({
      status: 'no_option',
    });
    expect(combobox.verify(document, 'Do you require sponsorship', 'Norfolk Island').committed).toBe('');
  });

  it('refuses to act on a widget that is not open', async () => {
    reactSelect('Country', ['Germany']);

    expect(await combobox.select(document, 'Country', 'Germany')).toEqual({ status: 'not_open' });
  });
});

describe('combobox.verify', () => {
  beforeEach(reset);

  it("reports the widget's committed value after a successful select", async () => {
    reactSelect('Country', ['Germany', 'Poland']);
    await combobox.open(document, 'Country');
    await combobox.select(document, 'Country', 'Poland');

    expect(combobox.verify(document, 'Country', 'Poland')).toEqual({ status: 'verified', committed: 'Poland' });
  });

  it('accepts a commit the widget displays in shortened form', async () => {
    // The live phone-code widget commits "+358" for "Åland Islands +358".
    // Comparing for equality would report every such fill as a failure.
    reactSelect('Phone country code', ['United States +1', 'Åland Islands +358'], {
      commitAs: (option) => option.slice(option.indexOf('+')),
    });
    await combobox.open(document, 'Phone country code');
    await combobox.select(document, 'Phone country code', 'Åland Islands +358');

    expect(combobox.verify(document, 'Phone country code', 'Åland Islands +358')).toEqual({
      status: 'verified',
      committed: '+358',
    });
  });

  it('reports a mismatch when the widget committed something else', async () => {
    // The spike's original failure: a question wanting "No" ends up holding
    // "Norfolk Island". Note that "No" is a substring of "Norfolk Island", so a
    // containment test in the wrong direction would call this a success.
    reactSelect('Are you authorized to work', ['Yes', 'No'], { commitAs: () => 'Norfolk Island' });
    await combobox.open(document, 'Are you authorized to work');
    await combobox.select(document, 'Are you authorized to work', 'No');

    expect(combobox.verify(document, 'Are you authorized to work', 'No')).toEqual({
      status: 'mismatch',
      committed: 'Norfolk Island',
    });
  });

  it.each([
    ['Nigeria', 'Niger', ['Niger', 'Nigeria']],
    ['Papua New Guinea', 'Guinea', ['Guinea', 'Papua New Guinea']],
    ['South Sudan', 'Sudan', ['Sudan', 'South Sudan']],
    ['Not applicable', 'No', ['No', 'Not applicable']],
    ['Norway', 'No', ['No', 'Norway']],
  ])('reports a mismatch when %s was wanted but the shorter option %s was committed', async (wanted, got, opts) => {
    reactSelect('Country', opts, { commitAs: () => got });
    await combobox.open(document, 'Country');
    await combobox.select(document, 'Country', wanted);

    expect(combobox.verify(document, 'Country', wanted).status).toBe('mismatch');
  });

  it('reports an untouched widget as holding nothing, not as verified', () => {
    reactSelect('Country', ['Germany']);

    expect(combobox.verify(document, 'Country', 'Germany')).toEqual({ status: 'empty', committed: '' });
  });

  it('reports not-found for an unknown label', () => {
    expect(combobox.verify(document, 'Favourite colour', 'blue')).toEqual({ status: 'not_found', committed: '' });
  });
});

let committedCount = 0;

/**
 * A widget already holding committed values, with no listbox of its own.
 * `declareAs` picks which attribute marks it a combobox — `isComboWidget`
 * accepts several, and anything reading widgets must accept the same set.
 */
function committedWidget(
  labelText: string,
  values: string[],
  { declareAs = 'role', parent = document.body }: { declareAs?: 'role' | 'aria-haspopup'; parent?: Element } = {},
) {
  const slug = `c${committedCount++}`;
  const label = document.createElement('label');
  label.setAttribute('for', slug);
  label.textContent = labelText;

  const control = document.createElement('div');
  control.className = 'select__control';
  for (const value of values) {
    const shown = document.createElement('div');
    shown.className = values.length > 1 ? 'css-1p3m7a8-multiValue' : 'css-1dimb5e-singleValue';
    shown.textContent = value;
    control.append(shown);
  }
  const input = document.createElement('input');
  input.id = slug;
  if (declareAs === 'role') input.setAttribute('role', 'combobox');
  else input.setAttribute('aria-haspopup', 'listbox');
  control.append(input);

  const wrap = document.createElement('div');
  wrap.append(label, control);
  parent.append(wrap);
  return { input, control };
}

describe('combobox.verify cannot claim a write that did not happen', () => {
  beforeEach(reset);

  it("never reports a neighbour's value, however that neighbour declares itself", () => {
    // Two widgets in one row. The neighbour says it is a combobox with
    // aria-haspopup rather than role, so a guard counting only [role=combobox]
    // would walk straight past it and read its "Germany".
    const row = document.createElement('div');
    row.className = 'form-row';
    document.body.append(row);
    const { control: mine } = committedWidget('Country of residence', [], { parent: row });
    committedWidget('Country of citizenship', ['Germany'], { declareAs: 'aria-haspopup', parent: row });

    expect(mine.textContent).toBe('');
    expect(combobox.verify(document, 'Country of residence', 'Germany')).toEqual({
      status: 'empty',
      committed: '',
    });
  });

  it('refuses a label that addresses more than one widget', () => {
    // A repeated education row: Greenhouse asks School/Degree/Discipline once
    // per row, so the label alone cannot say which row is meant. Answering for
    // the first would report row 1's value as row 2's.
    committedWidget('School', ['MIT']);
    committedWidget('School', []);

    expect(combobox.verify(document, 'School', 'MIT')).toEqual({ status: 'ambiguous', committed: '' });
    expect(combobox.options(document, 'School')).toEqual({ status: 'ambiguous', options: [] });
  });

  it('addresses one of two identically labelled widgets by fieldId', () => {
    const first = committedWidget('School', ['MIT']);
    const second = committedWidget('School', []);
    const fields = extractForm(document).filter((field) => field.label === 'School');
    expect(fields).toHaveLength(2);
    const secondId = fields.find((field) => field.fieldId?.endsWith(second.input.id))?.fieldId;
    expect(secondId).toBeTruthy();

    expect(combobox.verify(document, 'School', 'MIT').status).toBe('ambiguous');
    expect(combobox.verify(document, 'School', 'MIT', undefined, undefined, secondId)).toEqual({
      status: 'empty',
      committed: '',
    });
    expect(combobox.verify(document, 'School', 'MIT', undefined, undefined, fields[0]?.fieldId).status).toBe('verified');
    expect(first.input.id).not.toBe(second.input.id);
  });

  it('accepts a pick that is one of several committed values', () => {
    // A multi-select widget renders one chip per choice. Reading only the first
    // would report a correct second pick as a mismatch.
    committedWidget('Which countries?', ['Germany', 'Poland']);

    expect(combobox.verify(document, 'Which countries?', 'Poland')).toEqual({
      status: 'verified',
      committed: 'Germany, Poland',
    });
  });
});

describe('combobox.open trusts the widget wherever it states itself', () => {
  beforeEach(reset);

  it('reads aria-expanded from the wrapper that carries it', async () => {
    // ARIA 1.1 puts role=combobox and aria-expanded on a wrapper, not the input,
    // and the listbox stays in the DOM hidden with visibility/opacity rather
    // than display:none.
    const label = document.createElement('label');
    label.setAttribute('for', 'd');
    label.textContent = 'Country';
    const input = document.createElement('input');
    input.id = 'd';
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', 'lb');
    const wrapper = document.createElement('div');
    wrapper.setAttribute('role', 'combobox');
    wrapper.setAttribute('aria-expanded', 'false');
    wrapper.append(input);
    const listbox = document.createElement('div');
    listbox.id = 'lb';
    listbox.setAttribute('role', 'listbox');
    listbox.style.visibility = 'hidden';
    for (const t of ['Germany', 'Poland']) {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = t;
      listbox.append(option);
    }
    document.body.append(label, wrapper, listbox);

    expect(combobox.options(document, 'Country')).toEqual({ status: 'not_open', options: [] });
  });
});

describe('combobox.select does not claim a commit it cannot see', () => {
  beforeEach(reset);

  it('reports a widget that stayed open and committed nothing', async () => {
    const label = document.createElement('label');
    label.setAttribute('for', 'g');
    label.textContent = 'Country';
    const input = document.createElement('input');
    input.id = 'g';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'glb');
    const control = document.createElement('div');
    control.className = 'select__control';
    control.append(input);
    const listbox = document.createElement('div');
    listbox.id = 'glb';
    listbox.setAttribute('role', 'listbox');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = 'Germany';
    listbox.append(option);
    // Nothing listens: a widget that would need trusted input.
    document.body.append(label, control, listbox);

    expect(await combobox.select(document, 'Country', 'Germany')).toEqual({ status: 'did_not_commit' });
  });
});

describe('combobox.runStep', () => {
  beforeEach(reset);

  it('adds a selection only when the current multi-select answers match the expected prior choices', async () => {
    document.body.innerHTML = `
      <button type="button" role="combobox" aria-label="Race" aria-controls="race-list" aria-expanded="true">Select</button>
      <div role="listbox" id="race-list" aria-multiselectable="true">
        <div role="option" aria-selected="false">Asian</div><div role="option" aria-selected="false">White</div>
      </div>`;
    for (const option of document.querySelectorAll('[role="option"]')) {
      option.addEventListener('click', () => option.setAttribute('aria-selected', 'true'));
    }
    expect(combobox.options(document, 'Race').multiple).toBe(true);
    expect(await combobox.select(document, 'Race', 'Asian', undefined, true)).toEqual({ status: 'selected' });
    expect(await combobox.select(document, 'Race', 'White', undefined, false, ['Other'])).toEqual({ status: 'did_not_commit' });
    expect(await combobox.select(document, 'Race', 'White', undefined, false, ['Asian'])).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'Race', 'White', undefined, true)).toEqual({ status: 'verified', committed: 'Asian, White' });
  });

  it.each(['div', 'span', 'button'])('drives a %s listbox trigger without submitting the surrounding form', async (tag) => {
    document.body.innerHTML = `<form>
      <${tag} aria-label="Country" aria-haspopup="listbox" aria-controls="country-list" aria-expanded="false">Select...</${tag}>
      <div id="country-list" role="listbox"><div role="option">Germany</div></div>
    </form>`;
    const trigger = document.querySelector<HTMLElement>('[aria-haspopup]');
    const option = document.querySelector('[role="option"]');
    if (!trigger || !option) throw new Error('Missing listbox fixture elements');
    const submit = vi.fn();
    document.querySelector('form')?.addEventListener('submit', submit);
    trigger.addEventListener('click', () => trigger.setAttribute('aria-expanded', 'true'));
    option.addEventListener('click', () => {
      trigger.textContent = 'Germany';
      trigger.setAttribute('aria-expanded', 'false');
    });
    expect(await combobox.open(document, 'Country', 0)).toEqual({ status: 'opened' });
    expect(await combobox.select(document, 'Country', 'Germany', 0)).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'Country', 'Germany', 0)).toEqual({ status: 'verified', committed: 'Germany' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('drives a widget end to end through the four steps', async () => {
    reactSelect('Are you authorized to work', ['Yes', 'No']);
    const step = (action: 'open' | 'options' | 'select' | 'verify', value = '') =>
      combobox.runStep(document, { action, label: 'Are you authorized to work', value });

    expect(await step('open')).toEqual({ status: 'opened' });
    expect(await step('options')).toEqual({ status: 'open', options: ['Yes', 'No'] });
    expect(await step('select', 'No')).toEqual({ status: 'selected' });
    expect(await step('verify', 'No')).toEqual({ status: 'verified', committed: 'No' });
  });

  it('reports not-found from a frame that does not hold the widget', async () => {
    expect(await combobox.runStep(document, { action: 'open', label: 'Country', value: '' })).toEqual({
      status: 'not_found',
    });
  });

  it('waits via MutationObserver up to 2s for async typeahead options and ignores loading placeholders', async () => {
    document.body.innerHTML = `
      <label for="work-loc">Which country do you intend to work from?</label>
      <input id="work-loc" role="combobox" aria-expanded="false" aria-controls="loc-list" />
      <div id="loc-list" role="listbox"></div>`;
    const input = document.getElementById('work-loc') as HTMLInputElement;
    const listbox = document.getElementById('loc-list') as HTMLElement;
    input.addEventListener('input', () => {
      input.setAttribute('aria-expanded', 'true');
      listbox.innerHTML = '<div role="option">Loading...</div>';
      setTimeout(() => {
        listbox.innerHTML = '<div role="option">Austin, United States</div>';
      }, 1150);
    });

    const reply = await combobox.runStep(document, { action: 'query', label: 'Which country do you intend to work from?', value: 'Austin, United States' });
    expect(reply).toEqual({ status: 'queried' });
    expect(combobox.options(document, 'Which country do you intend to work from?').options).toEqual(['Austin, United States']);
  });

  it('opens closed typeahead widgets, dispatches keyup, and ignores location-rejection placeholders', async () => {
    document.body.innerHTML = `
      <label for="work-loc">Work location</label>
      <input id="work-loc" role="combobox" aria-expanded="false" aria-controls="loc-list" />
      <div id="loc-list" role="listbox"></div>`;
    const input = document.getElementById('work-loc') as HTMLInputElement;
    const listbox = document.getElementById('loc-list') as HTMLElement;
    const events: string[] = [];
    input.addEventListener('click', () => {
      events.push('click');
      input.setAttribute('aria-expanded', 'true');
    });
    input.addEventListener('keyup', () => {
      events.push('keyup');
      listbox.innerHTML = '<div role="option">No matching locations found</div>';
      setTimeout(() => {
        listbox.innerHTML = '<div role="option">Toronto, Canada</div>';
      }, 30);
    });

    const reply = await combobox.runStep(document, { action: 'query', label: 'Work location', value: 'Toronto' });
    expect(reply).toEqual({ status: 'queried' });
    expect(events).toEqual(['click', 'keyup']);
    expect(combobox.options(document, 'Work location').options).toEqual(['Toronto, Canada']);
  });

  it('disconnects MutationObserver and resolves cleanly when async query times out at 2000ms', async () => {
    vi.useFakeTimers();
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect');
    try {
      document.body.innerHTML = `
        <label for="slow-loc">Work country</label>
        <input id="slow-loc" role="combobox" aria-expanded="false" aria-controls="slow-list" />
        <div id="slow-list" role="listbox"></div>`;
      const input = document.getElementById('slow-loc') as HTMLInputElement;
      const listbox = document.getElementById('slow-list') as HTMLElement;
      input.addEventListener('input', () => {
        input.setAttribute('aria-expanded', 'true');
        listbox.innerHTML = '<div role="option">Loading…</div>';
      });

      const pending = combobox.runStep(document, { action: 'query', label: 'Work country', value: 'Japan' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(await pending).toEqual({ status: 'queried' });
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
    } finally {
      disconnectSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

/** An input stating `aria-expanded`, with its listbox left in the DOM and visible. */
function stubbornListbox(expanded: 'input' | 'wrapper', optionTexts: string[] = ['Germany']) {
  const label = document.createElement('label');
  label.setAttribute('for', 's');
  label.textContent = 'Country';
  const input = document.createElement('input');
  input.id = 's';
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'lb');
  const wrapper = document.createElement('div');
  wrapper.setAttribute('role', 'combobox');
  wrapper.append(input);
  (expanded === 'input' ? input : wrapper).setAttribute('aria-expanded', 'false');
  const listbox = document.createElement('div');
  listbox.id = 'lb';
  listbox.setAttribute('role', 'listbox');
  for (const t of optionTexts) {
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = t;
    listbox.append(option);
  }
  document.body.append(label, wrapper, listbox);
  return { input, wrapper, listbox };
}

describe('combobox trusts a stated aria-expanded over a visible listbox', () => {
  beforeEach(reset);

  it.each(['input', 'wrapper'] as const)('treats aria-expanded=false on the %s as closed', async (where) => {
    stubbornListbox(where);

    expect(combobox.options(document, 'Country')).toEqual({ status: 'not_open', options: [] });
    expect(await combobox.select(document, 'Country', 'Germany')).toEqual({ status: 'not_open' });
  });
});

describe('combobox does not offer options the user cannot see', () => {
  beforeEach(reset);

  function openWithHiddenOptions() {
    const { input, listbox } = stubbornListbox('input', ['Visible']);
    input.setAttribute('aria-expanded', 'true');
    const shell = document.createElement('div');
    shell.hidden = true;
    const inHidden = document.createElement('div');
    inHidden.setAttribute('role', 'option');
    inHidden.textContent = 'InHidden';
    shell.append(inHidden);
    const faded = document.createElement('div');
    faded.setAttribute('role', 'option');
    faded.style.opacity = '0';
    faded.textContent = 'Faded';
    listbox.append(shell, faded);
  }

  it('leaves out options under [hidden] or with opacity 0', () => {
    openWithHiddenOptions();

    expect(combobox.options(document, 'Country')).toEqual({ status: 'open', options: ['Visible'] });
  });

  it.each(['InHidden', 'Faded'])('answers no_option when asked to select %s', async (value) => {
    openWithHiddenOptions();

    expect(await combobox.select(document, 'Country', value)).toEqual({ status: 'no_option' });
  });

  it('opens modern React-Select controls via focus/ArrowDown and reads sibling menu listboxes without aria-controls', async () => {
    reset();
    document.body.innerHTML = `
      <form>
        <label for="country">Country*</label>
        <div class="select__container">
          <div class="select__control">
            <input id="country" role="combobox" aria-expanded="false" />
          </div>
          <div class="select__menu" hidden>
            <div role="listbox">
              <div role="option">United States</div>
              <div role="option">Canada</div>
            </div>
          </div>
        </div>
      </form>
    `;
    const input = document.getElementById('country') as HTMLInputElement;
    const menu = document.querySelector<HTMLElement>('.select__menu');
    const opts = Array.from(document.querySelectorAll('[role="option"]'));
    let focused = false;
    input.addEventListener('focus', () => { focused = true; });
    input.addEventListener('keydown', (ev) => {
      if (focused && ev.key === 'ArrowDown' && menu) {
        input.setAttribute('aria-expanded', 'true');
        menu.hidden = false;
      }
    });
    for (const opt of opts) {
      opt.addEventListener('mousedown', () => {
        if (menu) menu.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        const chip = document.createElement('div');
        chip.className = 'select__single-value';
        chip.textContent = opt.textContent;
        input.parentElement?.prepend(chip);
      });
    }

    expect(await combobox.open(document, 'Country*')).toEqual({ status: 'opened' });
    expect(combobox.options(document, 'Country*').options).toEqual(['United States', 'Canada']);
    expect(await combobox.select(document, 'Country*', 'United States')).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'Country*', 'United States').status).toBe('verified');
  });

  it('reads expanded portal listboxes on document.body without stealing them for closed widgets, and allows retry queries on extension-owned inputs', async () => {
    reset();
    document.body.innerHTML = `
      <form>
        <label for="city">Location (City)*</label>
        <input id="city" role="combobox" aria-expanded="false" />
        <label for="other">Department</label>
        <input id="other" role="combobox" aria-expanded="false" />
      </form>
      <div class="portal-menu" role="listbox">
        <div role="option">Austin, TX, United States</div>
      </div>
    `;
    const cityInput = document.getElementById('city') as HTMLInputElement;
    expect(combobox.options(document, 'Department')).toEqual({ status: 'not_open', options: [] });

    cityInput.addEventListener('input', () => {
      cityInput.setAttribute('aria-expanded', 'true');
      const listbox = document.querySelector<HTMLElement>('.portal-menu')!;
      listbox.innerHTML = cityInput.value === 'Austin'
        ? '<div role="option">Austin, TX, United States</div>'
        : '';
    });

    expect(await combobox.runStep(document, { action: 'query', label: 'Location (City)*', value: 'Austin, TX' })).toEqual({ status: 'queried' });
    expect(combobox.options(document, 'Location (City)*')).toEqual({ status: 'open', options: [] });
    // Second query must replace the extension-owned query ("Austin, TX" -> "Austin") without failing as not_searchable.
    expect(await combobox.runStep(document, { action: 'query', label: 'Location (City)*', value: 'Austin' })).toEqual({ status: 'queried' });
    expect(combobox.options(document, 'Location (City)*')).toEqual({ status: 'open', options: ['Austin, TX, United States'] });
  });

  it('searches nested popup inputs on button-triggered dropdowns while protecting manual typing', async () => {
    reset();
    document.body.innerHTML = `
      <form>
        <label for="uni-btn">University</label>
        <button id="uni-btn" type="button" role="combobox" aria-controls="uni-popup" aria-expanded="false">Select university</button>
        <div id="uni-popup" role="dialog" hidden>
          <input id="uni-search" type="search" placeholder="Search university" />
          <div role="listbox"></div>
        </div>
      </form>
    `;
    const btn = document.getElementById('uni-btn') as HTMLButtonElement;
    const popup = document.getElementById('uni-popup') as HTMLElement;
    const search = document.getElementById('uni-search') as HTMLInputElement;
    const list = popup.querySelector('[role="listbox"]') as HTMLElement;
    btn.addEventListener('click', () => {
      btn.setAttribute('aria-expanded', 'true');
      popup.hidden = false;
    });
    search.addEventListener('input', () => {
      list.innerHTML = /stanford/i.test(search.value)
        ? '<div role="option">Stanford University</div>'
        : '';
      list.querySelector('[role="option"]')?.addEventListener('click', () => {
        btn.textContent = 'Stanford University';
        btn.setAttribute('aria-expanded', 'false');
        popup.hidden = true;
      });
    });

    expect(await combobox.runStep(document, { action: 'query', label: 'University', value: 'Stanford' })).toEqual({ status: 'queried' });
    expect(combobox.options(document, 'University')).toEqual({ status: 'open', options: ['Stanford University'] });
    expect(await combobox.runStep(document, { action: 'select', label: 'University', value: 'Stanford University' })).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'University', 'Stanford University').status).toBe('verified');

    // Manual text inside another button-triggered popup must NOT be overwritten or cleared.
    search.value = 'Manual user filter';
    btn.textContent = 'Select university';
    expect(await combobox.runStep(document, { action: 'query', label: 'University', value: 'MIT' })).toEqual({ status: 'not_searchable' });
    await combobox.runStep(document, { action: 'clear', label: 'University', value: '' });
    expect(search.value).toBe('Manual user filter');
  });

  it('resolves Shadow DOM triggers whose listbox portal mounts on document.body and traverses 3-level hierarchies', async () => {
    reset();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <label for="src-trigger">How did you hear about this job?</label>
      <button id="src-trigger" type="button" role="combobox" aria-controls="ext-src-listbox" aria-expanded="false">Select...</button>
    `;
    const trigger = shadow.getElementById('src-trigger') as HTMLButtonElement;
    const portal = document.createElement('div');
    portal.id = 'ext-src-listbox';
    portal.setAttribute('role', 'listbox');
    portal.hidden = true;
    document.body.appendChild(portal);

    const renderLevel = (items: string[], onPick: (item: string) => void) => {
      portal.innerHTML = '';
      for (const item of items) {
        const opt = document.createElement('div');
        opt.setAttribute('role', 'option');
        opt.textContent = item;
        opt.addEventListener('click', () => onPick(item));
        portal.appendChild(opt);
      }
    };
    trigger.addEventListener('click', () => {
      trigger.setAttribute('aria-expanded', 'true');
      portal.hidden = false;
      renderLevel(['Job Boards', 'Referral'], () => {
        renderLevel(['LinkedIn', 'Indeed'], () => {
          renderLevel(['LinkedIn Feed', 'LinkedIn Jobs'], (leaf) => {
            trigger.textContent = leaf;
            trigger.setAttribute('aria-expanded', 'false');
            portal.hidden = true;
          });
        });
      });
    });

    expect(await combobox.open(document, 'How did you hear about this job?')).toEqual({ status: 'opened' });
    const l1 = await combobox.select(document, 'How did you hear about this job?', 'Job Boards');
    expect(l1).toEqual({ status: 'submenu_opened', options: ['LinkedIn', 'Indeed'] });
    const l2 = await combobox.select(document, 'How did you hear about this job?', 'LinkedIn');
    expect(l2).toEqual({ status: 'submenu_opened', options: ['LinkedIn Feed', 'LinkedIn Jobs'] });
    const l3 = await combobox.select(document, 'How did you hear about this job?', 'LinkedIn Jobs');
    expect(l3).toEqual({ status: 'selected' });
    expect(combobox.verify(document, 'How did you hear about this job?', 'LinkedIn Jobs').status).toBe('verified');
  });
});
