import { createHash } from 'node:crypto';
import { getRecruiterOutreachConfig } from './config';
import { canAccessContactByPolicy, deriveLicensePolicy, filterAuthorizedRecords } from './access-policy';
import type {
  DiscoveryQueueItem,
  DiscoveryQueueStatus,
  DiscoverySource,
  JobDiscoveryStatus,
  OutreachAccessContext,
  OutreachDashboardContactItem,
  OutreachJobRecord,
  OutreachMessageStatus,
  OutreachSummaryStats,
  RecruiterContactRecord,
  RelevanceClassification,
  VerificationStatus,
} from './types';

export interface OutreachDbQuery {
  select: (cols?: string) => OutreachDbQuery;
  eq: (col: string, val: unknown) => OutreachDbQuery;
  ilike: (col: string, val: unknown) => OutreachDbQuery;
  in: (col: string, vals: unknown[]) => OutreachDbQuery;
  not: (col: string, op: string, val: unknown) => OutreachDbQuery;
  gte: (col: string, val: unknown) => OutreachDbQuery;
  order: (col: string, opts?: { ascending?: boolean }) => OutreachDbQuery;
  limit: (n: number) => OutreachDbQuery;
  insert: (values: Record<string, unknown>) => OutreachDbQuery;
  update: (values: Record<string, unknown>) => OutreachDbQuery;
  upsert: (values: Record<string, unknown>, opts?: { onConflict?: string }) => OutreachDbQuery;
  single: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
  maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
  then: PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>['then'];
}

export interface OutreachDbClient {
  from: (table: string) => OutreachDbQuery;
  rpc?: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
}

async function getDb(injectedDb?: OutreachDbClient): Promise<OutreachDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as OutreachDbClient;
}

export function computeCanonicalJobKey(input: {
  jobSlug?: string | null;
  externalId?: string | null;
  applyUrl?: string | null;
  jobUrl?: string | null;
  companyName?: string | null;
  title?: string | null;
}): string {
  const slug = input.jobSlug?.trim().toLowerCase();
  if (slug) {
    return `job:${slug}`;
  }
  const externalId = input.externalId?.trim().toLowerCase();
  if (externalId) {
    return `ext:${externalId}`;
  }
  const rawIdentity = JSON.stringify({
    applyUrl: input.applyUrl?.trim().toLowerCase() || null,
    jobUrl: input.jobUrl?.trim().toLowerCase() || null,
    companyName: input.companyName?.trim().toLowerCase() || null,
    title: input.title?.trim().toLowerCase() || null,
  });
  return `hash:${createHash('sha256').update(rawIdentity).digest('hex').slice(0, 24)}`;
}

