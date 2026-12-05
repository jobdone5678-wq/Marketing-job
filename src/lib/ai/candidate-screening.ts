import { birthDateAge } from '../profile/birth-date';
import { demographicChoices } from '../profile/demographic-preferences';
import type { Field } from './planner';
import type { VerifiedFact } from './verified-facts';

const birthQuestion = /\b(?:date of birth|birth date|birthdate|birthday|birth\s*(?:year|month|day)|(?:month|day|year)\s+of\s+birth|d\.?o\.?b)(?=$|[^a-z0-9])/i;
const ageQuestion = /^(?:(?:what(?:'s| is)|select|please select|enter|please enter|choose|specify)\s+(?:your\s+)?)?(?:current\s+|applicant\s+|candidate\s+|your\s+)?age(?:\s*(?:range|group|bracket|\(years\)|in\s+years))?$|^(?:how old are you|which age (?:range|group|bracket)(?: are you in| do you belong to)?|what age (?:range|group|bracket)(?: are you in)?)$/i;
const ageThresholdRegex = /^(?:(?:do you confirm(?:\s+that)?\s+you are|are you(?:\s+aged)?|i confirm(?:\s+that)?\s+i am|i am)\s+)?(?:(at least|over(?:\s+the\s+age\s+of)?|under(?:\s+the\s+age\s+of)?|older than|younger than|above|below)\s+)?(\d{1,3})(\+)?(?:\s+years?(?:\s+old|\s+of\s+age)?)?(?:\s+(or older|or younger|or over|or under|or above|or below|and older|and younger|and over|and under|and above|and below))?$/i;
const employmentQuestion = /^(?:have you (?:ever |previously )?been employed by|have you been (?:ever |previously )?employed by|have you (?:ever |previously )?worked (?:for|at|with)|were you (?:ever |previously )?employed by|are you a (?:former|previous) employee of)\s+(.+)$/i;
export const isPriorEmploymentQuestion = (label: string) => employmentQuestion.test(clean(label));

const clean = (label: string) => label.trim().replace(/[\s?*:\u2731]+$/, '').trim();
const normalizeFieldCue = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const employerKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/(?:\s+(?:incorporated|inc|corp(?:oration)?|llc|ltd|limited|plc|pvt|co|company|gmbh|ag|sa|pty|llp|lp))+$/, '');

function cleanNamedEmployer(raw: string): string {
  return raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:or\s+any\s+of\s+(?:its|their)\s+.+|in\s+the\s+past|previously|before)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAgeThreshold(label: string): { prefix?: string; bound: number; plus?: string; suffix?: string } | undefined {
  const m = ageThresholdRegex.exec(label);
  if (!m) return undefined;
  const [, prefix, numStr, plus, suffix] = m;
  if (!prefix && !plus && !suffix) return undefined;
  return { prefix: prefix?.toLowerCase(), bound: Number(numStr), plus, suffix: suffix?.toLowerCase() };
}

export function privateBirthField(label: string): boolean {
  return birthQuestion.test(normalizeFieldCue(label));
}

const birthPartLabel = /^(?:mm|dd|yyyy|month|day|year)$/i;

/** Which slice of the birth date a split field asks for, if any. */
function birthPart(label: string, name?: string, section?: string): 'month' | 'day' | 'year' | undefined {
  if (!privateBirthField(`${label} ${name ?? ''}`) && !privateBirthField(section ?? '')) return undefined;
  const cleaned = clean(label);
  if (/^(?:mm|month)$/i.test(cleaned)) return 'month';
  if (/^(?:dd|day)$/i.test(cleaned)) return 'day';
  if (/^(?:yyyy|yy|year)$/i.test(cleaned)) return 'year';
  const cue = normalizeFieldCue(`${label} ${name ?? ''}`);
  const phrase = /\b(?:birth|dob)\s*(year|month|day)\b/i.exec(cue)?.[1] ??
    /\b(year|month|day)\s+of\s+birth\b/i.exec(cue)?.[1];
  if (phrase) return phrase.toLowerCase() as 'month' | 'day' | 'year';
  const tokens = cue.toLowerCase().split(/\s+/).filter(Boolean);
  const last = tokens[tokens.length - 1];
  if (last === 'mm' || last === 'month') return 'month';
  if (last === 'dd' || last === 'day') return 'day';
  if (last === 'yyyy' || last === 'yy' || last === 'year') return 'year';
  return undefined;
}

export function isCandidateScreeningQuestion(label: string, name?: string, section?: string): boolean {
  return privateBirthField(`${label} ${name ?? ''}`) ||
    (birthPartLabel.test(clean(label)) && privateBirthField(section ?? '')) ||
    ageQuestion.test(clean(label)) || isPriorEmploymentQuestion(label);
}

export function withoutBirthAnswers(values: Record<string, string>, dateOfBirth: unknown) {
  return Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    !privateBirthField(key) && value !== dateOfBirth
  ));
}

