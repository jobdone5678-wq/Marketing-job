import { describe, it, expect } from 'vitest';
import {
  formatAuthorizedCountries,
  matchChoice,
  matchFieldKey,
  offeredChoice,
  parseChoiceAssertion,
  workAuthorizationCountry,
} from './fieldKeys';

describe('matchFieldKey', () => {
  it('maps common labels to canonical profile keys', () => {
    expect(matchFieldKey('Name')).toBe('fullName');
    expect(matchFieldKey('Name *')).toBe('fullName');
    expect(matchFieldKey('Name (required)')).toBe('fullName');
    expect(matchFieldKey('Legal Full Name')).toBe('legalName');
    expect(matchFieldKey('Name of employer')).toBeNull();
    expect(matchFieldKey('First Name')).toBe('firstName');
    expect(matchFieldKey('Legal First Name')).toBe('legalFirstName');
    expect(matchFieldKey('Preferred First Name')).toBe('preferredFirstName');
    expect(matchFieldKey('Preferred Name')).toBe('preferredName');
    expect(matchFieldKey('Legal Last Name *')).toBe('legalLastName');
    expect(matchFieldKey('E-mail Address')).toBe('email');
    expect(matchFieldKey('LinkedIn URL')).toBe('linkedin');
  });

  it('maps "mobile phone"/"cell phone" variants to the phone key', () => {
    // Keka (and others) label the phone field "Mobile Phone". "mobile" opens the
    // label but its strict suffix list (number/no/nummer) rejects a trailing
    // "phone", so these fell through to the AI planner and the required field was
    // left unfilled. "Phone" and "Mobile Number" already matched.
    expect(matchFieldKey('Phone')).toBe('phone');
    expect(matchFieldKey('Mobile Number')).toBe('phone');
    expect(matchFieldKey('Mobile Phone')).toBe('phone');
    expect(matchFieldKey('Mobile Phone *')).toBe('phone');
    expect(matchFieldKey('Cell Phone')).toBe('phone');
    expect(matchFieldKey('Mobile Phone Number')).toBe('phone');
    // Must not over-claim: these are not phone fields.
    expect(matchFieldKey('Mobile app experience')).toBeNull();
    expect(matchFieldKey('Cellular biology coursework')).toBeNull();
  });

  it('maps German labels to canonical profile keys', () => {
    expect(matchFieldKey('Vorname')).toBe('firstName');
    expect(matchFieldKey('Vorname (erforderlich)')).toBe('firstName');
    expect(matchFieldKey('Nachname *')).toBe('lastName');
    expect(matchFieldKey('E-Mail-Adresse')).toBe('email');
    expect(matchFieldKey('Telefonnummer *')).toBe('phone');
    expect(matchFieldKey('PLZ')).toBe('postalCode');
    expect(matchFieldKey('Wohnort')).toBe('city');
    expect(matchFieldKey('Gehaltsvorstellung (brutto/Jahr)')).toBe('desiredSalary');
    expect(matchFieldKey('Kündigungsfrist')).toBe('noticePeriod');
  });

  it('does not let a German word claim a longer German word', () => {
    expect(matchFieldKey('Ortsteil')).toBeNull();
    expect(matchFieldKey('Landkreis')).toBeNull();
  });

  it('does not let a German word mid-sentence claim a key', () => {
    expect(matchFieldKey('In welchem Land haben Sie studiert?')).toBeNull();
  });

  it('returns null for an unknown label', () => {
    expect(matchFieldKey('Favourite colour')).toBeNull();
  });

  it('still reads a label an ATS has decorated', () => {
    // Greenhouse suffixes each label with a hash of its own.
    expect(matchFieldKey('First Name\n    (required)\n  \n  e85441b6')).toBe('firstName');
    expect(matchFieldKey('LinkedIn Profile 947f0cc4')).toBe('linkedin');
  });

  it('does not let a word buried in a question claim a profile key', () => {
    // Live on Roku. "country" appears mid-sentence in a Yes/No question; taking
    // it would put the user's country into a radio group.
    expect(
      matchFieldKey('Are you authorized to lawfully work for Roku in the country to which you are applying?'),
    ).toBeNull();
    expect(matchFieldKey('Which city office would your manager be based in?')).toBeNull();
  });

  it('does not match a longer word that merely starts the same way', () => {
    expect(matchFieldKey('Citywide preference')).toBeNull();
  });

  it('maps screening-answer questions to their canonical keys', () => {
    expect(matchFieldKey('Which countries are you authorized to work in?')).toBe('authorizedCountries');
    expect(matchFieldKey('Will you now or in the future require sponsorship to work in this country?')).toBe(
      'visaSponsorshipNeeded',
    );
    expect(matchFieldKey('Desired salary')).toBe('desiredSalary');
    expect(matchFieldKey('What is your notice period?')).toBe('noticePeriod');
    expect(matchFieldKey('Are you willing to relocate?')).toBe('willingToRelocate');
    expect(matchFieldKey('Are you at least 18 years of age?')).toBe('age18OrOlder');
    expect(matchFieldKey('Are you 18 years or older?')).toBe('age18OrOlder');
    expect(matchFieldKey('Are you 18 years or older and licensed to drive?')).toBeNull();
  });

  it('leaves a plain work-authorization Yes/No question unmatched', () => {
    // That question has no boolean field in the profile — only a list of
    // authorized countries — so answering it would put the wrong shape of
    // value into a Yes/No control. See the Roku case above.
    expect(matchFieldKey('Are you authorized to work in this country?')).toBeNull();
  });
});

