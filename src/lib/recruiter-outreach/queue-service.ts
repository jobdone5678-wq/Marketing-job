import { createHash } from 'node:crypto';
import { extractPublicCompanyOrigin } from '../cover-letters/company-contacts';
import { getRecruiterOutreachConfig, type RecruiterOutreachConfig } from './config';
import {
  computeCanonicalJobKey,
  upsertOutreachJobIdempotent,
  type OutreachDbClient,
} from './contact-repository';
import {
  runJobContactDiscovery,
  type DiscoveryExecutionResult,
  type DiscoveryServiceOptions,
} from './discovery-service';
import { inferJobDepartment } from './relevance-service';
import type { OutreachAccessContext, OutreachJobRecord } from './types';

export interface RegisterJobInput {
  public_slug: string;
  external_id?: string | null;
  title: string;
  company?: string | null;
  company_slug?: string | null;
  location?: string | null;
  url?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
  description?: string | null;
  category?: string | null;
}

export interface QueueEnqueueResult {
  registered: number;
  enqueued: number;
  skipped: number;
  jobIds: string[];
}

async function getDb(injectedDb?: OutreachDbClient): Promise<OutreachDbClient> {
  if (injectedDb) return injectedDb;
  const admin = await import('@/lib/db/admin');
  return admin.database() as unknown as OutreachDbClient;
}

async function enqueueBackgroundContactDiscovery(
  actorId: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  injectedDb?: OutreachDbClient,
): Promise<string | null> {
  try {
    if (injectedDb && typeof injectedDb.rpc === 'function') {
      const { data } = await injectedDb.rpc('enqueue_task', {
        p_actor: actorId,
        p_kind: 'contact_discovery',
        p_payload: payload,
        p_key: idempotencyKey,
      });
      return data ? String(data) : null;
    }
    if (!injectedDb) {
      const { enqueueTask } = await import('@/lib/tasks/repository');
      const { taskId } = await enqueueTask({
        actorId,
        kind: 'contact_discovery',
        payload,
        key: idempotencyKey,
      });
      return taskId;
    }
  } catch {
    // Queue row in contact_discovery_queue remains durable even if background_tasks RPC is unavailable
  }
  return null;
}

/**
 * Idempotently registers FreeHire jobs for contact discovery and enqueues a persistent
 * discovery task ONLY for newly registered jobs. Safe to call on page loads/refreshes.
 */
