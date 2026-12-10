import { extractFallbackJobContacts } from './contact-extraction';
import {
  fetchFreeHireRecruiterContacts,
  type FreeHireLookupResult,
} from './freehire-contacts';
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
  const db = await getDb(options?.db);
  const nowMs = options?.nowMs ?? Date.now();
  const cleanSlug = jobSlug.trim();

  let freehireResult: FreeHireLookupResult | null = null;
  if (parsed.isFreeHireJob !== false && cleanSlug) {
    freehireResult = await fetchFreeHireRecruiterContacts(cleanSlug, {
      db,
      fetchFn: options?.fetchFn,
      apiBase: options?.apiBase,
      apiKey: options?.apiKey,
      timeoutMs: options?.timeoutMs,
      nowMs,
      bypassMemoryCache: options?.bypassMemoryCache,
    });

    if (freehireResult.ok && freehireResult.contacts.length > 0) {
      return {
        jobSlug: cleanSlug,
        contacts: freehireResult.contacts,
        sourceStatus: 'freehire',
        autoSelectedContact: selectAutoSelectedContact(freehireResult.contacts),
        cached: freehireResult.cached,
        discoveredAt: freehireResult.fetchedAt,
      };
    }
  }

  const fallbackContacts = await extractFallbackJobContacts(
    actorId,
    cleanSlug,
    {
      jobTitle: parsed.jobTitle ?? null,
      companyName: parsed.companyName ?? null,
      jobDescription: parsed.jobDescription ?? null,
    },
    db,
  );

  return {
    jobSlug: cleanSlug,
    contacts: fallbackContacts,
    sourceStatus: fallbackContacts.length > 0 ? 'fallback' : 'empty',
    autoSelectedContact: null,
    cached: freehireResult?.cached ?? false,
    discoveredAt: freehireResult?.fetchedAt ?? new Date(nowMs).toISOString(),
  };
}
