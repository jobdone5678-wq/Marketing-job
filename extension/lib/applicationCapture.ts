import { isPrivateAutofillField } from './autofillSafety';
import { easyApplySent, easyApplySentCompany } from './easyApply';
import { extractJobPosting } from './scraper';
import type { FormField } from './protocol';
import { allowedCaptureUrl, matchApplicationReceiptText } from '../../src/lib/capture/validation';
import { applicationConfirmationPath, applicationUrlKey, PRESERVED_JOB_PARAMS } from '../../src/lib/jobs/application-state';

export interface ApplicationPage {
  url: string;
  jobUrl?: string;
  jobTitle?: string;
  companyName?: string;
  jobLocation?: string;
  employmentType?: string;
  department?: string;
  portalSource?: string;
  externalId?: string;
  evidence?: string;
  isJobPosting?: boolean;
}

export interface ApplicationAnswer {
  key: string;
  label: string;
  value: string;
}

export interface CapturedPosting {
  jobUrl: string;
  title: string;
  company: string;
  description: string;
}

/** Capture only posting metadata, even when an application form shares the page. */
export function capturePosting(doc: Document): CapturedPosting | undefined {
  const page = observeApplicationPage(doc);
  if (page.evidence || !page.jobTitle || !page.companyName || !page.jobUrl) return;
  let description = extractJobPosting(doc, true)?.description;
  if (!description) {
    const primary = doc.querySelectorAll(
      '[itemprop="description"], [data-automation-id="jobPostingDescription"], .job-description, .jobs-description__content, [data-qa="job-description"], .ashby-job-posting-brief-description',
    );
    const sections = primary.length > 0 ? primary : doc.querySelectorAll('#content');
    if (sections.length !== 1) return;
    const section = sections[0];
    if (!section || section.closest('form') || section.querySelector('form, input, textarea, select, [contenteditable]')) return;
    description = section.textContent?.replace(/\s+/g, ' ').trim().slice(0, 60000);
  }
  if (!description || description.length < 10) return;
  return { jobUrl: page.jobUrl, title: page.jobTitle, company: page.companyName, description };
}

export interface ApplicationReceipt {
  candidateId: string;
  profileVersion?: number | null;
  eventKey: string;
  attempt?: number;
  companyName: string;
  jobTitle: string;
  jobUrl: string;
  jobLocation?: string;
  employmentType?: string;
  department?: string;
  portalSource?: string;
  externalId?: string;
  confirmationUrl?: string;
  answers: ApplicationAnswer[];
  manualAttestation: boolean;
  evidence: string;
}

const receiptPath = applicationConfirmationPath;
const uncertainText =
  /\b(?:if|once|after|when|before|until|unless)\b.{0,50}\b(?:application|submit(?:ted)?|receiv(?:e|ed))\b|\b(?:not (?:been )?(?:submitted|received|sent)|unable to submit|submission failed|not successful)\b/i;

const cleanText = (value: string | null | undefined) =>
  value?.replace(/\s+/g, ' ').trim().slice(0, 200) || '';
const linkedinHost = (host: string) => /(^|\.)linkedin\.com$/i.test(host);
const leverHost = (host: string) => /^jobs(?:\.eu)?\.lever\.co$/i.test(host);
const eligibleAnswer =
  /name|email|phone|mobile|address|city|state|zip|postal|country|location|linkedin|portfolio|website|github|skill|experience|employ|education|school|university|degree|qualif|company|title|role|position|salary|compensation|rate|availab|notice|start|relocat|sponsor|authori|work.?permit|cover.?letter|message|hear|referr|interest|project|summary/i;

export function inferPortalSource(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (/(^|\.)linkedin\.com$/.test(host)) return 'LinkedIn';
    if (/(^|\.)greenhouse\.io$/.test(host)) return 'Greenhouse';
    if (/(^|\.)lever\.co$/.test(host)) return 'Lever';
    if (/(^|\.)ashbyhq\.com$/.test(host)) return 'Ashby';
    if (/(^|\.)myworkdayjobs\.com$|(^|\.)workday\.com$/.test(host)) return 'Workday';
    if (/(^|\.)icims\.com$/.test(host)) return 'iCIMS';
    if (/(^|\.)smartrecruiters\.com$/.test(host)) return 'SmartRecruiters';
    if (/(^|\.)taleo\.net$/.test(host)) return 'Taleo';
    if (/(^|\.)successfactors\./.test(host)) return 'SuccessFactors';
    if (/(^|\.)personio\./.test(host)) return 'Personio';
    if (/(^|\.)bamboohr\.com$/.test(host)) return 'BambooHR';
    if (/(^|\.)jobvite\.com$/.test(host)) return 'Jobvite';
    if (/(^|\.)workable\.com$/.test(host)) return 'Workable';
    return host.replace(/^www\./, '') || 'External';
  } catch {
    return 'External';
  }
}

