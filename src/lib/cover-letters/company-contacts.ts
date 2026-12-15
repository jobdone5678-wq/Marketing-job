import { createHash } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { createSafeAgent, SSRFError } from '../ai/ssrf-guard';
import { cacheGet, cacheSet, CACHE_KEYS } from '../db/cache';
import {
  dedupeDiscoveredContacts,
  normalizeContactEmail,
  stripHtmlForEmailExtraction,
  validateAndBuildContact,
} from './contact-extraction';
import type { DiscoveredContact } from './types';

const COMPANY_LOOKUP_TIMEOUT_MS = 3_000;
const WEBSITE_FETCH_TIMEOUT_MS = 5_000;
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_REDIRECT_HOPS = 2;
const COMPANY_CACHE_TTL_SECONDS = 60 * 60;
const COMPANY_EMPTY_CACHE_TTL_SECONDS = 15 * 60;

const EMAIL_CANDIDATE_REGEX =
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

const AGGREGATOR_OR_ATS_DOMAINS = new Set([
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'freehire.me',
  'greenhouse.io',
  'lever.co',
  'workday.com',
  'myworkdayjobs.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'icims.com',
  'jobvite.com',
  'taleo.net',
  'breezy.hr',
  'recruitee.com',
  'foundit.in',
  'naukri.com',
  'monster.com',
  'ziprecruiter.com',
  'wellfound.com',
  'angel.co',
  'dice.com',
  'simplyhired.com',
  'zippia.com',
  'builtin.com',
  'ycombinator.com',
  'workable.com',
  'bamboohr.com',
  'jazzhr.com',
  'applytojob.com',
  'rippling.com',
  'gem.com',
]);

const LEGAL_SUFFIX_REGEX =
  /(?:,|\s)+(?:l\.?l\.?c\.?|inc\.?|incorporated|ltd\.?|limited|corp\.?|corporation|pvt\.?|private|p\.?l\.?c\.?|gmbh|s\.?a\.?|ag|b\.?v\.?|co\.?|l\.?p\.?|l\.?l\.?p\.?|fz-llc|fze|fzc|w\.?l\.?l\.?)\.?$/i;

const NON_HIRING_LOCAL_PARTS = new Set([
  'sales',
  'marketing',
  'billing',
  'invoice',
  'invoices',
  'accounts',
  'accounting',
  'support',
  'help',
  'helpdesk',
  'legal',
  'privacy',
  'security',
  'abuse',
  'dmca',
  'press',
  'media',
  'pr',
  'webmaster',
  'postmaster',
  'hostmaster',
  'feedback',
  'complaints',
  'compliance',
  'unsubscribe',
]);

const RECRUITING_LOCAL_PART_REGEX =
  /^(?:recruit|recruiting|recruitment|careers?|jobs?|hiring|hr|talent|people|apply|staffing)(?:[._+-]|$)/i;

const GENERAL_CONTACT_LOCAL_PARTS = new Set([
  'info',
  'contact',
  'contactus',
  'hello',
  'enquiries',
  'enquiry',
  'inquiries',
  'inquiry',
  'office',
  'admin',
  'reception',
  'mail',
]);

const COMPANY_STOP_WORDS = new Set(['the', 'and', 'of', 'for', 'group', 'holdings']);

export interface CompanyWebsiteLookupInput {
  companyName?: string | null;
  companySlug?: string | null;
  jobUrl?: string | null;
  applyUrl?: string | null;
}

export interface CompanyWebsiteLookupOptions {
  apiBase?: string;
  fetchFn?: typeof fetch;
  useCache?: boolean;
}

interface CompanyWebsiteTarget {
  origin: string;
  rootDomain: string;
  extraPageUrl?: string | null;
  directEmails?: string[];
}

export function stripLegalSuffixes(companyName: string): string {
  let current = companyName.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    const next = current.replace(LEGAL_SUFFIX_REGEX, '').trim();
    if (!next || next === current) break;
    current = next;
  }
  return current.replace(/[,.\-]+$/, '').trim();
}

function tokenizeCompanyName(value: string): string[] {
  return stripLegalSuffixes(value)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !COMPANY_STOP_WORDS.has(token));
}