function mapJobRow(row: Record<string, unknown>): OutreachJobRecord {
  return {
    id: String(row.id),
    workspaceOwnerId: String(row.workspace_owner_id),
    canonicalJobKey: String(row.canonical_job_key),
    jobSlug: String(row.job_slug),
    externalId: row.external_id ? String(row.external_id) : null,
    title: String(row.title),
    companyName: row.company_name ? String(row.company_name) : null,
    companySlug: row.company_slug ? String(row.company_slug) : null,
    companyDomain: row.company_domain ? String(row.company_domain) : null,
    department: row.department ? String(row.department) : null,
    location: row.location ? String(row.location) : null,
    jobUrl: row.job_url ? String(row.job_url) : null,
    applyUrl: row.apply_url ? String(row.apply_url) : null,
    descriptionExcerpt: row.description_excerpt ? String(row.description_excerpt) : null,
    discoveryStatus: String(row.discovery_status || 'pending') as JobDiscoveryStatus,
    discoveryError: row.discovery_error ? String(row.discovery_error) : null,
    lastDiscoveredAt: row.last_discovered_at ? String(row.last_discovered_at) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

function mapContactRow(row: Record<string, unknown>): RecruiterContactRecord {
  return {
    id: String(row.id),
    workspaceOwnerId: String(row.workspace_owner_id),
    provider: String(row.provider || 'internal'),
    providerPersonId: row.provider_person_id ? String(row.provider_person_id) : null,
    fullName: row.full_name ? String(row.full_name) : null,
    firstName: row.first_name ? String(row.first_name) : null,
    lastName: row.last_name ? String(row.last_name) : null,
    jobTitle: row.job_title ? String(row.job_title) : null,
    headline: row.headline ? String(row.headline) : null,
    companyName: row.company_name ? String(row.company_name) : null,
    companyDomain: row.company_domain ? String(row.company_domain) : null,
    location: row.location ? String(row.location) : null,
    linkedinUrl: row.linkedin_url ? String(row.linkedin_url) : null,
    email: row.email ? String(row.email) : null,
    verificationStatus: String(row.verification_status || 'unknown') as VerificationStatus,
    discoverySource: String(row.discovery_source || 'job_description') as DiscoverySource,
    relevanceClassification: String(
      row.relevance_classification || 'UNVERIFIED',
    ) as RelevanceClassification,
    licensePolicy: String(row.license_policy || 'public_posting') as RecruiterContactRecord['licensePolicy'],
    discoveredAt: String(row.discovered_at || row.created_at || new Date().toISOString()),
    lastVerifiedAt: row.last_verified_at ? String(row.last_verified_at) : null,
    retentionExpiresAt: row.retention_expires_at ? String(row.retention_expires_at) : null,
  };
}

function isContactRetentionValid(row: { retention_expires_at?: unknown }): boolean {
  if (!row.retention_expires_at) return true;
  const expiresMs = Date.parse(String(row.retention_expires_at));
  return !Number.isFinite(expiresMs) || expiresMs > Date.now();
}

export async function upsertOutreachJobIdempotent(
  workspaceOwnerId: string,
  input: {
    jobSlug: string;
    externalId?: string | null;
    title: string;
    companyName?: string | null;
    companySlug?: string | null;
    companyDomain?: string | null;
    department?: string | null;
    location?: string | null;
    jobUrl?: string | null;
    applyUrl?: string | null;
    descriptionExcerpt?: string | null;
  },
  injectedDb?: OutreachDbClient,
): Promise<{ job: OutreachJobRecord; isNew: boolean }> {
  const db = await getDb(injectedDb);
  const canonicalKey = computeCanonicalJobKey({
    jobSlug: input.jobSlug,
    externalId: input.externalId,
    applyUrl: input.applyUrl,
    jobUrl: input.jobUrl,
    companyName: input.companyName,
    title: input.title,
  });

  const { data: existing } = await db
    .from('outreach_jobs')
    .select('*')
    .eq('workspace_owner_id', workspaceOwnerId)
    .eq('canonical_job_key', canonicalKey)
    .maybeSingle();

  if (existing) {
    return { job: mapJobRow(existing as Record<string, unknown>), isNew: false };
  }

  const nowIso = new Date().toISOString();
  const payload = {
    workspace_owner_id: workspaceOwnerId,
    canonical_job_key: canonicalKey,
    job_slug: input.jobSlug,
    external_id: input.externalId ?? null,
    title: input.title.slice(0, 300),
    company_name: input.companyName ?? null,
    company_slug: input.companySlug ?? null,
    company_domain: input.companyDomain ?? null,
    department: input.department ?? null,
    location: input.location ?? null,
    job_url: input.jobUrl ?? null,
    apply_url: input.applyUrl ?? null,
    description_excerpt: input.descriptionExcerpt ? input.descriptionExcerpt.slice(0, 4000) : null,
    discovery_status: 'pending',
    created_at: nowIso,
    updated_at: nowIso,
  };

  const { data: inserted, error } = await db
    .from('outreach_jobs')
    .upsert(payload, { onConflict: 'workspace_owner_id,canonical_job_key' })
    .select('*')
    .maybeSingle();

  if (error || !inserted) {
    const { data: refetch } = await db
      .from('outreach_jobs')
      .select('*')
      .eq('workspace_owner_id', workspaceOwnerId)
      .eq('canonical_job_key', canonicalKey)
      .maybeSingle();
    if (refetch) {
      return { job: mapJobRow(refetch as Record<string, unknown>), isNew: false };
    }
    throw new Error('Could not register job for contact discovery.');
  }

  return { job: mapJobRow(inserted as Record<string, unknown>), isNew: true };
}

export async function updateOutreachJobStatus(
  jobId: string,
  status: JobDiscoveryStatus,
  details?: {
    companyDomain?: string | null;
    department?: string | null;
    error?: string | null;
    discoveredAt?: string | null;
  },
  injectedDb?: OutreachDbClient,
): Promise<void> {
  const db = await getDb(injectedDb);
  const updates: Record<string, unknown> = {
    discovery_status: status,
    discovery_error: details?.error ?? null,
    updated_at: new Date().toISOString(),
  };
  if (details?.companyDomain !== undefined) updates.company_domain = details.companyDomain;
  if (details?.department !== undefined) updates.department = details.department;
  if (details?.discoveredAt !== undefined) updates.last_discovered_at = details.discoveredAt;

  await db.from('outreach_jobs').update(updates).eq('id', jobId);
}

export async function saveDiscoveredContactAndLink(
  input: {
    workspaceOwnerId: string;
    outreachJobId: string;
    jobSlug: string;
    provider: string;
    providerPersonId?: string | null;
    fullName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    jobTitle?: string | null;
    headline?: string | null;
    companyName?: string | null;
    companyDomain?: string | null;
    location?: string | null;
    linkedinUrl?: string | null;
    email: string;
    verificationStatus: VerificationStatus;
    discoverySource: DiscoverySource;
    relevanceClassification: RelevanceClassification;
    relevanceScore: number;
    relevanceReason?: string | null;
    isPrimary?: boolean;
  },
  injectedDb?: OutreachDbClient,
): Promise<RecruiterContactRecord> {
  const db = await getDb(injectedDb);
  const cfg = getRecruiterOutreachConfig();
  const normalizedEmail = input.email.trim().toLowerCase();
  const licensePolicy = deriveLicensePolicy(input.discoverySource);
  const nowIso = new Date().toISOString();
  const retentionExpiresAt =
    input.discoverySource === 'prospeo'
      ? new Date(Date.now() + cfg.retentionDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  let existingRow: Record<string, unknown> | null = null;
  if (input.providerPersonId) {
    const { data } = await db
      .from('recruiter_contacts')
      .select('*')
      .eq('workspace_owner_id', input.workspaceOwnerId)
      .eq('provider', input.provider)
      .eq('provider_person_id', input.providerPersonId)
      .maybeSingle();
    existingRow = (data as Record<string, unknown> | null) ?? null;
  }

  if (!existingRow) {
    const { data: emailMatchRows } = await db
      .from('recruiter_contacts')
      .select('*')
      .eq('workspace_owner_id', input.workspaceOwnerId)
      .ilike('email', normalizedEmail)
      .limit(1);
    existingRow =
      Array.isArray(emailMatchRows) && emailMatchRows.length > 0
        ? (emailMatchRows[0] as Record<string, unknown>)
        : null;
  }

  let contactRecord: RecruiterContactRecord;

  if (existingRow) {
    const existingPolicy = String(existingRow.license_policy || 'public_posting');
    const nextPolicy =
      existingPolicy === 'public_posting' && licensePolicy === 'prospeo_restricted'
        ? 'public_posting'
        : licensePolicy;
    const { data: updated, error } = await db
      .from('recruiter_contacts')
      .update({
        full_name: input.fullName ?? existingRow.full_name ?? null,
        first_name: input.firstName ?? existingRow.first_name ?? null,
        last_name: input.lastName ?? existingRow.last_name ?? null,
        job_title: input.jobTitle ?? existingRow.job_title ?? null,
        headline: input.headline ?? existingRow.headline ?? null,
        company_name: input.companyName ?? existingRow.company_name ?? null,
        company_domain: input.companyDomain ?? existingRow.company_domain ?? null,
        location: input.location ?? existingRow.location ?? null,
        linkedin_url: input.linkedinUrl ?? existingRow.linkedin_url ?? null,
        verification_status:
          input.verificationStatus === 'verified'
            ? 'verified'
            : String(existingRow.verification_status || input.verificationStatus),
        license_policy: nextPolicy,
        last_verified_at: input.verificationStatus === 'verified' ? nowIso : existingRow.last_verified_at ?? null,
        retention_expires_at: retentionExpiresAt ?? existingRow.retention_expires_at ?? null,
        updated_at: nowIso,
      })
      .eq('id', existingRow.id)
      .select('*')
      .maybeSingle();
    if (error || !updated) {
      contactRecord = mapContactRow(existingRow);
    } else {
      contactRecord = mapContactRow(updated as Record<string, unknown>);
    }
  } else {
    const { data: inserted, error } = await db
      .from('recruiter_contacts')
      .insert({
        workspace_owner_id: input.workspaceOwnerId,
        provider: input.provider,
        provider_person_id: input.providerPersonId ?? null,
        full_name: input.fullName ?? null,
        first_name: input.firstName ?? null,
        last_name: input.lastName ?? null,
        job_title: input.jobTitle ?? null,
        headline: input.headline ?? null,
        company_name: input.companyName ?? null,
        company_domain: input.companyDomain ?? null,
        location: input.location ?? null,
        linkedin_url: input.linkedinUrl ?? null,
        email: normalizedEmail,
        verification_status: input.verificationStatus,
        discovery_source: input.discoverySource,
        relevance_classification: input.relevanceClassification,
        license_policy: licensePolicy,
        discovered_at: nowIso,
        last_verified_at: input.verificationStatus === 'verified' ? nowIso : null,
        retention_expires_at: retentionExpiresAt,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();

    if (error || !inserted) {
      throw new Error('Failed to persist recruiter contact.');
    }
    contactRecord = mapContactRow(inserted as Record<string, unknown>);
  }

  await db.from('job_recruiter_contacts').upsert(
    {
      workspace_owner_id: input.workspaceOwnerId,
      outreach_job_id: input.outreachJobId,
      job_slug: input.jobSlug,
      recruiter_contact_id: contactRecord.id,
      relevance_classification: input.relevanceClassification,
      relevance_score: input.relevanceScore,
      relevance_reason: input.relevanceReason ?? null,
      is_primary: Boolean(input.isPrimary),
      updated_at: nowIso,
    },
    { onConflict: 'workspace_owner_id,job_slug,recruiter_contact_id' },
  );

  return contactRecord;
}

export async function findReusableCompanyContacts(
  ctx: OutreachAccessContext,
  input: { companyDomain?: string | null; companyName?: string | null },
  injectedDb?: OutreachDbClient,
): Promise<RecruiterContactRecord[]> {
  const db = await getDb(injectedDb);
  if (!input.companyDomain && !input.companyName) return [];

  let rows: Record<string, unknown>[] = [];
  if (input.companyDomain) {
    const { data } = await db
      .from('recruiter_contacts')
      .select('*')
      .eq('workspace_owner_id', ctx.userId)
      .ilike('company_domain', input.companyDomain.trim().toLowerCase())
      .order('discovered_at', { ascending: false })
      .limit(10);
    if (Array.isArray(data)) rows = data as Record<string, unknown>[];
  } else if (input.companyName) {
    const { data } = await db
      .from('recruiter_contacts')
      .select('*')
      .eq('workspace_owner_id', ctx.userId)
      .ilike('company_name', input.companyName.trim())
      .order('discovered_at', { ascending: false })
      .limit(10);
    if (Array.isArray(data)) rows = data as Record<string, unknown>[];
  }

  const valid = rows.filter(isContactRetentionValid).map(mapContactRow);
  return filterAuthorizedRecords(ctx, valid);
}

export async function findCachedProspeoPerson(
  workspaceOwnerId: string,
  providerPersonId: string,
  injectedDb?: OutreachDbClient,
): Promise<RecruiterContactRecord | null> {
  const db = await getDb(injectedDb);
  const { data } = await db
    .from('recruiter_contacts')
    .select('*')
    .eq('workspace_owner_id', workspaceOwnerId)
    .eq('provider', 'prospeo')
    .eq('provider_person_id', providerPersonId)
    .maybeSingle();
  if (!data || !isContactRetentionValid(data as Record<string, unknown>)) {
    return null;
  }
  return mapContactRow(data as Record<string, unknown>);
}

export async function getAuthorizedContactsForJob(
  ctx: OutreachAccessContext,
  jobSlug: string,
  injectedDb?: OutreachDbClient,
): Promise<
  Array<{
    contact: RecruiterContactRecord;
    relevanceClassification: RelevanceClassification;
    relevanceScore: number;
    relevanceReason: string | null;
  }>
> {
  const db = await getDb(injectedDb);
  const { data: links } = await db
    .from('job_recruiter_contacts')
    .select('*, recruiter_contacts(*)')
    .eq('workspace_owner_id', ctx.userId)
    .eq('job_slug', jobSlug)
    .order('relevance_score', { ascending: false });

  if (!Array.isArray(links)) return [];

  const results: Array<{
    contact: RecruiterContactRecord;
    relevanceClassification: RelevanceClassification;
    relevanceScore: number;
    relevanceReason: string | null;
  }> = [];

  for (const rawLink of links) {
    const link = rawLink as Record<string, unknown>;
    const rawContact = link.recruiter_contacts as Record<string, unknown> | null;
    if (!rawContact || !isContactRetentionValid(rawContact)) continue;
    const contact = mapContactRow(rawContact);
    if (!canAccessContactByPolicy(ctx, contact)) continue;

    results.push({
      contact,
      relevanceClassification: String(
        link.relevance_classification || contact.relevanceClassification,
      ) as RelevanceClassification,
      relevanceScore: Number(link.relevance_score) || 0,
      relevanceReason: link.relevance_reason ? String(link.relevance_reason) : null,
    });
  }

  return results;
}

export async function getJobDiscoveryStatusMap(
  workspaceOwnerId: string,
  jobSlugs: string[],
  injectedDb?: OutreachDbClient,
): Promise<Record<string, { status: JobDiscoveryStatus; contactCount: number }>> {
  const cleanSlugs = Array.from(new Set(jobSlugs.map((s) => s.trim()).filter(Boolean)));
  if (cleanSlugs.length === 0) return {};
  const db = await getDb(injectedDb);

  const [{ data: jobs }, { data: links }] = await Promise.all([
    db
      .from('outreach_jobs')
      .select('job_slug, discovery_status')
      .eq('workspace_owner_id', workspaceOwnerId)
      .in('job_slug', cleanSlugs),
    db
      .from('job_recruiter_contacts')
      .select('job_slug, recruiter_contacts(license_policy, discovery_source, retention_expires_at)')
      .eq('workspace_owner_id', workspaceOwnerId)
      .in('job_slug', cleanSlugs),
  ]);

  const counts = new Map<string, number>();
  if (Array.isArray(links)) {
    for (const row of links as Array<Record<string, unknown>>) {
      const slug = String(row.job_slug || '');
      const rc = row.recruiter_contacts as Record<string, unknown> | null;
      if (!slug || !rc || !isContactRetentionValid(rc)) continue;
      counts.set(slug, (counts.get(slug) || 0) + 1);
    }
  }

  const out: Record<string, { status: JobDiscoveryStatus; contactCount: number }> = {};
  if (Array.isArray(jobs)) {
    for (const row of jobs as Array<Record<string, unknown>>) {
      const slug = String(row.job_slug || '');
      if (!slug) continue;
      out[slug] = {
        status: String(row.discovery_status || 'pending') as JobDiscoveryStatus,
        contactCount: counts.get(slug) || 0,
      };
    }
  }
  return out;
}

export async function getOutreachDashboardData(
  ctx: OutreachAccessContext,
  options?: {
    jobSlug?: string;
    company?: string;
    source?: string;
    verification?: string;
    relevance?: string;
    status?: string;
    db?: OutreachDbClient;
  },
): Promise<{
  stats: OutreachSummaryStats;
  contacts: OutreachDashboardContactItem[];
  jobs: OutreachJobRecord[];
  queue: DiscoveryQueueItem[];
  suppressedEmails: string[];
}> {
  const db = await getDb(options?.db);

  const [jobsRes, linksRes, queueRes, messagesRes, suppressionRes] = await Promise.all([
    db
      .from('outreach_jobs')
      .select('*')
      .eq('workspace_owner_id', ctx.userId)
      .order('updated_at', { ascending: false })
      .limit(200),
    db
      .from('job_recruiter_contacts')
      .select('*, recruiter_contacts(*), outreach_jobs(title, company_name, company_domain, job_url, apply_url)')
      .eq('workspace_owner_id', ctx.userId)
      .order('updated_at', { ascending: false })
      .limit(300),
    db
      .from('contact_discovery_queue')
      .select('*, outreach_jobs(title, company_name, company_domain)')
      .eq('workspace_owner_id', ctx.userId)
      .order('updated_at', { ascending: false })
      .limit(200),
    db
      .from('recruiter_outreach_messages')
      .select('*')
      .eq('owner_id', ctx.userId)
      .order('updated_at', { ascending: false })
      .limit(300),
    db
      .from('contact_suppression_list')
      .select('email')
      .eq('owner_id', ctx.userId),
  ]);

  const jobs = Array.isArray(jobsRes?.data)
    ? (jobsRes.data as Record<string, unknown>[]).map(mapJobRow)
    : [];

  const suppressedSet = new Set<string>(
    Array.isArray(suppressionRes?.data)
      ? (suppressionRes.data as Array<{ email?: string }>)
          .map((r) => (r.email || '').trim().toLowerCase())
          .filter(Boolean)
      : [],
  );

  const messages = Array.isArray(messagesRes?.data)
    ? (messagesRes.data as Array<Record<string, unknown>>)
    : [];

  const messageByContactAndJob = new Map<string, Record<string, unknown>>();
  const messageByEmailAndJob = new Map<string, Record<string, unknown>>();
  for (const m of messages) {
    const slug = String(m.job_slug || '');
    if (m.recruiter_contact_id) {
      const key = `${slug}::${String(m.recruiter_contact_id)}`;
      if (!messageByContactAndJob.has(key)) messageByContactAndJob.set(key, m);
    }
    if (m.recipient_email) {
      const emailKey = `${slug}::${String(m.recipient_email).trim().toLowerCase()}`;
      if (!messageByEmailAndJob.has(emailKey)) messageByEmailAndJob.set(emailKey, m);
    }
  }

  const allContacts: OutreachDashboardContactItem[] = [];
  if (Array.isArray(linksRes?.data)) {
    for (const rawLink of linksRes.data as Array<Record<string, unknown>>) {
      const rawContact = rawLink.recruiter_contacts as Record<string, unknown> | null;
      if (!rawContact || !isContactRetentionValid(rawContact)) continue;
      const contact = mapContactRow(rawContact);

      // Strictly enforce Prospeo licensing: never return restricted contacts/emails to unauthorized external users
      if (!canAccessContactByPolicy(ctx, contact)) {
        continue;
      }

      const jobMeta = (rawLink.outreach_jobs as Record<string, unknown> | null) ?? {};
      const jobSlug = String(rawLink.job_slug || '');
      const emailLower = (contact.email || '').trim().toLowerCase();
      const matchedMsg =
        messageByContactAndJob.get(`${jobSlug}::${contact.id}`) ??
        (emailLower ? messageByEmailAndJob.get(`${jobSlug}::${emailLower}`) : undefined) ??
        null;

      const isSuppressed = Boolean(emailLower && suppressedSet.has(emailLower));
      let outreachStatus: OutreachMessageStatus = matchedMsg
        ? (String(matchedMsg.status) as OutreachMessageStatus)
        : 'NOT_CONTACTED';
      if (isSuppressed && outreachStatus !== 'SENT' && outreachStatus !== 'REPLIED') {
        outreachStatus = 'SUPPRESSED';
      }

      allContacts.push({
        associationId: String(rawLink.id),
        contactId: contact.id,
        jobSlug,
        jobTitle: String(jobMeta.title || matchedMsg?.job_title || jobSlug),
        companyName: (jobMeta.company_name ? String(jobMeta.company_name) : contact.companyName) ?? null,
        companyDomain:
          (jobMeta.company_domain ? String(jobMeta.company_domain) : contact.companyDomain) ?? null,
        jobUrl: jobMeta.job_url ? String(jobMeta.job_url) : null,
        applyUrl: jobMeta.apply_url ? String(jobMeta.apply_url) : null,
        recruiterName: contact.fullName,
        designation: contact.jobTitle || contact.headline,
        email: contact.email,
        emailRedacted: false,
        verificationStatus: contact.verificationStatus,
        discoverySource: contact.discoverySource,
        relevanceClassification: String(
          rawLink.relevance_classification || contact.relevanceClassification,
        ) as RelevanceClassification,
        relevanceScore: Number(rawLink.relevance_score) || 0,
        relevanceReason: rawLink.relevance_reason ? String(rawLink.relevance_reason) : null,
        licensePolicy: contact.licensePolicy,
        discoveredAt: contact.discoveredAt,
        outreachStatus,
        outreachMessageId: matchedMsg ? String(matchedMsg.id) : null,
        gmailDraftId: matchedMsg?.gmail_draft_id ? String(matchedMsg.gmail_draft_id) : null,
        gmailMessageId: matchedMsg?.gmail_message_id ? String(matchedMsg.gmail_message_id) : null,
        gmailThreadId: matchedMsg?.gmail_thread_id ? String(matchedMsg.gmail_thread_id) : null,
        subject: matchedMsg?.subject ? String(matchedMsg.subject) : null,
        bodyText: matchedMsg?.body_text ? String(matchedMsg.body_text) : null,
        sentAt: matchedMsg?.sent_at ? String(matchedMsg.sent_at) : null,
        repliedAt: matchedMsg?.replied_at ? String(matchedMsg.replied_at) : null,
        replySnippet: matchedMsg?.reply_snippet ? String(matchedMsg.reply_snippet) : null,
        lastError: matchedMsg?.last_error ? String(matchedMsg.last_error) : null,
        suppressed: isSuppressed,
      });
    }
  }

  // Also surface user outreach messages (e.g. manual recipients) not tied to a job_recruiter_contacts row
  const linkedMessageIds = new Set(
    allContacts.map((c) => c.outreachMessageId).filter((id): id is string => Boolean(id)),
  );
  for (const m of messages) {
    const id = String(m.id);
    if (linkedMessageIds.has(id)) continue;
    // Skip any message whose recipient matches a prospeo_restricted contact when unauthorized
    if (m.recruiter_contact_id && !ctx.canAccessProspeo) continue;
    allContacts.push({
      associationId: `msg:${id}`,
      contactId: m.recruiter_contact_id ? String(m.recruiter_contact_id) : id,
      jobSlug: String(m.job_slug),
      jobTitle: String(m.job_title),
      companyName: m.company_name ? String(m.company_name) : null,
      companyDomain: null,
      jobUrl: null,
      applyUrl: null,
      recruiterName: m.recipient_name ? String(m.recipient_name) : null,
      designation: 'Manual / Outreach Contact',
      email: m.recipient_email ? String(m.recipient_email) : null,
      emailRedacted: false,
      verificationStatus: 'unknown',
      discoverySource: 'manual',
      relevanceClassification: 'UNVERIFIED',
      relevanceScore: 0,
      relevanceReason: null,
      licensePolicy: 'user_entered',
      discoveredAt: String(m.created_at || new Date().toISOString()),
      outreachStatus: String(m.status) as OutreachMessageStatus,
      outreachMessageId: id,
      gmailDraftId: m.gmail_draft_id ? String(m.gmail_draft_id) : null,
      gmailMessageId: m.gmail_message_id ? String(m.gmail_message_id) : null,
      gmailThreadId: m.gmail_thread_id ? String(m.gmail_thread_id) : null,
      subject: m.subject ? String(m.subject) : null,
      bodyText: m.body_text ? String(m.body_text) : null,
      sentAt: m.sent_at ? String(m.sent_at) : null,
      repliedAt: m.replied_at ? String(m.replied_at) : null,
      replySnippet: m.reply_snippet ? String(m.reply_snippet) : null,
      lastError: m.last_error ? String(m.last_error) : null,
      suppressed: m.recipient_email
        ? suppressedSet.has(String(m.recipient_email).trim().toLowerCase())
        : false,
    });
  }

  const queue: DiscoveryQueueItem[] = Array.isArray(queueRes?.data)
    ? (queueRes.data as Array<Record<string, unknown>>).map((row) => {
        const jobMeta = (row.outreach_jobs as Record<string, unknown> | null) ?? {};
        return {
          id: String(row.id),
          jobSlug: String(row.job_slug),
          jobTitle: String(jobMeta.title || row.job_slug),
          companyName: jobMeta.company_name ? String(jobMeta.company_name) : null,
          companyDomain: jobMeta.company_domain ? String(jobMeta.company_domain) : null,
          status: String(row.status || 'pending') as DiscoveryQueueStatus,
          attempts: Number(row.attempts) || 0,
          maxAttempts: Number(row.max_attempts) || 3,
          nextRetryAt: row.next_retry_at ? String(row.next_retry_at) : null,
          lastError: row.last_error ? String(row.last_error) : null,
          updatedAt: String(row.updated_at || new Date().toISOString()),
          createdAt: String(row.created_at || new Date().toISOString()),
        };
      })
    : [];

  const stats: OutreachSummaryStats = {
    totalRelevantJobs: jobs.length,
    contactsAvailable: allContacts.length,
    discoveryPending: queue.filter(
      (q) => q.status === 'pending' || q.status === 'processing' || q.status === 'quota_exhausted',
    ).length,
    draftsReady: messages.filter(
      (m) => m.status === 'DRAFT' || m.status === 'READY_TO_SEND',
    ).length,
    emailsSent: messages.filter((m) => m.status === 'SENT' || m.status === 'REPLIED').length,
    repliesReceived: messages.filter((m) => m.status === 'REPLIED').length,
  };

  let filtered = allContacts;
  if (options?.jobSlug) {
    const slugTarget = options.jobSlug.trim().toLowerCase();
    filtered = filtered.filter((c) => c.jobSlug.toLowerCase() === slugTarget);
  }
  if (options?.company) {
    const co = options.company.trim().toLowerCase();
    filtered = filtered.filter(
      (c) =>
        (c.companyName || '').toLowerCase().includes(co) ||
        (c.companyDomain || '').toLowerCase().includes(co),
    );
  }
  if (options?.source) {
    filtered = filtered.filter((c) => c.discoverySource === options.source);
  }
  if (options?.verification) {
    filtered = filtered.filter((c) => c.verificationStatus === options.verification);
  }
  if (options?.relevance) {
    filtered = filtered.filter((c) => c.relevanceClassification === options.relevance);
  }
  if (options?.status) {
    filtered = filtered.filter((c) => c.outreachStatus === options.status);
  }

  return {
    stats,
    contacts: filtered,
    jobs,
    queue,
    suppressedEmails: Array.from(suppressedSet),
  };
}
