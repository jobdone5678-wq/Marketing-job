import { createHash } from 'node:crypto';
import {
  discoverCompanyWebsiteContacts,
  extractPublicCompanyOrigin,
  stripLegalSuffixes,
} from '../cover-letters/company-contacts';
import {
  extractEmailsFromJobDescription,
  isIgnoredSystemOrPlaceholderEmail,
  normalizeContactEmail,
} from '../cover-letters/contact-extraction';
import { fetchFreeHireRecruiterContacts } from '../cover-letters/freehire-contacts';
import { cacheGet, cacheSet } from '../db/cache';
import { resolveOutreachAccessContext } from './access-policy';
import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import {
  findCachedProspeoPerson,
  findReusableCompanyContacts,
  getAuthorizedContactsForJob,
  saveDiscoveredContactAndLink,
  updateOutreachJobStatus,
  type OutreachDbClient,
} from './contact-repository';
import { CreditManager } from './credit-manager';
import { ProspeoClient, ProspeoClientError } from './providers/prospeo';
import {
  inferJobDepartment,
  rankRecruiterProfiles,
  refineRelevanceRankingWithAI,
} from './relevance-service';
import type {
  OutreachAccessContext,
  OutreachJobRecord,
  ProspeoSearchPersonFilters,
  ProspeoSearchPersonResult,
  RecruiterContactRecord,
  RelevanceClassification,
  VerificationStatus,
} from './types';

const RECRUITING_SEARCH_TITLES = [
  'Technical Recruiter',
  'Talent Acquisition',
  'Recruiter',
  'Recruitment Manager',
  'HR Business Partner',
];

const inFlightSearches = new Map<string, Promise<ProspeoSearchPersonResult | null>>();

export interface DiscoveryExecutionInput {
  job: OutreachJobRecord;
  jobDescription?: string | null;
  category?: string | null;
  extraSearchTitles?: string[];
}

export interface DiscoveryExecutionResult {
  status: 'contacts_available' | 'no_contact_found' | 'quota_exhausted' | 'failed';
  contactsSaved: number;
  contacts: RecruiterContactRecord[];
  nextRetryAt: string | null;
  errorMessage: string | null;
  usedProspeo: boolean;
}

export interface DiscoveryServiceOptions {
  db?: OutreachDbClient;
  prospeoClient?: ProspeoClient;
  creditManager?: CreditManager;
  config?: RecruiterOutreachConfig;
  accessContext?: OutreachAccessContext;
  companyFetchFn?: typeof fetch;
  freehireFetchFn?: typeof fetch;
  enableAiTieBreaker?: boolean;
  aiTieBreakerCall?: (prompt: string) => Promise<string>;
}

function mapEmailStatus(rawStatus: string | null | undefined): VerificationStatus {
  const upper = (rawStatus || '').trim().toUpperCase();
  if (upper === 'VERIFIED') return 'verified';
  if (upper === 'CATCH_ALL') return 'catch_all';
  if (upper === 'UNVERIFIED' || upper === 'INVALID') return 'unverified';
  return 'unknown';
}

export function buildProspeoRecruiterSearchFilters(input: {
  companyName?: string | null;
  companyDomain?: string | null;
  onlyVerifiedEmail: boolean;
  includeContactDetailsFilter?: boolean;
  extraTitles?: string[];
  omitMatchMode?: boolean;
}): ProspeoSearchPersonFilters {
  const companyFilter: NonNullable<ProspeoSearchPersonFilters['company']> = {};
  if (input.companyDomain) {
    companyFilter.websites = { include: [input.companyDomain] };
  } else if (input.companyName) {
    companyFilter.names = { include: [stripLegalSuffixes(input.companyName) || input.companyName] };
  }

  const titles = Array.from(
    new Set(
      [
        ...(input.extraTitles ?? []).map((t) => t.trim()).filter(Boolean),
        ...RECRUITING_SEARCH_TITLES,
      ].slice(0, 15),
    ),
  );

  const filters: ProspeoSearchPersonFilters = {
    company: companyFilter,
    person_job_title: input.omitMatchMode
      ? { include: titles }
      : { include: titles, match_mode: 'CONTAINS' },
  };

  // Note: person_contact_details in /search-person requires a paid Prospeo tier (PLAN_REQUIRED on Free).
  // Verified email filtering is enforced during /enrich-person (only_verified_email) and persistence.
  if (input.includeContactDetailsFilter && input.onlyVerifiedEmail) {
    filters.person_contact_details = {
      email: ['VERIFIED'],
      operator: 'AND',
    };
  }

  return filters;
}