export function extractPostingId(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    for (const [key, value] of url.searchParams.entries()) {
      const lower = key.toLowerCase();
      if ((PRESERVED_JOB_PARAMS.has(lower) || lower === 'currentjobid') && /^[\w.-]{1,120}$/.test(value)) {
        return value;
      }
    }
    const linkedInMatch = url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/);
    if (linkedInMatch?.[1]) return linkedInMatch[1];
    const lastSeg = url.pathname.split('/').findLast(Boolean);
    if (lastSeg && /^(?:[a-f0-9-]{8,}|\d{4,}|JR\d+|R-?\d+)$/i.test(lastSeg)) {
      return lastSeg;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Keeps posting identity and drops referral, session and other query data. */
export function applicationPageUrl(value: string, posting = false): string | undefined {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  if (linkedinHost(url.hostname)) {
    const id =
      url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/)?.[1] ??
      url.searchParams.get('currentJobId');
    if (id && /^\d+$/.test(id)) return `${url.origin}/jobs/view/${id}`;
  }
  if (posting) {
    const key = applicationUrlKey(value);
    if (!key) return undefined;
    try {
      const parsed = new URL(key);
      return parsed.pathname === '/' && !parsed.search && !parsed.hash ? parsed.href : key;
    } catch {
      return key;
    }
  }
  const identifiers = (params: URLSearchParams) =>
    new URLSearchParams(
      [...params]
        .filter(
          ([name, paramValue]) =>
            (PRESERVED_JOB_PARAMS.has(name.toLowerCase()) ||
              (/(^|\.)greenhouse\.io$/i.test(url.hostname) && /^(for|token)$/.test(name))) &&
            /^[\w.-]{1,160}$/.test(paramValue)
        )
        .toSorted(([a], [b]) => a.localeCompare(b))
    );
  const fragment = url.hash.match(/^#!?(\/[\w./%-]+)(?:\?([^#]*))?$/);
  url.hash = '';
  url.search = identifiers(url.searchParams).toString();
  if (fragment) {
    const query = identifiers(new URLSearchParams(fragment[2])).toString();
    url.hash = fragment[1] + (query ? `?${query}` : '');
  }
  return url.href.length <= 2000 ? url.href : undefined;
}

/** Traverses open Shadow DOM trees safely so web-component ATS portals are observed. */
function querySelectorAllDeep(doc: Document, selector: string): Element[] {
  const results = Array.from(doc.querySelectorAll(selector));
  const seen = new Set<Element>(results);
  const walkShadow = (root: Document | ShadowRoot, depth: number) => {
    if (depth > 8) return;
    let scanned = 0;
    for (const el of root.querySelectorAll('*')) {
      if (++scanned > 2500) break;
      const sr = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      if (sr) {
        for (const hit of sr.querySelectorAll(selector)) {
          if (!seen.has(hit)) {
            seen.add(hit);
            results.push(hit);
          }
        }
        walkShadow(sr, depth + 1);
      }
    }
  };
  walkShadow(doc, 0);
  return results;
}

export function observeApplicationPage(doc: Document): ApplicationPage {
  const url = doc.location?.href ?? '';
  const host = doc.location?.hostname ?? '';
  const metadata = extractJobPosting(doc);
  function textOf(selector: string) {
    return cleanText(doc.querySelector(selector)?.textContent);
  }
  const title = cleanText(doc.title);
  const heading = title.match(
    /^(?:job application for |apply for )?(.+?)\s+at\s+(.+?)(?:\s+\|.*)?$/i
  );
  const lever = leverHost(host);
  const atsBoard = (lever || /(^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com)$/i.test(host))
    ? doc.location?.pathname.split('/').find(Boolean)?.replace(/[-_]/g, ' ')
    : undefined;
  const displayedTitle = textOf(
    '[itemprop=title], [data-automation-id=jobPostingHeader], .job-title, .jobs-unified-top-card__job-title, .job-details-jobs-unified-top-card__job-title h1, .job-details-jobs-unified-top-card__job-title, [class*="job-details"] h1, [class*="top-card"] h1, .posting-headline h2, .posting-header h2, main h1, h1'
  );
  const displayedCompany = textOf(
    '[itemprop=hiringOrganization] [itemprop=name], [data-automation-id=companyName], .company-name, .jobs-unified-top-card__company-name, .job-details-jobs-unified-top-card__company-name a, .job-details-jobs-unified-top-card__company-name, [class*="company-name"] a, [class*="company-name"]'
  );
  const ogSiteName = cleanText(doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content'));
  const siteCompany = /^(?:greenhouse|lever|ashby|workday|icims|smartrecruiters|jobvite|linkedin|taleo|workable)$/i.test(ogSiteName)
    ? ''
    : ogSiteName;
  const isLinkedIn = linkedinHost(host);
  const canonicalUrl = applicationPageUrl(url);
  const jobUrl = applicationPageUrl(url, true);
  const jobTitle = cleanText(metadata?.title) || cleanText(heading?.[1]) || displayedTitle || title;
  const companyName =
    cleanText(metadata?.company) ||
    displayedCompany ||
    (isLinkedIn ? cleanText(easyApplySentCompany(doc)) : '') ||
    cleanText(heading?.[2]) ||
    cleanText(atsBoard) ||
    siteCompany;
  const evidence = applicationReceiptEvidence(doc);
  const locationText =
    textOf('.posting-categories .location, .posting-categories .sort-by-location, [data-automation-id="locations"], .location') || undefined;
  const employmentTypeText =
    textOf('.posting-categories .commitment, .posting-categories .sort-by-commitment, [data-automation-id="timeType"]').slice(0, 50) || undefined;
  const departmentText =
    textOf('.posting-categories .department, .posting-categories .team, .posting-categories .sort-by-team').slice(0, 100) || undefined;
  return {
    url: canonicalUrl ?? '',
    jobUrl,
    jobTitle:
      uncertainText.test(jobTitle) ||
      matchApplicationReceiptText(jobTitle) ||
      /^(?:thank you|thanks|confirmation|application (?:complete|success)|careers|jobs?|apply)(?:\s*[|–-].*)?$/i.test(
        jobTitle
      )
        ? undefined
        : jobTitle || undefined,
    companyName: companyName || undefined,
    ...(locationText ? { jobLocation: locationText } : {}),
    ...(employmentTypeText ? { employmentType: employmentTypeText } : {}),
    ...(departmentText ? { department: departmentText } : {}),
    portalSource: inferPortalSource(canonicalUrl ?? url),
    externalId: extractPostingId(url),
    evidence,
    isJobPosting:
      !!metadata ||
      !!atsBoard ||
      /^(?:job application for|apply for)\b/i.test(title) ||
      (isLinkedIn && Boolean(canonicalUrl?.includes('/jobs/view/')) && Boolean(jobTitle) && Boolean(companyName)),
  };
}

export function receiptMatchesPosting(receipt: ApplicationPage, jobUrl: string): boolean {
  if (receipt.jobUrl === jobUrl) return true;
  const observedUrl = receipt.url || receipt.jobUrl || '';
  if (!observedUrl) return false;
  if (allowedCaptureUrl(observedUrl, jobUrl, receipt.evidence ? 'confirmed' : undefined, receipt.evidence ?? '')) {
    return true;
  }
  try {
    const current = new URL(observedUrl);
    const job = new URL(jobUrl);
    if (
      (current.protocol === 'http:' || job.protocol === 'http:') &&
      current.origin === job.origin
    ) {
      const normalizedCurrent = new URL(observedUrl);
      normalizedCurrent.protocol = 'https:';
      const normalizedJob = new URL(jobUrl);
      normalizedJob.protocol = 'https:';
      return allowedCaptureUrl(
        normalizedCurrent.href,
        normalizedJob.href,
        receipt.evidence ? 'confirmed' : undefined,
        receipt.evidence ?? ''
      );
    }
    const observedKey = applicationUrlKey(observedUrl);
    const jobKey = applicationUrlKey(jobUrl);
    if (observedKey && jobKey && observedKey === jobKey) return true;
    if (current.origin !== job.origin || !receiptPath.test(current.pathname)) return false;
    const prefix = current.pathname.replace(receiptPath, '');
    return (
      (!prefix || job.pathname.startsWith(prefix + '/')) &&
      [...current.searchParams].every(([key, value]) => job.searchParams.get(key) === value)
    );
  } catch {
    return false;
  }
}

const formControlSelector =
  'input:not([type="hidden"]), select, textarea, button[type="submit"], input[type="submit"]';
const overlayConfirmationSelector =
  '[role="alert"], [role="status"], [aria-live], dialog[open], [role="dialog"], .application-confirmation, .application-submitted, .confirmation-message, [data-qa="confirmation-page"], .confirmation-section, .lever-confirmation, [class*="toast" i], [class*="snackbar" i]';

const isElementOverlayBanner = (element: Element) =>
  typeof element.matches === 'function' && element.matches(overlayConfirmationSelector);

const proposedVisible = (element: Element) => {
  if (typeof element.closest === 'function' && element.closest('[hidden], [aria-hidden=true], dialog:not([open])')) {
    return false;
  }
  const enclosingForm = typeof element.closest === 'function' ? element.closest('form') : null;
  if (enclosingForm) {
    // Allow explicit toast/alert/dialog/confirmation containers inside outer layout forms
    // only when the confirmation element itself holds no form/submit controls.
    if (isElementOverlayBanner(element)) {
      if (element.querySelector(formControlSelector) !== null) return false;
    } else if (enclosingForm.querySelector(formControlSelector) !== null) {
      return false;
    }
  }
  return typeof element.getClientRects === 'function' ? element.getClientRects().length > 0 : false;
};

export function applicationReceiptEvidence(doc: Document): string | undefined {
  const host = doc.location?.hostname ?? '';
  if (linkedinHost(host) && easyApplySent(doc))
    return 'Your application was sent';
  const lever = leverHost(host) && /^\/[^/]+\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:\/|$)/i.test(doc.location?.pathname ?? '');
  const headings =
    'main h1, main h2, main h3, main h4, h1, h2, h3, h4, main p, [role=heading], [role=alert], [role=status], [aria-live], [role=dialog] h1, [role=dialog] h2, [role=dialog] h3, [role=dialog] p, dialog[open] h1, dialog[open] h2, dialog[open] h3, dialog[open] p';
  const confirmations =
    ', .application-confirmation, .application-submitted, .confirmation-message, [data-qa="confirmation-page"], .confirmation-section, .lever-confirmation, [id*="confirm" i], [class*="confirm" i], [data-testid*="confirm" i], [data-automation-id*="confirm" i], [data-automation-id*="submitted" i], [data-qa*="confirm" i], [class*="toast" i], [class*="snackbar" i], [class*="notification" i], [data-testid*="toast" i], [role="dialog"], dialog[open]';
  const signals = querySelectorAllDeep(doc, headings + confirmations);
  for (const element of signals) {
    if (
      typeof element.closest === 'function' &&
      element.closest('[itemprop="description"], .job-description, .jobs-description__content')
    ) {
      continue;
    }
    const rawLen = (element.textContent ?? '').replace(/\s+/g, ' ').trim().length;
    const isContainerOrParagraph =
      element.tagName === 'P' ||
      (typeof element.matches === 'function' &&
        element.matches('[id*="confirm" i], [class*="confirm" i], [role="dialog"], dialog[open], [class*="toast" i], [class*="notification" i]'));
    if (isContainerOrParagraph && rawLen > 280) {
      continue;
    }
    const text = cleanText(element.textContent);
    const matched = matchApplicationReceiptText(text);
    if (matched && proposedVisible(element)) return matched;
  }
  if (lever) {
    for (const element of querySelectorAllDeep(doc, 'h2, h3, h4, p, strong, div:not(:has(*)), span:not(:has(*))')) {
      const text = cleanText(element.textContent);
      if (/^application submitted[.!]?$/i.test(text) && proposedVisible(element)) return text;
    }
  }
  return undefined;
}

export function collectApplicationAnswers(
  fields: FormField[],
  includeEmpty = false
): ApplicationAnswer[] {
  const answers = new Map<string, ApplicationAnswer>();
  for (const field of fields) {
    if (answers.size >= 100) break;
    if (
      isPrivateAutofillField(field) ||
      /secret|token|credential|payment|credit.?card|bank|routing|tax.?id|medical|health|religion|otp|one.?time.?code/i.test(
        `${field.label} ${field.name}`
      ) ||
      !eligibleAnswer.test(`${field.label} ${field.name}`)
    )
      continue;
    const label = cleanText(field.label);
    const value = field.invalid ? '' : field.value.trim().slice(0, 4000);
    if (!label || (!value && !includeEmpty)) continue;
    const key = (field.name ? `${field.name}:${label}` : label).toLowerCase().trim().slice(0, 160);
    answers.set(key, { key, label, value });
  }
  return [...answers.values()];
}