export function isStronglyMatchingCompanyName(
  queryName: string,
  candidateName: string,
): boolean {
  const qTokens = tokenizeCompanyName(queryName);
  const cTokens = tokenizeCompanyName(candidateName);
  if (qTokens.length === 0 || cTokens.length === 0) return false;

  if (qTokens.join(' ') === cTokens.join(' ')) {
    return true;
  }

  if (qTokens.length === 1 || cTokens.length === 1) {
    return qTokens[0] === cTokens[0] && Math.abs(qTokens.length - cTokens.length) <= 1;
  }

  const qSet = new Set(qTokens);
  const cSet = new Set(cTokens);
  let overlap = 0;
  for (const token of qSet) {
    if (cSet.has(token)) overlap++;
  }

  const minLen = Math.min(qSet.size, cSet.size);
  const maxLen = Math.max(qSet.size, cSet.size);
  return overlap >= minLen && overlap / maxLen >= 0.6;
}

function extractRootDomain(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function isAggregatorOrAtsDomain(rootDomain: string): boolean {
  for (const blocked of AGGREGATOR_OR_ATS_DOMAINS) {
    if (rootDomain === blocked || rootDomain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export function extractPublicCompanyOrigin(
  rawUrl: string | null | undefined,
): { origin: string; rootDomain: string; pageUrl: string } | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      return null;
    }
    const rootDomain = extractRootDomain(host);
    if (!rootDomain.includes('.') || isAggregatorOrAtsDomain(rootDomain)) {
      return null;
    }
    return {
      origin: `${parsed.protocol}//${host}`,
      rootDomain,
      pageUrl: parsed.toString(),
    };
  } catch {
    return null;
  }
}

export function emailMatchesCompanyDomain(email: string, rootDomain: string): boolean {
  const atIndex = email.lastIndexOf('@');
  if (atIndex <= 0) return false;
  const domain = email.slice(atIndex + 1).toLowerCase();
  const cleanRoot = extractRootDomain(rootDomain);
  return domain === cleanRoot || domain.endsWith(`.${cleanRoot}`);
}

async function fetchTextSsrfSafe(
  rawUrl: string,
  fetchFn?: typeof fetch,
  hopsRemaining = MAX_REDIRECT_HOPS,
): Promise<string | null> {
  if (fetchFn) {
    try {
      const response = await fetchFn(rawUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
          'User-Agent': 'NextKinHR-ContactDiscovery/1.0',
        },
        signal: AbortSignal.timeout(WEBSITE_FETCH_TIMEOUT_MS),
        cache: 'no-store',
      });
      if (!response.ok) return null;
      const text = await response.text();
      return text.slice(0, MAX_HTML_BYTES);
    } catch {
      return null;
    }
  }

  let safeAgent;
  try {
    safeAgent = await createSafeAgent(rawUrl, { allowCustom: true });
  } catch (err) {
    if (err instanceof SSRFError) return null;
    return null;
  }

  const parsedUrl = new URL(safeAgent.validatedUrl);
  const transport = safeAgent.protocol === 'https:' ? https : http;

  const result = await new Promise<{ status: number; location?: string; body: string } | null>(
    (resolve) => {
      let settled = false;
      const finish = (val: { status: number; location?: string; body: string } | null) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };

      const req = transport.request(
        {
          hostname: safeAgent.hostname,
          port: safeAgent.port,
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method: 'GET',
          agent: safeAgent.agent,
          headers: {
            Host: parsedUrl.host,
            Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
            'User-Agent': 'Mozilla/5.0 (compatible; NextKinHR/1.0)',
          },
          timeout: WEBSITE_FETCH_TIMEOUT_MS,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const location =
            typeof res.headers.location === 'string' ? res.headers.location : undefined;

          if (status >= 300 && status < 400 && location) {
            res.resume();
            finish({ status, location, body: '' });
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            finish(null);
            return;
          }

          const contentType = String(res.headers['content-type'] || '').toLowerCase();
          if (
            contentType &&
            !contentType.includes('text/html') &&
            !contentType.includes('text/plain') &&
            !contentType.includes('application/xhtml+xml')
          ) {
            res.resume();
            finish(null);
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on('data', (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes <= MAX_HTML_BYTES) {
              chunks.push(buf);
            } else {
              const remaining = MAX_HTML_BYTES - (totalBytes - buf.length);
              if (remaining > 0) chunks.push(buf.subarray(0, remaining));
              res.destroy();
              finish({ status, body: Buffer.concat(chunks).toString('utf8') });
            }
          });
          res.on('end', () => {
            finish({ status, body: Buffer.concat(chunks).toString('utf8') });
          });
          res.on('error', () => finish(null));
        },
      );

      req.on('timeout', () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
      req.end();
    },
  );

  if (!result) return null;

  if (result.status >= 300 && result.status < 400 && result.location) {
    if (hopsRemaining <= 0) return null;
    try {
      const nextUrl = new URL(result.location, parsedUrl).toString();
      return await fetchTextSsrfSafe(nextUrl, undefined, hopsRemaining - 1);
    } catch {
      return null;
    }
  }

  return result.body;
}