function extractCompanyDomainFromJob(job: OutreachJobRecord): string | null {
  if (job.companyDomain) return job.companyDomain;
  const fromApply = extractPublicCompanyOrigin(job.applyUrl);
  if (fromApply) return fromApply.rootDomain;
  const fromJob = extractPublicCompanyOrigin(job.jobUrl);
  if (fromJob) return fromJob.rootDomain;
  return null;
}

function mapPublicSourceRelevance(
  source: 'freehire' | 'job_record' | 'job_description' | 'company_website',
  role: string | null,
): { classification: RelevanceClassification; score: number; reason: string } {
  if (source === 'freehire') {
    return {
      classification: 'JOB_SPECIFIC',
      score: 90,
      reason: 'Listed directly on job posting source',
    };
  }
  if (source === 'job_description') {
    return {
      classification: 'JOB_SPECIFIC',
      score: 85,
      reason: 'Published directly inside job description',
    };
  }
  if (source === 'company_website' && role && /recruit|career|talent/i.test(role)) {
    return {
      classification: 'COMPANY_RECRUITER',
      score: 70,
      reason: 'Official company careers/recruiting page',
    };
  }
  return {
    classification: 'GENERAL_RECRUITMENT',
    score: 55,
    reason: 'Company or application record contact',
  };
}

