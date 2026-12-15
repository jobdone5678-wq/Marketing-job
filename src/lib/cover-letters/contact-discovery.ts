import { createHash } from 'node:crypto';
import { cacheGet, cacheSet, CACHE_KEYS } from '../db/cache';
import { discoverCompanyWebsiteContacts } from './company-contacts';
import {
  dedupeDiscoveredContacts,
  extractFallbackJobContacts,
  validateAndBuildContact,
} from './contact-extraction';
import {
  fetchFreeHireRecruiterContacts,
  type FreeHireLookupResult,
} from './freehire-contacts';
import { resolveOutreachAccessContext } from '../recruiter-outreach/access-policy';
import { getAuthorizedContactsForJob } from '../recruiter-outreach/contact-repository';
import {
  DiscoverRecruiterContactsRequestSchema,
  type ContactDiscoveryResult,
  type CoverLetterDbClient,
  type DiscoverRecruiterContactsRequest,
  type DiscoveredContact,
} from './types';

export interface DiscoverRecruiterContactsOptions {
  db?: CoverLetterDbClient;
  fetchFn?: typeof fetch;
  companyFetchFn?: typeof fetch;
  enableWebsiteDiscovery?: boolean;
  apiBase?: string;
  apiKey?: string | null;
  timeoutMs?: number;
  nowMs?: number;
  bypassMemoryCache?: boolean;
}

async function getDb(injectedDb?: CoverLetterDbClient): Promise<CoverLetterDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as CoverLetterDbClient;
}

export function selectAutoSelectedContact(
  contacts: DiscoveredContact[],
): DiscoveredContact | null {
  if (contacts.length !== 1) return null;
  return contacts[0].verified === true ? contacts[0] : null;
}