describe('formatAuthorizedCountries', () => {
  it('turns ISO codes into the country names a checkbox group carries as options', () => {
    expect(formatAuthorizedCountries('US, DE')).toBe('United States, Germany');
  });

  it('is empty for an empty value, rather than an empty-string entry', () => {
    expect(formatAuthorizedCountries('')).toBe('');
  });
});

describe('matchFieldKey with a preamble', () => {
  it('finds a long synonym anywhere in the label', () => {
    expect(
      matchFieldKey('Para contratação na modalidade Contractor (PJ), informe: Qual a sua pretensão salarial mensal?'),
    ).toBe('desiredSalary');
    expect(matchFieldKey('Please tell us: what is your notice period?')).toBe('noticePeriod');
  });

  it('does not read a currency question as the salary', () => {
    expect(matchFieldKey('In which currency are your salary expectations?')).toBeNull();
  });

  it('keeps a salary question that names the currency to answer in', () => {
    expect(matchFieldKey('For this position, what are your salary expectations in your local currency?')).toBe(
      'desiredSalary',
    );
  });

  it('does not read a question that only mentions the salary as asking for it', () => {
    expect(
      matchFieldKey('For this position, explain how your salary expectations change with the local currency'),
    ).toBeNull();
  });

  it('does not take a short synonym from the middle of a question', () => {
    expect(matchFieldKey('Which city would you prefer to work from?')).toBeNull();
    expect(matchFieldKey('Do you have a LinkedIn contact at our company?')).toBeNull();
  });

  it('keeps a long city synonym to the label start: a duration question is not the city', () => {
    expect(matchFieldKey('How long have you lived at your current location?')).toBeNull();
    expect(matchFieldKey('Current location duration')).toBeNull();
    expect(matchFieldKey('Current location')).toBeNull();
    expect(matchFieldKey('Current location', { placeholder: 'Enter city' })).toBe('city');
    expect(matchFieldKey('Current location', { helperText: 'Please list your city and country.' })).toBe('location');
    expect(matchFieldKey('Current location', { widgetType: 'select', options: ['United States', 'Canada', 'Germany'] })).toBe('country');
    expect(matchFieldKey('Current location', { widgetType: 'select', options: ['AL', 'CA', 'TX'] })).toBe('state');
    expect(matchFieldKey('Current location', { widgetType: 'select', options: ['Remote', 'Hybrid', 'On-site'] })).toBeNull();
    expect(matchFieldKey('Current location', { widgetType: 'radio', helperText: 'City' })).toBeNull();
  });

  it('rejects ambiguous prefix matches for phone country code, pronunciation, citizenship, and country-specific sponsorship', () => {
    expect(matchFieldKey('Phone country code')).toBeNull();
    expect(matchFieldKey('Phone number *')).toBe('phone');
    expect(matchFieldKey('First name pronunciation')).toBeNull();
    expect(matchFieldKey('Country of citizenship')).toBeNull();
    expect(matchFieldKey('Will you now or in the future require sponsorship to work in Canada?')).toBeNull();
    expect(matchFieldKey('Do you require UK Skilled Worker visa sponsorship?')).toBeNull();
  });

  it('preserves trailing assertions on leading Yes/No options and extracts clean work auth countries', () => {
    expect(parseChoiceAssertion('Yes')).toEqual({ choice: true });
    expect(parseChoiceAssertion('Yes, I am a US citizen')).toEqual({
      choice: true,
      trailingAssertion: 'I am a US citizen',
    });
    expect(matchChoice('Yes', 'Yes, I am a US citizen', 'Are you authorized to work?')).toBe(false);
    expect(offeredChoice('Yes', ['Yes, I am a US citizen', 'No'], 'Are you authorized to work?')).toBeUndefined();
    expect(matchChoice('Yes, I am a US citizen', 'Yes, I am a US citizen', 'Are you authorized to work?')).toBe(true);

    expect(workAuthorizationCountry('Are you legally authorized to work in Canada for any employer?')).toBe('Canada');
    expect(workAuthorizationCountry('Are you authorized to work in the United Kingdom today?')).toBe('United Kingdom');
    expect(workAuthorizationCountry('Are you legally authorized to work in the United States without sponsorship?')).toBeUndefined();
    expect(workAuthorizationCountry('Are you authorized to work in this country?')).toBeUndefined();
  });

  it('keeps word boundaries for long synonyms', () => {
    expect(matchFieldKey('Is the notice periodicity of our reviews fine?')).toBeNull();
  });

  it('maps intended work country questions and matches ISO country codes', () => {
    expect(matchFieldKey('Which country do you intend to work from?')).toBe('intendedWorkCountry');
    expect(matchFieldKey('Country of residence *')).toBe('country');
  });

  it('matches Location (City)* typeahead options against City, State without colliding across states', () => {
    expect(
      offeredChoice('Austin, TX', ['Austin, TX, United States', 'Austin, MN, United States'], 'Location (City)*'),
    ).toBe('Austin, TX, United States');
    expect(
      offeredChoice('Austin, TX', ['Austin, Texas, United States', 'Dallas, Texas, United States'], 'Location (City)*'),
    ).toBe('Austin, Texas, United States');
  });

  it('matches Degree* tiers and School* campus suffixes without elevating degrees', () => {
    expect(
      offeredChoice(
        'Bachelor of Technology in Computer Science and Engineering',
        ["Associate's Degree", "Bachelor's Degree", "Master's Degree"],
        'Degree*',
      ),
    ).toBe("Bachelor's Degree");
    expect(
      offeredChoice(
        'Bachelor of Technology',
        ["Associate's Degree", "Master's Degree"],
        'Degree*',
      ),
    ).toBeUndefined();
    expect(
      offeredChoice(
        'Jawaharlal Nehru Technological University',
        ['Jawaharlal Nehru Technological University, Hyderabad', 'Stanford University'],
        'School*',
      ),
    ).toBe('Jawaharlal Nehru Technological University, Hyderabad');
  });

  it('matches dial-code country options without parentheses and state abbreviations semantically', () => {
    expect(matchFieldKey('Which U.S. State or Canadian Province do you reside in?*')).toBe('state');
    expect(matchFieldKey('Which country do you currently reside in?')).toBe('country');
    expect(matchFieldKey('Are you legally authorized to work in the United States?')).toBeNull();
    expect(
      offeredChoice('United States', ['United States +1', 'Afghanistan +93', 'United Kingdom +44'], 'Country*'),
    ).toBe('United States +1');
    expect(
      offeredChoice(
        'TX',
        ['Alabama', 'California', 'New York', 'Texas'],
        'Which U.S. State or Canadian Province do you reside in?*',
      ),
    ).toBe('Texas');
  });
});

describe('required markers', () => {
  it('matches labels marked with a heavy asterisk, as Lever writes them', () => {
    expect(matchFieldKey('Full name\u2731')).toBe('fullName');
    expect(matchFieldKey('Email\u2731')).toBe('email');
  });
});