export async function runJobContactDiscovery(
  input: DiscoveryExecutionInput,
  options: DiscoveryServiceOptions = {},
): Promise<DiscoveryExecutionResult> {
  const cfg = options.config ?? getRecruiterOutreachConfig();
  const db = options.db;
  const job = input.job;

  const accessContext =
    options.accessContext ??
    (await resolveOutreachAccessContext(
      { id: job.workspaceOwnerId, email: null },
      {
        db: db as unknown as NonNullable<Parameters<typeof resolveOutreachAccessContext>[1]>['db'],
        config: cfg,
      },
    ));

  const department = job.department || inferJobDepartment(job.title, input.category);
  let companyDomain = extractCompanyDomainFromJob(job);

  await updateOutreachJobStatus(
    job.id,
    'discovering',
    { companyDomain, department },
    db,
  );

  try {
    // Step 1: Check existing job-specific contacts in DB
    const existingJobContacts = await getAuthorizedContactsForJob(accessContext, job.jobSlug, db);
    if (existingJobContacts.length > 0) {
      const contacts = existingJobContacts.map((e) => e.contact);
      await updateOutreachJobStatus(
        job.id,
        'contacts_available',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'contacts_available',
        contactsSaved: 0,
        contacts,
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: false,
      };
    }

    const savedContacts: RecruiterContactRecord[] = [];

    // Step 2: Check company-level contact cache (reusable across jobs at same company)
    const cachedCompany = await findReusableCompanyContacts(
      accessContext,
      { companyDomain, companyName: job.companyName },
      db,
    );
    const usableCompanyContacts = cachedCompany
      .filter((c) => c.verificationStatus === 'verified' || c.discoverySource !== 'prospeo')
      .slice(0, cfg.maxContactsPerJob);

    for (let i = 0; i < usableCompanyContacts.length; i++) {
      const c = usableCompanyContacts[i];
      if (!c.email) continue;
      const linked = await saveDiscoveredContactAndLink(
        {
          workspaceOwnerId: job.workspaceOwnerId,
          outreachJobId: job.id,
          jobSlug: job.jobSlug,
          provider: c.provider,
          providerPersonId: c.providerPersonId,
          fullName: c.fullName,
          firstName: c.firstName,
          lastName: c.lastName,
          jobTitle: c.jobTitle,
          headline: c.headline,
          companyName: c.companyName || job.companyName,
          companyDomain: c.companyDomain || companyDomain,
          location: c.location,
          linkedinUrl: c.linkedinUrl,
          email: c.email,
          verificationStatus: c.verificationStatus,
          discoverySource: c.discoverySource,
          relevanceClassification:
            c.relevanceClassification === 'JOB_SPECIFIC'
              ? 'COMPANY_RECRUITER'
              : c.relevanceClassification,
          relevanceScore: 72 - i * 5,
          relevanceReason: 'Reused from verified company contact cache',
          isPrimary: i === 0,
        },
        db,
      );
      savedContacts.push(linked);
    }

    // Step 3: Extract published emails from job description (zero credit cost)
    const jdText = input.jobDescription || job.descriptionExcerpt || '';
    const jdContacts = extractEmailsFromJobDescription(jdText);
    for (let i = 0; i < jdContacts.length; i++) {
      const c = jdContacts[i];
      const rel = mapPublicSourceRelevance('job_description', c.role);
      const saved = await saveDiscoveredContactAndLink(
        {
          workspaceOwnerId: job.workspaceOwnerId,
          outreachJobId: job.id,
          jobSlug: job.jobSlug,
          provider: 'public_jd',
          fullName: c.name,
          jobTitle: c.role || 'Hiring Contact',
          companyName: job.companyName,
          companyDomain: companyDomain || c.email.split('@')[1] || null,
          email: c.email,
          verificationStatus: 'unknown',
          discoverySource: 'job_description',
          relevanceClassification: rel.classification,
          relevanceScore: rel.score,
          relevanceReason: rel.reason,
          isPrimary: savedContacts.length === 0 && i === 0,
        },
        db,
      );
      savedContacts.push(saved);
    }

    // Step 4: Check FreeHire contact lookup only if enabled
    if (cfg.freehireLookupEnabled && job.jobSlug) {
      const fh = await fetchFreeHireRecruiterContacts(job.jobSlug, {
        fetchFn: options.freehireFetchFn,
      });
      if (fh.ok && fh.contacts.length > 0) {
        for (const c of fh.contacts.slice(0, cfg.maxContactsPerJob)) {
          const rel = mapPublicSourceRelevance('freehire', c.role);
          const saved = await saveDiscoveredContactAndLink(
            {
              workspaceOwnerId: job.workspaceOwnerId,
              outreachJobId: job.id,
              jobSlug: job.jobSlug,
              provider: 'freehire',
              fullName: c.name,
              jobTitle: c.role || 'Recruiter',
              companyName: job.companyName,
              companyDomain,
              email: c.email,
              verificationStatus: c.verified ? 'verified' : 'unknown',
              discoverySource: 'freehire',
              relevanceClassification: rel.classification,
              relevanceScore: rel.score,
              relevanceReason: rel.reason,
              isPrimary: savedContacts.length === 0,
            },
            db,
          );
          savedContacts.push(saved);
        }
      }
    }

    // Step 5: Check official company careers/website pages (SSRF-safe, zero credit cost)
    if (savedContacts.length === 0 && (job.companyName || job.companySlug || companyDomain)) {
      const websiteContacts = await discoverCompanyWebsiteContacts(
        {
          companyName: job.companyName,
          companySlug: job.companySlug,
          jobUrl: job.jobUrl,
          applyUrl: job.applyUrl,
        },
        {
          fetchFn: options.companyFetchFn,
          useCache: !options.companyFetchFn,
        },
      );
      for (const c of websiteContacts.slice(0, cfg.maxContactsPerJob)) {
        if (!companyDomain && c.email.includes('@')) {
          companyDomain = c.email.split('@')[1] || companyDomain;
        }
        const rel = mapPublicSourceRelevance('company_website', c.role);
        const saved = await saveDiscoveredContactAndLink(
          {
            workspaceOwnerId: job.workspaceOwnerId,
            outreachJobId: job.id,
            jobSlug: job.jobSlug,
            provider: 'company_website',
            fullName: c.name,
            jobTitle: c.role,
            companyName: job.companyName,
            companyDomain,
            email: c.email,
            verificationStatus: 'unknown',
            discoverySource: 'company_website',
            relevanceClassification: rel.classification,
            relevanceScore: rel.score,
            relevanceReason: rel.reason,
            isPrimary: savedContacts.length === 0,
          },
          db,
        );
        savedContacts.push(saved);
      }
    }

    if (savedContacts.length > 0) {
      await updateOutreachJobStatus(
        job.id,
        'contacts_available',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'contacts_available',
        contactsSaved: savedContacts.length,
        contacts: savedContacts,
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: false,
      };
    }

    // Step 6: Enqueue/execute Prospeo lookup only if enabled, configured, and user is authorized
    const prospeo = options.prospeoClient ?? new ProspeoClient({ enabled: cfg.prospeoEnabled });
    if (!cfg.prospeoEnabled || !prospeo.isConfigured() || !accessContext.canAccessProspeo) {
      await updateOutreachJobStatus(
        job.id,
        'no_contact_found',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'no_contact_found',
        contactsSaved: 0,
        contacts: [],
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: false,
      };
    }

    if (!companyDomain && !job.companyName) {
      await updateOutreachJobStatus(
        job.id,
        'no_contact_found',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'no_contact_found',
        contactsSaved: 0,
        contacts: [],
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: false,
      };
    }

    const creditManager =
      options.creditManager ??
      new CreditManager({
        db: db as unknown as NonNullable<ConstructorParameters<typeof CreditManager>[0]>['db'],
        prospeoClient: prospeo,
        config: cfg,
      });

    const filters = buildProspeoRecruiterSearchFilters({
      companyName: job.companyName,
      companyDomain,
      onlyVerifiedEmail: cfg.onlyVerifiedEmail,
      includeContactDetailsFilter: false,
      extraTitles: input.extraSearchTitles,
    });

    const searchFingerprint = createHash('sha256')
      .update(JSON.stringify({ filters, page: 1 }))
      .digest('hex')
      .slice(0, 24);
    const searchCacheKey = `prospeo:search:${searchFingerprint}`;

    let searchResult: ProspeoSearchPersonResult | null = null;
    if (!options.prospeoClient) {
      searchResult = (await cacheGet<ProspeoSearchPersonResult>(searchCacheKey)) ?? null;
    }

    if (!searchResult) {
      const existingInFlight = inFlightSearches.get(searchFingerprint);
      if (existingInFlight) {
        searchResult = await existingInFlight;
      } else {
        const reservation = await creditManager.reserveCredit({
          operation: 'search',
          amount: 1,
          workspaceOwnerId: job.workspaceOwnerId,
          jobSlug: job.jobSlug,
          idempotencyKey: `search:${job.workspaceOwnerId}:${job.canonicalJobKey}`,
          fingerprint: searchFingerprint,
        });

        if (!reservation.allowed || !reservation.reservationId) {
          const retryAt =
            reservation.accountInfo?.nextQuotaRenewalDate ??
            new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
          await updateOutreachJobStatus(
            job.id,
            'quota_exhausted',
            {
              companyDomain,
              department,
              error: `Prospeo search skipped: ${reservation.reason}`,
            },
            db,
          );
          return {
            status: 'quota_exhausted',
            contactsSaved: 0,
            contacts: [],
            nextRetryAt: retryAt,
            errorMessage: `Prospeo quota limit reached (${reservation.reason}).`,
            usedProspeo: false,
          };
        }

        const runSearch = (async () => {
          try {
            let res: ProspeoSearchPersonResult;
            try {
              res = await prospeo.searchPerson({ page: 1, filters });
            } catch (searchErr) {
              if (
                searchErr instanceof ProspeoClientError &&
                (searchErr.code === 'PLAN_REQUIRED' || searchErr.code === 'INVALID_FILTERS')
              ) {
                const fallbackFilters = buildProspeoRecruiterSearchFilters({
                  companyName: job.companyName,
                  companyDomain,
                  onlyVerifiedEmail: cfg.onlyVerifiedEmail,
                  includeContactDetailsFilter: false,
                  extraTitles: input.extraSearchTitles,
                  omitMatchMode: true,
                });
                res = await prospeo.searchPerson({ page: 1, filters: fallbackFilters });
              } else {
                throw searchErr;
              }
            }
            const charged = res.free || res.results.length === 0 ? 0 : 1;
            await creditManager.reconcileCredit({
              reservationId: reservation.reservationId!,
              actualCredits: charged,
              status: charged === 0 ? 'released' : 'committed',
              metadata: {
                resultCount: res.results.length,
                free: res.free,
              },
            });
            if (!options.prospeoClient) {
              cacheSet(searchCacheKey, res, 3600);
            }
            return res;
          } catch (err) {
            const code = err instanceof ProspeoClientError ? err.code : 'UPSTREAM_ERROR';
            await creditManager.reconcileCredit({
              reservationId: reservation.reservationId!,
              actualCredits: 0,
              status: 'released',
              errorCode: code,
            });
            throw err;
          }
        })();

        inFlightSearches.set(searchFingerprint, runSearch);
        try {
          searchResult = await runSearch;
        } finally {
          inFlightSearches.delete(searchFingerprint);
        }
      }
    }

    if (!searchResult || searchResult.results.length === 0) {
      await updateOutreachJobStatus(
        job.id,
        'no_contact_found',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'no_contact_found',
        contactsSaved: 0,
        contacts: [],
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: true,
      };
    }

    // Rank returned profiles deterministically (plus optional AI tie-breaker without PII)
    const allRanked = rankRecruiterProfiles(
      {
        title: job.title,
        companyName: job.companyName,
        companyDomain,
        department,
        location: job.location,
        description: jdText,
      },
      searchResult.results,
    );
    let ranked = allRanked.filter((c) => c.isRecruitingRole || c.classification === 'JOB_SPECIFIC');
    if (ranked.length === 0 && input.extraSearchTitles && input.extraSearchTitles.length > 0) {
      ranked = allRanked.filter((c) => c.classification !== 'UNVERIFIED');
    }

    if (options.enableAiTieBreaker && ranked.length > 1) {
      ranked = await refineRelevanceRankingWithAI(
        {
          title: job.title,
          companyName: job.companyName,
          companyDomain,
          department,
          location: job.location,
        },
        ranked,
        {
          maxToSelect: cfg.maxContactsPerJob,
          providerCall: options.aiTieBreakerCall,
        },
      );
    }

    const topCandidates = ranked.slice(0, cfg.maxContactsPerJob);
    let quotaHitDuringEnrich = false;
    let quotaRetryAt: string | null = null;

    for (let idx = 0; idx < topCandidates.length; idx++) {
      const candidate = topCandidates[idx];
      const personId = candidate.person.person_id;

      // Reuse already enriched person within retention window
      const cachedPerson = await findCachedProspeoPerson(job.workspaceOwnerId, personId, db);
      if (cachedPerson && cachedPerson.email) {
        const linked = await saveDiscoveredContactAndLink(
          {
            workspaceOwnerId: job.workspaceOwnerId,
            outreachJobId: job.id,
            jobSlug: job.jobSlug,
            provider: 'prospeo',
            providerPersonId: personId,
            fullName: cachedPerson.fullName,
            firstName: cachedPerson.firstName,
            lastName: cachedPerson.lastName,
            jobTitle: cachedPerson.jobTitle,
            headline: cachedPerson.headline,
            companyName: cachedPerson.companyName || job.companyName,
            companyDomain: cachedPerson.companyDomain || companyDomain,
            location: cachedPerson.location,
            linkedinUrl: cachedPerson.linkedinUrl,
            email: cachedPerson.email,
            verificationStatus: cachedPerson.verificationStatus,
            discoverySource: 'prospeo',
            relevanceClassification: candidate.classification,
            relevanceScore: candidate.score,
            relevanceReason: candidate.reason,
            isPrimary: savedContacts.length === 0,
          },
          db,
        );
        savedContacts.push(linked);
        continue;
      }

      const enrichResv = await creditManager.reserveCredit({
        operation: 'enrich',
        amount: 1,
        workspaceOwnerId: job.workspaceOwnerId,
        jobSlug: job.jobSlug,
        idempotencyKey: `enrich:${job.workspaceOwnerId}:${personId}`,
        fingerprint: personId,
      });

      if (!enrichResv.allowed || !enrichResv.reservationId) {
        quotaHitDuringEnrich = true;
        quotaRetryAt =
          enrichResv.accountInfo?.nextQuotaRenewalDate ??
          new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
        break;
      }

      try {
        const enriched = await prospeo.enrichPerson({
          only_verified_email: cfg.onlyVerifiedEmail,
          enrich_mobile: false,
          only_verified_mobile: false,
          data: { person_id: personId },
        });

        const enrichedPerson = enriched.person;
        const rawEmail = enrichedPerson?.email?.email;
        const normalizedEmail = normalizeContactEmail(rawEmail);
        const verification = mapEmailStatus(enrichedPerson?.email?.status);
        const meetsVerification =
          Boolean(normalizedEmail) &&
          !isIgnoredSystemOrPlaceholderEmail(normalizedEmail!) &&
          (!cfg.onlyVerifiedEmail || verification === 'verified');

        const charged = enriched.freeEnrichment || !meetsVerification ? 0 : 1;
        await creditManager.reconcileCredit({
          reservationId: enrichResv.reservationId,
          actualCredits: charged,
          status: charged === 0 ? 'released' : 'committed',
          metadata: {
            freeEnrichment: enriched.freeEnrichment,
            verification,
          },
        });

        if (!meetsVerification || !normalizedEmail) {
          continue;
        }

        const resolvedCompanyDomain =
          companyDomain ||
          extractPublicCompanyOrigin(enriched.company?.website)?.rootDomain ||
          normalizedEmail.split('@')[1] ||
          null;

        const locationStr = enrichedPerson?.location
          ? [enrichedPerson.location.city, enrichedPerson.location.state, enrichedPerson.location.country]
              .filter(Boolean)
              .join(', ') || null
          : null;

        const saved = await saveDiscoveredContactAndLink(
          {
            workspaceOwnerId: job.workspaceOwnerId,
            outreachJobId: job.id,
            jobSlug: job.jobSlug,
            provider: 'prospeo',
            providerPersonId: enrichedPerson?.person_id || personId,
            fullName:
              enrichedPerson?.full_name ||
              [enrichedPerson?.first_name, enrichedPerson?.last_name].filter(Boolean).join(' ') ||
              null,
            firstName: enrichedPerson?.first_name ?? null,
            lastName: enrichedPerson?.last_name ?? null,
            jobTitle: enrichedPerson?.current_job_title ?? candidate.person.current_job_title ?? null,
            headline: enrichedPerson?.headline ?? candidate.person.headline ?? null,
            companyName: enriched.company?.name ?? job.companyName ?? null,
            companyDomain: resolvedCompanyDomain,
            location: locationStr,
            linkedinUrl: enrichedPerson?.linkedin_url ?? candidate.person.linkedin_url ?? null,
            email: normalizedEmail,
            verificationStatus: verification,
            discoverySource: 'prospeo',
            relevanceClassification: candidate.classification,
            relevanceScore: candidate.score,
            relevanceReason: candidate.reason,
            isPrimary: savedContacts.length === 0,
          },
          db,
        );
        savedContacts.push(saved);
      } catch (err) {
        const code = err instanceof ProspeoClientError ? err.code : 'UPSTREAM_ERROR';
        await creditManager.reconcileCredit({
          reservationId: enrichResv.reservationId,
          actualCredits: 0,
          status: 'released',
          errorCode: code,
        });

        if (err instanceof ProspeoClientError && err.code === 'NO_MATCH') {
          continue;
        }
        if (err instanceof ProspeoClientError && err.code === 'INSUFFICIENT_CREDITS') {
          quotaHitDuringEnrich = true;
          quotaRetryAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          break;
        }
        throw err;
      }
    }

    if (savedContacts.length > 0) {
      await updateOutreachJobStatus(
        job.id,
        'contacts_available',
        { companyDomain, department, discoveredAt: new Date().toISOString() },
        db,
      );
      return {
        status: 'contacts_available',
        contactsSaved: savedContacts.length,
        contacts: savedContacts,
        nextRetryAt: null,
        errorMessage: null,
        usedProspeo: true,
      };
    }

    if (quotaHitDuringEnrich) {
      await updateOutreachJobStatus(
        job.id,
        'quota_exhausted',
        {
          companyDomain,
          department,
          error: 'Prospeo enrichment credits exhausted.',
        },
        db,
      );
      return {
        status: 'quota_exhausted',
        contactsSaved: 0,
        contacts: [],
        nextRetryAt: quotaRetryAt,
        errorMessage: 'Prospeo enrichment quota exhausted.',
        usedProspeo: true,
      };
    }

    await updateOutreachJobStatus(
      job.id,
      'no_contact_found',
      { companyDomain, department, discoveredAt: new Date().toISOString() },
      db,
    );
    return {
      status: 'no_contact_found',
      contactsSaved: 0,
      contacts: [],
      nextRetryAt: null,
      errorMessage: null,
      usedProspeo: true,
    };
  } catch (err) {
    const message =
      err instanceof ProspeoClientError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Contact discovery failed.';
    const isQuota = err instanceof ProspeoClientError && err.code === 'INSUFFICIENT_CREDITS';
    const nextStatus = isQuota ? 'quota_exhausted' : 'failed';
    await updateOutreachJobStatus(
      job.id,
      nextStatus,
      { companyDomain, department, error: message },
      db,
    );
    return {
      status: nextStatus,
      contactsSaved: 0,
      contacts: [],
      nextRetryAt: isQuota ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null,
      errorMessage: message,
      usedProspeo: true,
    };
  }
}