async function resolveTargetFromFreeHireCompany(
  companySlug: string,
  apiBase: string,
  fetchFn?: typeof fetch,
): Promise<CompanyWebsiteTarget | null> {
  const impl = fetchFn ?? fetch;
  try {
    const response = await impl(
      `${apiBase}/api/v1/companies/${encodeURIComponent(companySlug)}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(COMPANY_LOOKUP_TIMEOUT_MS),
        cache: 'no-store',
      },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      data?: {
        company?: {
          website?: string | null;
          company_info?: {
            website?: string | null;
            homepage?: string | null;
            email?: string | null;
            contact_email?: string | null;
          } | null;
        };
      };
    };

    const company = payload?.data?.company;
    const websiteRaw =
      company?.company_info?.website ||
      company?.company_info?.homepage ||
      company?.website ||
      null;
    const directEmailRaw =
      company?.company_info?.email || company?.company_info?.contact_email || null;

    const resolved = extractPublicCompanyOrigin(websiteRaw);
    if (!resolved) return null;

    const directEmails: string[] = [];
    if (directEmailRaw) {
      const normalized = normalizeContactEmail(directEmailRaw);
      if (normalized) directEmails.push(normalized);
    }

    return {
      origin: resolved.origin,
      rootDomain: resolved.rootDomain,
      directEmails,
    };
  } catch {
    return null;
  }
}

async function resolveTargetFromClearbit(
  companyName: string,
  fetchFn?: typeof fetch,
): Promise<CompanyWebsiteTarget | null> {
  const stripped = stripLegalSuffixes(companyName);
  if (stripped.length < 2) return null;

  const impl = fetchFn ?? fetch;
  try {
    const response = await impl(
      `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(stripped)}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(COMPANY_LOOKUP_TIMEOUT_MS),
        cache: 'no-store',
      },
    );
    if (!response.ok) return null;
    const suggestions = (await response.json()) as Array<{
      name?: string;
      domain?: string;
    }>;
    if (!Array.isArray(suggestions)) return null;

    for (const item of suggestions) {
      if (!item?.name || !item?.domain) continue;
      if (!isStronglyMatchingCompanyName(companyName, item.name)) continue;
      const originInfo = extractPublicCompanyOrigin(`https://${item.domain}`);
      if (originInfo) {
        return {
          origin: originInfo.origin,
          rootDomain: originInfo.rootDomain,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function classifyWebsiteEmail(
  email: string,
  isCareersPage: boolean,
): { priority: number; role: string } | null {
  const atIndex = email.lastIndexOf('@');
  if (atIndex <= 0) return null;
  const localPart = email.slice(0, atIndex).toLowerCase();
  const localBase = localPart.split('+')[0] || localPart;

  if (NON_HIRING_LOCAL_PARTS.has(localPart) || NON_HIRING_LOCAL_PARTS.has(localBase)) {
    return null;
  }

  if (RECRUITING_LOCAL_PART_REGEX.test(localBase)) {
    return { priority: 1, role: 'Careers / Recruiting' };
  }

  if (GENERAL_CONTACT_LOCAL_PARTS.has(localBase)) {
    return { priority: 3, role: 'General Company Contact' };
  }

  if (isCareersPage) {
    return { priority: 2, role: 'Hiring / Careers Contact' };
  }

  return { priority: 3, role: 'Company Contact' };
}

export function extractCompanyContactsFromPages(
  pages: Array<{ url: string; html: string }>,
  rootDomain: string,
): DiscoveredContact[] {
  const ranked: Array<{ priority: number; contact: DiscoveredContact }> = [];

  for (const page of pages) {
    const isCareersPage = /\/(?:careers|jobs|hiring|apply|recruitment)(?:\/|$|\?)/i.test(page.url);
    const cleanText = stripHtmlForEmailExtraction(page.html);
    const matches = cleanText.match(EMAIL_CANDIDATE_REGEX) ?? [];

    for (const rawEmail of matches) {
      const normalized = normalizeContactEmail(rawEmail);
      if (!normalized) continue;
      if (!emailMatchesCompanyDomain(normalized, rootDomain)) continue;

      const classified = classifyWebsiteEmail(normalized, isCareersPage);
      if (!classified) continue;

      const built = validateAndBuildContact({
        email: normalized,
        name: null,
        role: classified.role,
        source: 'company_website',
        verified: false,
      });
      if (!built) continue;

      ranked.push({ priority: classified.priority, contact: built });
    }
  }

  ranked.sort((a, b) => a.priority - b.priority);
  return dedupeDiscoveredContacts(ranked.map((r) => r.contact)).slice(0, 4);
}

export async function discoverCompanyWebsiteContacts(
  input: CompanyWebsiteLookupInput,
  options?: CompanyWebsiteLookupOptions,
): Promise<DiscoveredContact[]> {
  const companyName = input.companyName?.trim() || '';
  const companySlug = input.companySlug?.trim() || '';
  const directOrigin =
    extractPublicCompanyOrigin(input.applyUrl) || extractPublicCompanyOrigin(input.jobUrl);

  if (!companyName && !companySlug && !directOrigin) {
    return [];
  }

  const cacheIdentity = JSON.stringify({
    companyName: companyName.toLowerCase(),
    companySlug: companySlug.toLowerCase(),
    domain: directOrigin?.rootDomain ?? null,
  });
  const cacheKey =
    options?.useCache !== false && !options?.fetchFn
      ? CACHE_KEYS.companyWebsiteContacts(
          createHash('sha256').update(cacheIdentity).digest('hex').slice(0, 20),
        )
      : null;

  if (cacheKey) {
    const cached = await cacheGet<DiscoveredContact[]>(cacheKey);
    if (cached) return cached;
  }

  const apiBase = (
    options?.apiBase ||
    process.env.FREEHIRE_API_URL ||
    process.env.NEXT_PUBLIC_FREEHIRE_API_URL ||
    'https://freehire.me'
  ).replace(/\/+$/, '');

  let target: CompanyWebsiteTarget | null = directOrigin
    ? {
        origin: directOrigin.origin,
        rootDomain: directOrigin.rootDomain,
        extraPageUrl: directOrigin.pageUrl,
      }
    : null;

  if (!target && companySlug) {
    target = await resolveTargetFromFreeHireCompany(companySlug, apiBase, options?.fetchFn);
  }

  if (!target && companyName) {
    target = await resolveTargetFromClearbit(companyName, options?.fetchFn);
  }

  if (!target) {
    if (cacheKey) cacheSet(cacheKey, [], COMPANY_EMPTY_CACHE_TTL_SECONDS);
    return [];
  }

  const candidateUrls = Array.from(
    new Set(
      [
        target.extraPageUrl || null,
        `${target.origin}/careers`,
        `${target.origin}/jobs`,
        `${target.origin}/contact`,
        `${target.origin}/contact-us`,
        `${target.origin}/`,
      ].filter((u): u is string => Boolean(u)),
    ),
  ).slice(0, 5);

  const pageResults = await Promise.allSettled(
    candidateUrls.map(async (url) => {
      const html = await fetchTextSsrfSafe(url, options?.fetchFn);
      return html ? { url, html } : null;
    }),
  );

  const pages: Array<{ url: string; html: string }> = [];
  for (const res of pageResults) {
    if (res.status === 'fulfilled' && res.value) {
      pages.push(res.value);
    }
  }

  if (target.directEmails?.length) {
    pages.unshift({
      url: `${target.origin}/careers`,
      html: target.directEmails.join(' '),
    });
  }

  const contacts = extractCompanyContactsFromPages(pages, target.rootDomain);
  if (cacheKey) {
    cacheSet(
      cacheKey,
      contacts,
      contacts.length > 0 ? COMPANY_CACHE_TTL_SECONDS : COMPANY_EMPTY_CACHE_TTL_SECONDS,
    );
  }
  return contacts;
}