function matchesAge(option: string, age: number): boolean {
  const text = option.toLowerCase()
    .replace(/\byears?(?:\s+of\s+age|\s+old)?\b|\byrs\b/g, '')
    .replace(/^between\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const range = /^(\d+)\s*(?:[-–—]|to|and)\s*(\d+)$/.exec(text);
  if (range) return age >= Number(range[1]) && age <= Number(range[2]);
  const bound = /^(\d+)\s*(\+|(?:or|and)\s+(?:older|younger|over|under|above|below))$/.exec(text);
  if (bound) return /younger|under|below/.test(bound[2] ?? '') ? age <= Number(bound[1]) : age >= Number(bound[1]);
  const exclusive = /^(under|below|less than|younger than|<|over|above|more than|older than|>)\s*(\d+)$/.exec(text);
  if (exclusive) {
    return /under|below|less|younger|</.test(exclusive[1] ?? '') ? age < Number(exclusive[2]) : age > Number(exclusive[2]);
  }
  const inclusive = /^(>=|at least|<=|at most)\s*(\d+)$/.exec(text);
  if (inclusive) {
    return /<=|most/.test(inclusive[1] ?? '') ? age <= Number(inclusive[2]) : age >= Number(inclusive[2]);
  }
  const decade = /^(\d)0s$/.exec(text);
  if (decade) {
    const base = Number(decade[1]) * 10;
    return age >= base && age <= base + 9;
  }
  return /^\d+$/.test(text) && Number(text) === age;
}

export function resolveCandidateScreening(
  field: Pick<Field, 'label' | 'name' | 'options' | 'placeholder' | 'helperText' | 'type' | 'section'>,
  facts: Map<string, VerifiedFact>,
  dateOfBirth: unknown,
  company?: string,
): { value?: string; evidenceIds: string[] } | undefined {
  const label = clean(field.label);
  const threshold = parseAgeThreshold(label);
  const previous = employmentQuestion.exec(label);
  const part = birthPart(label, field.name, field.section);
  const birth = privateBirthField(`${label} ${field.name ?? ''}`) || Boolean(part);
  const age = birthDateAge(dateOfBirth);
  let value: string | undefined;
  let evidenceId: string;
  let matches: ((option: string) => boolean) | undefined;
  if (birth || ageQuestion.test(label) || (threshold && age !== null)) {
    evidenceId = 'profile.date_of_birth';
    if (age !== null && typeof dateOfBirth === 'string') {
      if (birth) {
        const year = dateOfBirth.slice(0, 4);
        const month = dateOfBirth.slice(5, 7);
        const day = dateOfBirth.slice(8, 10);
        const monthName = new Date(`${dateOfBirth}T00:00:00Z`).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
        const monthShort = monthName.slice(0, 3);
        const monthNum = String(Number(month));
        const dayNum = String(Number(day));
        value = part === 'year'
          ? year
          : part === 'day'
            ? (field.type === 'number' ? dayNum : day)
            : part === 'month'
              ? (field.type === 'number' ? monthNum : field.type === 'month' ? `${year}-${month}` : month)
              : dateOfBirth;
        if (!part && field.type !== 'date') {
          const hintText = [field.placeholder, field.helperText, field.label].filter(Boolean).join(' ').toLowerCase();
          const dmyOrMdy = /\b(dd|mm)([/.\-])(dd|mm)\2yyyy\b/.exec(hintText);
          const ymd = /\byyyy([/.\-])mm\1dd\b/.exec(hintText);
          if (dmyOrMdy && dmyOrMdy[1] !== dmyOrMdy[3]) {
            const parts = dmyOrMdy[1] === 'dd' ? [day, month, year] : [month, day, year];
            value = parts.join(dmyOrMdy[2]);
          } else if (ymd) {
            value = [year, month, day].join(ymd[1]);
          }
        }
        const alternatives = part === 'month' ? [month, monthNum, monthName, monthShort]
          : part === 'day' ? [day, dayNum]
          : part === 'year' ? [year]
          : [
              value ?? dateOfBirth,
              dateOfBirth,
              `${month}/${day}/${year}`,
              `${monthNum}/${dayNum}/${year}`,
              `${day}/${month}/${year}`,
              `${dayNum}/${monthNum}/${year}`,
              `${year}/${month}/${day}`,
              `${year}/${monthNum}/${dayNum}`,
              `${month}-${day}-${year}`,
              `${monthNum}-${dayNum}-${year}`,
              `${day}-${month}-${year}`,
              `${dayNum}-${monthNum}-${year}`,
              `${year}-${month}-${day}`,
              `${year}-${monthNum}-${dayNum}`,
              `${month}.${day}.${year}`,
              `${monthNum}.${dayNum}.${year}`,
              `${day}.${month}.${year}`,
              `${dayNum}.${monthNum}.${year}`,
              `${year}.${month}.${day}`,
              `${year}.${monthNum}.${dayNum}`,
              `${dayNum} ${monthName} ${year}`,
              `${monthName} ${dayNum}, ${year}`,
              `${monthName} ${dayNum} ${year}`,
              `${monthShort} ${dayNum}, ${year}`,
              `${dayNum} ${monthShort} ${year}`,
            ];
        matches = (option) => {
          const trimmed = option.trim().toLowerCase();
          if (alternatives.some((partValue) => partValue.toLowerCase() === trimmed)) return true;
          if (part === 'month') {
            return new RegExp(`\\b(?:${escapeRegExp(monthName.toLowerCase())}|${escapeRegExp(monthShort.toLowerCase())})\\b`).test(trimmed) ||
              new RegExp(`(?:^|\\D)0?${monthNum}(?:\\D|$)`).test(trimmed);
          }
          if (part === 'day') {
            return new RegExp(`^0?${dayNum}(?:st|nd|rd|th)?$`).test(trimmed);
          }
          return false;
        };
      } else if (threshold) {
        const bound = threshold.bound;
        const p = threshold.prefix ?? '';
        const s = threshold.suffix ?? '';
        const yes = /^(?:under|younger|below)/.test(p) ? age < bound
          : /^(?:over|older|above)/.test(p) ? age > bound
            : /younger|under|below/.test(s) ? age <= bound : age >= bound;
        value = yes ? 'Yes' : 'No';
      } else {
        if (!/\b(?:range|group|bracket)\b/i.test(label)) value = String(age);
        matches = (option) => matchesAge(option, age);
      }
    } else if (!birth && field.options?.length) {
      const saved = facts.get('demographics.ageRange');
      if (saved && !saved.conflicts?.length && Array.isArray(saved.value)) {
        const choices = demographicChoices('ageRange', saved.value.filter((item): item is string => typeof item === 'string'), field.options);
        return { value: choices.length === 1 ? choices[0] : undefined, evidenceIds: choices.length === 1 ? [saved.id] : [] };
      }
    }
  } else if (previous) {
    evidenceId = 'profile.experience.employment_history';
    const namedEmployer = cleanNamedEmployer(previous[1] ?? '');
    const target = /^(?:you|us|this company|our company|the company)$/i.test(namedEmployer) ? company : namedEmployer;
    const isEver = /\bever\b/i.test(label);
    const history = facts.get(evidenceId);
    if (target && history && !history.conflicts?.length && Array.isArray(history.value) && history.value.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const employer = item.employer ?? item.company;
      const end = item.end ?? item.end_date ?? item.endDate;
      const endStr = typeof end === 'string' ? end.trim() : '';
      const hasPastEndDate = Boolean(endStr) && !/^(?:present|current|now|ongoing|to date|till date)$/i.test(endStr);
      const isPast = item.current !== true && item.is_current !== true &&
        (item.current === false || item.is_current === false || hasPastEndDate);
      return typeof employer === 'string' && employerKey(target) !== '' && employerKey(employer) === employerKey(target) &&
        (isEver || isPast);
    })) value = 'Yes';
  } else {
    return undefined;
  }

  if (field.options?.length) {
    let options = field.options.filter(
      matches ?? ((option) => Boolean(value) && new RegExp(`^${escapeRegExp(value!)}(?:\\b|$)`, 'i').test(option.trim())),
    );
    if (options.length === 0 && threshold && value) {
      const wantYes = value === 'Yes';
      options = field.options.filter((option) => {
        const opt = option.trim().toLowerCase();
        const looksNegative = /\b(?:under|younger|below|not)\b/.test(opt);
        const looksAffirmative = /\b(?:at least|or older|or over|or above|i am|confirm)\b/.test(opt) || /\d+\+/.test(opt);
        return wantYes ? (looksAffirmative && !looksNegative) : looksNegative;
      });
    }
    value = options.length === 1 ? options[0] : undefined;
  }
  return { value, evidenceIds: value ? [evidenceId] : [] };
}