export async function discoverRecruiterContacts(
  actorId: string,
  jobSlug: string,
  rawInput: Partial<DiscoverRecruiterContactsRequest>,
  options?: DiscoverRecruiterContactsOptions,
): Promise<ContactDiscoveryResult> {
  const parsed = DiscoverRecruiterContactsRequestSchema.parse(rawInput ?? {});
  const nowMs = options?.nowMs ?? Date.now();
  const cleanSlug = jobSlug.trim();
  const useCache = !options?.db && !options?.fetchFn && !options?.bypassMemoryCache;

  const jdHash = useCache
    ? createHash('sha256')
        .update(
          JSON.stringify({
            jobTitle: parsed.jobTitle ?? null,
            companyName: parsed.companyName ?? null,
            companySlug: parsed.companySlug ?? null,
            jobUrl: parsed.jobUrl ?? null,
            applyUrl: parsed.applyUrl ?? null,
            jobDescription: parsed.jobDescription ?? null,
            isFreeHireJob: parsed.isFreeHireJob !== false,
          }),
        )
        .digest('hex')
        .slice(0, 16)
    : '';
  const cacheKey = useCache
    ? CACHE_KEYS.userRecruiterContacts(actorId, cleanSlug, jdHash)
    : null;

  if (cacheKey) {
    const cachedHit = await cacheGet<ContactDiscoveryResult>(cacheKey);
    if (cachedHit) {
      return { ...cachedHit, cached: true };
    }
  }

  const db = await getDb(options?.db);
  const shouldLookupWebsite = options?.enableWebsiteDiscovery ?? !options?.db;
  const shouldLookupFreeHire =
    parsed.isFreeHireJob !== false &&
    Boolean(cleanSlug) &&
    (Boolean(options?.fetchFn) || process.env.FREEHIRE_RECRUITER_LOOKUP_ENABLED !== 'false');

  const persistedContacts: DiscoveredContact[] = [];
  try {
    const accessCtx = await resolveOutreachAccessContext(
      { id: actorId, email: null },
      { db: db as unknown as Parameters<typeof resolveOutreachAccessContext>[1] extends infer O ? O extends { db?: infer D } ? D : never : never },
    );
    const linked = await getAuthorizedContactsForJob(
      accessCtx,
      cleanSlug,
      db as unknown as Parameters<typeof getAuthorizedContactsForJob>[2],
    );
    for (const item of linked) {
      if (!item.contact.email) continue;
      const source =
        item.contact.discoverySource === 'manual' ? 'job_record' : item.contact.discoverySource;
      const built = validateAndBuildContact({
        email: item.contact.email,
        name: item.contact.fullName,
        role: item.contact.jobTitle || item.contact.headline,
        source,
        verified: item.contact.verificationStatus === 'verified',
      });
      if (built) persistedContacts.push(built);
    }
  } catch {
    // Non-blocking fallback when outreach tables are not present
  }

  let freehireResult: FreeHireLookupResult | null = null;
  let fallbackContacts: DiscoveredContact[];
  let websiteContacts: DiscoveredContact[] = [];

  const websitePromise = shouldLookupWebsite
    ? discoverCompanyWebsiteContacts(
        {
          companyName: parsed.companyName ?? null,
          companySlug: parsed.companySlug ?? null,
          jobUrl: parsed.jobUrl ?? null,
          applyUrl: parsed.applyUrl ?? null,
        },
        {
          apiBase: options?.apiBase,
          fetchFn: options?.companyFetchFn,
          useCache: !options?.bypassMemoryCache,
        },
      )
    : Promise.resolve<DiscoveredContact[]>([]);

  if (shouldLookupFreeHire) {
    const [fhRes, fbRes, webRes] = await Promise.all([
      fetchFreeHireRecruiterContacts(cleanSlug, {
        db,
        fetchFn: options?.fetchFn,
        apiBase: options?.apiBase,
        apiKey: options?.apiKey,
        timeoutMs: options?.timeoutMs,
        nowMs,
        bypassMemoryCache: options?.bypassMemoryCache,
      }),
      extractFallbackJobContacts(
        actorId,
        cleanSlug,
        {
          jobTitle: parsed.jobTitle ?? null,
          companyName: parsed.companyName ?? null,
          jobDescription: parsed.jobDescription ?? null,
        },
        db,
      ),
      websitePromise,
    ]);
    freehireResult = fhRes;
    fallbackContacts = fbRes;
    websiteContacts = webRes;

    if (freehireResult.ok && freehireResult.contacts.length > 0) {
      const combined = dedupeDiscoveredContacts([
        ...persistedContacts,
        ...freehireResult.contacts,
      ]);
      const result: ContactDiscoveryResult = {
        jobSlug: cleanSlug,
        contacts: combined,
        sourceStatus: 'freehire',
        autoSelectedContact: selectAutoSelectedContact(combined),
        cached: freehireResult.cached,
        discoveredAt: freehireResult.fetchedAt,
      };
      if (cacheKey) cacheSet(cacheKey, result, 300);
      return result;
    }
  } else {
    const [fbRes, webRes] = await Promise.all([
      extractFallbackJobContacts(
        actorId,
        cleanSlug,
        {
          jobTitle: parsed.jobTitle ?? null,
          companyName: parsed.companyName ?? null,
          jobDescription: parsed.jobDescription ?? null,
        },
        db,
      ),
      websitePromise,
    ]);
    fallbackContacts = fbRes;
    websiteContacts = webRes;
  }

  const mergedFallbackContacts = dedupeDiscoveredContacts([
    ...persistedContacts,
    ...fallbackContacts,
    ...websiteContacts,
  ]);

  const result: ContactDiscoveryResult = {
    jobSlug: cleanSlug,
    contacts: mergedFallbackContacts,
    sourceStatus: mergedFallbackContacts.length > 0 ? 'fallback' : 'empty',
    autoSelectedContact: selectAutoSelectedContact(mergedFallbackContacts),
    cached: freehireResult?.cached ?? false,
    discoveredAt: freehireResult?.fetchedAt ?? new Date(nowMs).toISOString(),
  };
  const transientUpstreamFailure =
    freehireResult?.reason === 'rate_limited' ||
    freehireResult?.reason === 'timeout' ||
    freehireResult?.reason === 'upstream_error';
  if (cacheKey && (!transientUpstreamFailure || mergedFallbackContacts.length > 0)) {
    cacheSet(cacheKey, result, mergedFallbackContacts.length > 0 ? 300 : 120);
  }
  return result;
}