export async function registerJobsForDiscovery(
  workspaceOwnerId: string,
  jobs: RegisterJobInput[],
  options?: {
    db?: OutreachDbClient;
    config?: RecruiterOutreachConfig;
    maxJobsPerBatch?: number;
  },
): Promise<QueueEnqueueResult> {
  const cfg = options?.config ?? getRecruiterOutreachConfig();
  if (!cfg.outreachEnabled || !cfg.autoDiscoveryEnabled || jobs.length === 0) {
    return { registered: 0, enqueued: 0, skipped: jobs.length, jobIds: [] };
  }

  const db = await getDb(options?.db);
  const batch = jobs.slice(0, options?.maxJobsPerBatch ?? 10);

  let registered = 0;
  let enqueued = 0;
  let skipped = 0;
  const jobIds: string[] = [];

  for (const item of batch) {
    const slug = item.public_slug?.trim();
    const title = item.title?.trim();
    if (!slug || !title) {
      skipped++;
      continue;
    }

    const companyDomain =
      extractPublicCompanyOrigin(item.apply_url)?.rootDomain ||
      extractPublicCompanyOrigin(item.url)?.rootDomain ||
      extractPublicCompanyOrigin(item.source_url)?.rootDomain ||
      null;
    const department = inferJobDepartment(title, item.category);
    const canonicalKey = computeCanonicalJobKey({
      jobSlug: slug,
      externalId: item.external_id,
      applyUrl: item.apply_url,
      jobUrl: item.url || item.source_url,
      companyName: item.company,
      title,
    });

    const { job, isNew } = await upsertOutreachJobIdempotent(
      workspaceOwnerId,
      {
        jobSlug: slug,
        externalId: item.external_id ?? null,
        title,
        companyName: item.company ?? null,
        companySlug: item.company_slug ?? null,
        companyDomain,
        department,
        location: item.location ?? null,
        jobUrl: item.url || item.source_url || null,
        applyUrl: item.apply_url ?? null,
        descriptionExcerpt: item.description ? item.description.slice(0, 4000) : null,
      },
      db,
    );

    jobIds.push(job.id);
    if (!isNew) {
      skipped++;
      continue;
    }
    registered++;

    // Check if queue entry already exists (prevents duplicate discovery tasks)
    const { data: existingQueue } = await db
      .from('contact_discovery_queue')
      .select('id, status')
      .eq('workspace_owner_id', workspaceOwnerId)
      .eq('canonical_job_key', canonicalKey)
      .maybeSingle();

    if (existingQueue) {
      skipped++;
      continue;
    }

    const taskId = await enqueueBackgroundContactDiscovery(
      workspaceOwnerId,
      {
        outreachJobId: job.id,
        jobSlug: job.jobSlug,
        canonicalJobKey: canonicalKey,
        category: item.category ?? null,
      },
      `discovery:${workspaceOwnerId}:${canonicalKey}`,
      db,
    );

    await db.from('contact_discovery_queue').upsert(
      {
        workspace_owner_id: workspaceOwnerId,
        outreach_job_id: job.id,
        canonical_job_key: canonicalKey,
        job_slug: job.jobSlug,
        background_task_id: taskId,
        status: 'pending',
        attempts: 0,
        max_attempts: 3,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_owner_id,canonical_job_key' },
    );

    enqueued++;
  }

  return { registered, enqueued, skipped, jobIds };
}

/**
 * Executes a `contact_discovery` background task claimed by pg_net webhook or durable worker.
 */
export async function processContactDiscoveryTask(
  task: {
    id: string;
    actor_id: string;
    payload: Record<string, unknown>;
  },
  options?: DiscoveryServiceOptions,
): Promise<Record<string, unknown>> {
  const db = await getDb(options?.db);
  const outreachJobId = String(task.payload.outreachJobId || '');
  const jobSlug = String(task.payload.jobSlug || '');

  if (!outreachJobId && !jobSlug) {
    throw new Error('contact_discovery task missing outreachJobId or jobSlug.');
  }

  const jobQuery = outreachJobId
    ? db
        .from('outreach_jobs')
        .select('*')
        .eq('id', outreachJobId)
        .eq('workspace_owner_id', task.actor_id)
        .maybeSingle()
    : db
        .from('outreach_jobs')
        .select('*')
        .eq('workspace_owner_id', task.actor_id)
        .eq('job_slug', jobSlug)
        .maybeSingle();

  const { data: rawJob } = await jobQuery;
  if (!rawJob) {
    return { skipped: true, reason: 'job_not_found' };
  }

  const jobRow = rawJob as Record<string, unknown>;
  const job: OutreachJobRecord = {
    id: String(jobRow.id),
    workspaceOwnerId: String(jobRow.workspace_owner_id),
    canonicalJobKey: String(jobRow.canonical_job_key),
    jobSlug: String(jobRow.job_slug),
    externalId: jobRow.external_id ? String(jobRow.external_id) : null,
    title: String(jobRow.title),
    companyName: jobRow.company_name ? String(jobRow.company_name) : null,
    companySlug: jobRow.company_slug ? String(jobRow.company_slug) : null,
    companyDomain: jobRow.company_domain ? String(jobRow.company_domain) : null,
    department: jobRow.department ? String(jobRow.department) : null,
    location: jobRow.location ? String(jobRow.location) : null,
    jobUrl: jobRow.job_url ? String(jobRow.job_url) : null,
    applyUrl: jobRow.apply_url ? String(jobRow.apply_url) : null,
    descriptionExcerpt: jobRow.description_excerpt ? String(jobRow.description_excerpt) : null,
    discoveryStatus: String(jobRow.discovery_status || 'pending') as OutreachJobRecord['discoveryStatus'],
    discoveryError: jobRow.discovery_error ? String(jobRow.discovery_error) : null,
    lastDiscoveredAt: jobRow.last_discovered_at ? String(jobRow.last_discovered_at) : null,
    createdAt: String(jobRow.created_at || new Date().toISOString()),
    updatedAt: String(jobRow.updated_at || new Date().toISOString()),
  };

  await db
    .from('contact_discovery_queue')
    .update({
      status: 'processing',
      locked_by: task.id,
      locked_until: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_owner_id', job.workspaceOwnerId)
    .eq('canonical_job_key', job.canonicalJobKey);

  const result = await runJobContactDiscovery(
    {
      job,
      jobDescription: job.descriptionExcerpt,
      category: typeof task.payload.category === 'string' ? task.payload.category : null,
    },
    { ...options, db },
  );

  const queueStatus =
    result.status === 'contacts_available'
      ? 'completed'
      : result.status === 'no_contact_found'
        ? 'no_contact_found'
        : result.status === 'quota_exhausted'
          ? 'quota_exhausted'
          : 'failed';

  await db
    .from('contact_discovery_queue')
    .update({
      status: queueStatus,
      next_retry_at: result.nextRetryAt,
      locked_by: null,
      locked_until: null,
      last_error: result.errorMessage,
      result_summary: {
        contactsSaved: result.contactsSaved,
        usedProspeo: result.usedProspeo,
      },
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_owner_id', job.workspaceOwnerId)
    .eq('canonical_job_key', job.canonicalJobKey);

  return {
    status: result.status,
    contactsSaved: result.contactsSaved,
    usedProspeo: result.usedProspeo,
  };
}

/**
 * Re-queues a specific job or resumes pending/quota-exhausted queue items after quota renewal.
 */
export async function requeueDiscoveryJobs(
  workspaceOwnerId: string,
  options?: {
    jobSlug?: string;
    includeQuotaExhausted?: boolean;
    includeFailed?: boolean;
    db?: OutreachDbClient;
  },
): Promise<{ requeued: number }> {
  const db = await getDb(options?.db);
  const statuses: string[] = ['pending'];
  if (options?.includeQuotaExhausted) statuses.push('quota_exhausted');
  if (options?.includeFailed) statuses.push('failed');

  let query = db
    .from('contact_discovery_queue')
    .select('id, outreach_job_id, job_slug, canonical_job_key, status, attempts, max_attempts')
    .eq('workspace_owner_id', workspaceOwnerId);

  if (options?.jobSlug) {
    query = query.eq('job_slug', options.jobSlug);
  } else {
    query = query.in('status', statuses);
  }

  const { data: rows } = await query.limit(25);
  if (!Array.isArray(rows) || rows.length === 0) {
    return { requeued: 0 };
  }

  let requeued = 0;
  for (const row of rows as Array<Record<string, unknown>>) {
    const attempts = Number(row.attempts) || 0;
    const maxAttempts = Number(row.max_attempts) || 3;
    if (!options?.jobSlug && attempts >= maxAttempts) continue;

    const retryKey = `discovery-retry:${workspaceOwnerId}:${String(row.canonical_job_key)}:${Date.now()}`;
    const taskId = await enqueueBackgroundContactDiscovery(
      workspaceOwnerId,
      {
        outreachJobId: String(row.outreach_job_id),
        jobSlug: String(row.job_slug),
        canonicalJobKey: String(row.canonical_job_key),
      },
      retryKey,
      db,
    );

    await db
      .from('contact_discovery_queue')
      .update({
        status: 'pending',
        background_task_id: taskId,
        next_retry_at: null,
        last_error: null,
        attempts: attempts + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);

    requeued++;
  }

  return { requeued };
}

/**
 * Safely drains a small batch of newly queued pending discovery tasks asynchronously
 * (used inside Next.js `after()` so local/serverless environments without pg_net still
 * execute discovery without blocking page loads or duplicating work with workers).
 */
export async function drainPendingDiscoveryForWorkspace(
  workspaceOwnerId: string,
  limit = 2,
  options?: DiscoveryServiceOptions,
): Promise<number> {
  const db = await getDb(options?.db);
  const { data: pendingRows } = await db
    .from('contact_discovery_queue')
    .select('id, outreach_job_id, job_slug, canonical_job_key')
    .eq('workspace_owner_id', workspaceOwnerId)
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(limit);

  if (!Array.isArray(pendingRows) || pendingRows.length === 0) {
    return 0;
  }

  let processed = 0;
  for (const row of pendingRows as Array<Record<string, unknown>>) {
    // Atomic claim guard so concurrent workers/requests never process the same queue row twice
    const { data: claimed } = await db
      .from('contact_discovery_queue')
      .update({
        status: 'processing',
        locked_by: `inline:${workspaceOwnerId}`,
        locked_until: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id');

    if (!Array.isArray(claimed) || claimed.length === 0) continue;

    try {
      await processContactDiscoveryTask(
        {
          id: `inline:${String(row.id)}`,
          actor_id: workspaceOwnerId,
          payload: {
            outreachJobId: String(row.outreach_job_id),
            jobSlug: String(row.job_slug),
            canonicalJobKey: String(row.canonical_job_key),
          },
        },
        options,
      );
      processed++;
    } catch {
      await db
        .from('contact_discovery_queue')
        .update({
          status: 'failed',
          last_error: 'Background discovery execution failed.',
          locked_by: null,
          locked_until: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
    }
  }

  return processed;
}

function toLookupSlugPart(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/**
 * Directly discovers recruiter contacts and verified emails for a company/domain/role
 * from the Recruiter Outreach page without requiring a pre-imported job posting.
 */
export async function discoverContactsDirect(
  workspaceOwnerId: string,
  input: {
    companyName?: string | null;
    companyDomain?: string | null;
    targetRole?: string | null;
    accessContext?: OutreachAccessContext;
  },
  options?: DiscoveryServiceOptions,
): Promise<{
  job: OutreachJobRecord;
  result: DiscoveryExecutionResult;
}> {
  const db = await getDb(options?.db);
  const normalizedDomain =
    extractPublicCompanyOrigin(input.companyDomain)?.rootDomain ?? null;
  const cleanCompany = input.companyName?.trim() || normalizedDomain || null;
  const cleanRole = input.targetRole?.trim() || 'Recruiter & Talent Acquisition';

  const identitySeed = JSON.stringify({
    company: (cleanCompany || '').toLowerCase(),
    domain: normalizedDomain || '',
    role: cleanRole.toLowerCase(),
  });
  const shortHash = createHash('sha256').update(identitySeed).digest('hex').slice(0, 10);
  const slugBase = toLookupSlugPart(normalizedDomain || cleanCompany || 'company') || 'company';
  const jobSlug = `direct-${slugBase}-${shortHash}`;

  const { job } = await upsertOutreachJobIdempotent(
    workspaceOwnerId,
    {
      jobSlug,
      title: cleanRole,
      companyName: cleanCompany,
      companyDomain: normalizedDomain,
      department: inferJobDepartment(cleanRole),
      jobUrl: normalizedDomain ? `https://${normalizedDomain}` : null,
    },
    db,
  );

  const result = await runJobContactDiscovery(
    {
      job,
      category: cleanRole,
      extraSearchTitles: input.targetRole?.trim() ? [input.targetRole.trim()] : undefined,
    },
    {
      ...options,
      db,
      accessContext: input.accessContext ?? options?.accessContext,
    },
  );

  const queueStatus =
    result.status === 'contacts_available'
      ? 'completed'
      : result.status === 'no_contact_found'
        ? 'no_contact_found'
        : result.status === 'quota_exhausted'
          ? 'quota_exhausted'
          : 'failed';

  await db.from('contact_discovery_queue').upsert(
    {
      workspace_owner_id: workspaceOwnerId,
      outreach_job_id: job.id,
      canonical_job_key: job.canonicalJobKey,
      job_slug: job.jobSlug,
      status: queueStatus,
      attempts: 1,
      max_attempts: 3,
      next_retry_at: result.nextRetryAt,
      last_error: result.errorMessage,
      result_summary: {
        contactsSaved: result.contactsSaved,
        usedProspeo: result.usedProspeo,
        directLookup: true,
      },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'workspace_owner_id,canonical_job_key' },
  );

  return { job, result };
}
