import { APPLICATION_RECEIPT_WEBHOOK, HIRE_ORIGIN } from './auth';
import { planRefusedFrom } from './planRefused';
import type { ApplicationReceipt, CapturedPosting } from './applicationCapture';
import type { PlanApiRequest, PlanApiResponse, ChooseApiRequest, ChooseApiResponse } from '../../src/lib/ai/autofill-api-types';
export type { PlanApiRequest, PlanApiResponse, ChooseApiRequest, ChooseApiResponse };
import { parseDemographicPreferences, type DemographicPreferences } from '../../src/lib/profile/demographic-preferences';
import {
  autofillTokenKey,
  readAutofillCache,
  writeAutofillCache,
  type AutofillSessionProfileResponse,
} from './autofillProfileCache';

/** Hosts whose /jobs/<slug> pages we recognise as NextKinHR job postings.
 *
 * nextkinhr.dev stays on purpose: it is the pre-migration domain, and a user can
 * still land on one of its job pages from an old link or bookmark. This list
 * recognises what a tab might show, so it must outlive the canonical domain. */
const JOB_HOSTS = new Set([
  'freehire.me',
  'www.freehire.me',
  'freehire.dev',
  'nextkinhr.com',
  'www.nextkinhr.com',
  'nextkinhr.dev',
  'localhost',
]);

/** Whether a page's origin is NextKinHR's own (or the FreeHire job catalog origins): its
 *  settings and profile forms are not an application to read, fill or ask "did you submit" about. */
export function isNextkinhrOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      ['freehire.me', 'www.freehire.me', 'freehire.dev', 'nextkinhr.com', 'www.nextkinhr.com', 'nextkinhr.dev'].includes(
        url.hostname,
      ) || url.origin === new URL(HIRE_ORIGIN).origin
    );
  } catch {
    return false;
  }
}

/**
 * Returns the catalog job slug for a page URL, or null if the URL is not a
 * recognized job posting. Pure over its input.
 */
export function nextkinhrSlugFromUrl(rawUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!JOB_HOSTS.has(u.hostname)) return null;
  const m = u.pathname.match(/^\/jobs\/([^/]+)\/?$/);
  return m ? (m[1] ?? null) : null;
}

/** FreeHire's company-logo proxy URL for a company name (404s → placeholder). */
export function companyLogoUrl(company: string): string | null {
  const c = company.trim();
  return c ? `https://logo.freehire.me/${encodeURIComponent(c)}` : null;
}

/** The slice of a NextKinHR job the card renders. Facet fields mirror
 *  internal/jobview.Job's wire shape (see internal/jobview/AGENTS.md) — the
 *  handler already serves them on GET /jobs/{slug}, so no backend change was
 *  needed to read them here, only to widen this projection. */
export interface NextkinhrJob {
  public_slug: string;
  title: string;
  company: string;
  location: string;
  posted_at?: string | null;
  work_mode?: string;
  regions?: string[];
  countries?: string[];
  enrichment?: {
    category?: string;
    seniority?: string;
  };
}

/** One evaluated hard-constraint requirement (location/work-mode, work
 *  authorization, experience, education, language, certification) — mirrors
 *  internal/hardconstraint.Blocker's wire shape. `reason` is already a
 *  complete, human-readable sentence; `met` is true when the CV/profile
 *  satisfies it (kept so the UI can show a checkmark, not just warnings). */
export interface Blocker {
  category: string;
  severity: 'hard' | 'medium' | 'soft';
  score_cap: number;
  reason: string;
  action: string;
  met: boolean;
}

/** Deterministic skill-coverage match against the signed-in user's profile,
 *  plus — for a catalog job (`getMatch`) — the deterministic hard-constraint
 *  blockers for the same job, both computed without any LLM call. `blockers`
 *  is absent on an ad-hoc match (`getMatchText`, for a page with no catalog
 *  slug): that endpoint answers straight from `jobmatch.Compute`, which never
 *  carries blockers. */
export interface JobMatch {
  coverage_percent: number;
  total: number;
  matched: string[];
  adjacent: { skill: string }[];
  missing: string[];
  blockers?: Blocker[];
}

/** Split blockers for display: unmet first (hardest — lowest score_cap —
 *  first), then met. Pure, mirrors web's partitionBlockers (web/src/lib/jobMatch.ts)
 *  — duplicated rather than imported since the extension has no shared
 *  import path into the web app's source. */
export function partitionBlockers(blockers: Blocker[] | undefined): { unmet: Blocker[]; met: Blocker[] } {
  const all = blockers ?? [];
  const unmet = all.filter((b) => !b.met).toSorted((a, b) => a.score_cap - b.score_cap);
  const met = all.filter((b) => b.met);
  return { unmet, met };
}

/**
 * What a failed call tells the user. hire answers `{"error": "<why>"}`, and that
 * sentence is the whole diagnosis: `/me/autofill/run` alone returns 409 for two
 * unrelated states — no browser attached, no form on the page — so a bare status
 * collapses them into one line nobody can act on. A run that failed on OUR side
 * (the gateway, our own deadline, an answer we could not read) is a 500 carrying
 * the generic sentence instead, deliberately: those used to arrive here as a 409
 * printing our internals at someone who could do nothing about them.
 * The status still travels for a bug report; the path only stands in when the
 * body says nothing, as a proxy's HTML error page does. Pure over its input.
 */
export function apiErrorMessage(path: string, status: number, body: string): string {
  const reason = serverReason(body);
  return reason ? `${reason} (HTTP ${status})` : `${path} → HTTP ${status}`;
}

function parseOrNull(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function serverReason(body: string): string {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    return typeof error === 'string' ? error.trim() : '';
  } catch {
    return '';
  }
}

/** Reads the body once: as the payload when the call succeeded, as the reason when it did not.
 *  A 402 is the plan refusing a model call, and becomes a PlanRefused so the panel can
 *  offer the upgrade the server named rather than print a status code. */
async function unwrap<T>(path: string, res: Response): Promise<T> {
  const body = await res.text();
  if (res.status === 402) throw planRefusedFrom(parseOrNull(body), "Your plan doesn't include this.");
  if (!res.ok) throw new Error(apiErrorMessage(path, res.status, body));
  return (JSON.parse(body) as { data: T }).data;
}

// `credentials: 'omit'` is explicit, not the default's redundant restatement: this
// extension holds host_permissions for every origin, and Chrome attaches a target
// site's cookies to a privileged extension-page fetch even without `include` — so a
// signed-in website tab's session cookie rides along with the Bearer token unless
// this forces it off. Endpoints that gate on "the extension's own Bearer connection"
// (e.g. POST /me/autofill/run) read a cookie's mere presence as a *different* caller
// and 403, regardless of the Bearer token also being valid.
function authedFetch(path: string, token: string, init?: RequestInit, origin = HIRE_ORIGIN): Promise<Response> {
  return fetch(`${origin}${path}`, {
    ...init,
    credentials: 'omit',
    headers: { Authorization: `Bearer ${token}`, ...init?.headers },
  });
}

async function getData<T>(path: string, token: string): Promise<T> {
  return unwrap<T>(path, await authedFetch(path, token));
}

async function postData<T>(path: string, body: unknown, token: string): Promise<T> {
  const res = await authedFetch(path, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return unwrap<T>(path, res);
}

async function deleteData<T>(path: string, token: string): Promise<T> {
  return unwrap<T>(path, await authedFetch(path, token, { method: 'DELETE' }));
}

export function getJob(slug: string, token: string): Promise<NextkinhrJob> {
  return getData<NextkinhrJob>(`/api/v1/jobs/${encodeURIComponent(slug)}`, token);
}

export function getMatch(slug: string, token: string): Promise<JobMatch> {
  return getData<JobMatch>(`/api/v1/jobs/${encodeURIComponent(slug)}/match`, token);
}

/** The signed-in user's interaction with a job — only the field the Save button reads. */
export interface JobInteraction {
  saved_at: string | null;
}

export function saveJob(slug: string, token: string): Promise<JobInteraction> {
  return postData<JobInteraction>(`/api/v1/jobs/${encodeURIComponent(slug)}/save`, {}, token);
}

export function unsaveJob(slug: string, token: string): Promise<JobInteraction> {
  return deleteData<JobInteraction>(`/api/v1/jobs/${encodeURIComponent(slug)}/save`, token);
}

/**
 * Every public job slug the caller has saved. Read-only and side-effect-free —
 * the same endpoint the web app cross-references client-side to render an
 * already-filled save toggle, rather than recording a view per job (see
 * lib/savedJobs.ts).
 */
export function listSavedSlugs(token: string): Promise<string[]> {
  return getData<string[]>('/api/v1/me/tracking/saved', token);
}

/** A cached AI fit analysis — only the fields the compact card reads. Never computes
 *  inline: this is a read of whatever the full-page analysis last cached, same
 *  contract as web's MatchSummary.svelte. */
interface MatchAnalysisSummary {
  overall_score: number;
  verdict: string;
  gaps: string[];
}

/** Where the caller stands on today's fit-analysis allowance. Usage against a limit, never
 *  a balance — the points currency it replaced is gone.
 *
 *  `enforced` says whether the ceiling turns anybody away yet. It is false through the
 *  shadow run, when the server counts a spent allowance and runs the analysis anyway, so
 *  nothing may block on `used >= limit` alone. */
export interface MatchAnalysisAllowance {
  used: number;
  limit?: number;
  unlimited: boolean;
  enforced: boolean;
  resets_at: string;
}

export interface MatchAnalysisResponse {
  has_cv: boolean;
  analysis: MatchAnalysisSummary | null;
  allowance: MatchAnalysisAllowance | null;
  /** Today's tailoring sessions, metered apart from the analyses; same shape. */
  tailor_allowance?: MatchAnalysisAllowance | null;
}

/** Whether the server would actually refuse a fresh analysis right now. An unlimited
 *  allowance never refuses here — the fair-use guard behind it answers at the point of use
 *  rather than being a ceiling anybody is shown approaching. */
export function allowanceRefuses(a: MatchAnalysisAllowance | null | undefined): boolean {
  return !!a && !a.unlimited && a.used >= (a.limit ?? 0) && a.enforced;
}

/** How many of today's analyses are left, or null when unlimited or unknown. */
export function allowanceRemaining(a: MatchAnalysisAllowance | null | undefined): number | null {
  if (!a || a.unlimited) return null;
  return Math.max(0, (a.limit ?? 0) - a.used);
}

export function getMatchAnalysis(slug: string, token: string): Promise<MatchAnalysisResponse> {
  return getData<MatchAnalysisResponse>(`/api/v1/jobs/${encodeURIComponent(slug)}/match-analysis`, token);
}

/** Canonical autofill fields NextKinHR assembles from the user's CV + account,
 *  plus the candidate's own screening answers (internal/screeninganswers) —
 *  empty when the caller has stated nothing, never guessed. */
export interface AutofillProfile {
  full_name: string;
  first_name: string;
  last_name: string;
  preferred_name?: string;
  preferred_first_name?: string;
  preferred_last_name?: string;
  email: string;
  phone: string;
  location: string;
  state?: string;
  country?: string;
  postal_code?: string;
  intended_work_country?: string;
  linkedin: string;
  github: string;
  portfolio: string;
  authorized_countries: string;
  visa_sponsorship_needed: string;
  desired_salary: string;
  notice_period: string;
  willing_to_relocate: string;
  age_18_or_older: string;
  university?: string;
  degree?: string;
  major?: string;
  graduation_year?: string;
  current_employer?: string;
  current_job_title?: string;
  certifications?: string[];
  education_history?: Array<{
    institution?: string;
    degree?: string;
    major?: string;
    year?: string;
    start?: string;
    end?: string;
  }>;
  employment_history?: Array<{
    employer?: string;
    title?: string;
    location?: string;
    start?: string;
    end?: string;
  }>;
}

const AUTOFILL_PROFILE_PATH = '/api/v1/me/autofill-profile';
const AUTOFILL_FRESH_MS = 120_000;

function requestAutofillProfile(token: string, etag: string | null, signal?: AbortSignal): Promise<Response> {
  return authedFetch(AUTOFILL_PROFILE_PATH, token, {
    method: 'GET',
    signal,
    ...(etag ? { headers: { 'If-None-Match': etag } } : {}),
  });
}

async function fetchAutofillProfile(token: string, signal?: AbortSignal): Promise<AutofillSessionProfileResponse> {
  const cached = await readAutofillCache(token);
  const now = Date.now();
  if (cached && now - cached.savedAt < AUTOFILL_FRESH_MS) return cached.body;

  let res = await requestAutofillProfile(token, cached?.etag ?? null, signal);
  if (res.status === 304) {
    if (cached) {
      await writeAutofillCache(token, { ...cached, savedAt: now });
      return cached.body;
    }
    // A 304 without a cached body is unusable; retry once unconditionally.
    res = await requestAutofillProfile(token, null, signal);
    if (res.status === 304) throw new ExtensionApiError(AUTOFILL_PROFILE_PATH, 304, '');
  }

  const raw = await res.text();
  if (res.status === 402) throw planRefusedFrom(parseOrNull(raw), "Your plan doesn't include this.");
  if (!res.ok) throw new ExtensionApiError(AUTOFILL_PROFILE_PATH, res.status, raw);

  const body = JSON.parse(raw) as AutofillSessionProfileResponse;
  const etag = typeof res.headers?.get === 'function' ? res.headers.get('ETag') : null;
  const revision = typeof body.meta?.profileRevision === 'number' ? body.meta.profileRevision : null;
  await writeAutofillCache(token, {
    tokenKey: autofillTokenKey(token),
    etag,
    body,
    savedAt: Date.now(),
    revision,
  });
  return body;
}

export function getAutofillProfile(token: string): Promise<AutofillProfile> {
  return fetchAutofillProfile(token).then((body) => body.data);
}

export class ExtensionApiError extends Error {
  readonly code?: string;

  constructor(path: string, public readonly status: number, body: string) {
    super(apiErrorMessage(path, status, body));
    this.name = 'ExtensionApiError';
    const payload = parseOrNull(body) as { code?: unknown } | null;
    if (typeof payload?.code === 'string') this.code = payload.code;
  }
}

async function extensionApi<T>(
  path: string, token: string, method: 'GET' | 'POST' | 'PUT', body?: unknown, signal?: AbortSignal,
  origin?: string,
): Promise<T> {
  const res = await authedFetch(path, token, {
    method, signal,
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  }, origin);
  const raw = await res.text();
  if (res.status === 402) throw planRefusedFrom(parseOrNull(raw), "Your plan doesn't include this.");
  if (!res.ok) throw new ExtensionApiError(path, res.status, raw);
  return JSON.parse(raw) as T;
}

export async function saveCapturedPosting(posting: CapturedPosting, token: string) {
  const result = await extensionApi<{ success: boolean }>('/api/extension/save-external-job', token, 'POST', posting);
  if (!result.success) throw new Error('Could not save the job posting.');
}

export function getAutofillSessionProfile(token: string, signal?: AbortSignal): Promise<AutofillSessionProfileResponse> {
  return fetchAutofillProfile(token, signal);
}

export async function getSavedResumeFile(candidateId: string, token: string, signal: AbortSignal) {
  const query = new URLSearchParams({ candidateId });
  const { filename, mimeType, base64 } = await extensionApi<import('./protocol').SavedResumeFile>(
    `/api/extension/resume-file?${query}`, token, 'GET', undefined, signal,
  );
  return { filename, mimeType, base64 };
}

export async function getReusableAnswers(token: string, signal: AbortSignal) {
  const result = await extensionApi<{
    entries: import('../../src/lib/ai/reusable-answers').ReusableAnswer[];
  }>('/api/v1/me/answer-bank?sendableOnly=true', token, 'GET', undefined, signal);
  return Array.isArray(result.entries) ? result.entries : [];
}

export async function getDemographicPreferences(
  token: string,
  signal?: AbortSignal,
): Promise<DemographicPreferences> {
  const result = await extensionApi<{ ok?: boolean; demographic_preferences?: unknown }>(
    '/api/v1/me/demographic-preferences',
    token,
    'GET',
    undefined,
    signal,
  );
  return parseDemographicPreferences(result.demographic_preferences);
}

export function requestAutofillPlan(input: PlanApiRequest, token: string, signal: AbortSignal) {
  return extensionApi<PlanApiResponse>('/api/extension/autofill/plan', token, 'POST', input, signal);
}

export function requestAutofillChoice(input: ChooseApiRequest, token: string, signal: AbortSignal) {
  return extensionApi<ChooseApiResponse>('/api/extension/autofill/choose', token, 'POST', input, signal);
}

export function generateAutofillAnswer(input: {
  candidateId: string; fieldLabel: string; fieldType: string; questionId: string;
  jobTitle?: string; companyName?: string; jobDescription?: string;
}, token: string, signal: AbortSignal) {
  return extensionApi<{ ok: boolean; answer: string }>('/api/extension/generate-answer', token, 'POST', input, signal);
}

export interface AutofillSettings {
  mode: 'server' | 'portal_byok' | 'extension_byok' | 'local';
  configVersion: number;
}

export function getAutofillSettings(token: string, signal?: AbortSignal) {
  return extensionApi<AutofillSettings>('/api/extension/ai/settings', token, 'GET', undefined, signal);
}

export function saveAutofillSettings(mode: 'server' | 'portal_byok', configVersion: number, token: string) {
  return extensionApi<AutofillSettings>('/api/extension/ai/settings', token, 'PUT', { mode, configVersion });
}

/**
 * Saves the candidate's answer to one screening question into their answer bank, so
 * the agent fills it on the next form asking the same thing. The bank keys it by what
 * the question asks. See `src/lib/candidate/answer-bank-topics.ts`.
 */
export async function saveBankAnswer(question: string, answer: string, token: string): Promise<void> {
  const path = '/api/v1/me/answer-bank';
  const res = await authedFetch(path, token, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, answer }),
  });
  // The save is acknowledged by the HTTP status. The saved entry is unused here.
  if (!res.ok) await unwrap<never>(path, res);
}

/**
 * Updates authoritative typed screening answers (`PUT /api/v1/me/screening-answers`)
 * from a candidate-approved fill captured on an application form.
 */
export async function saveProfileScreeningAnswer(
  patch: Record<string, unknown>,
  token: string,
): Promise<void> {
  await extensionApi<{ ok?: boolean }>('/api/v1/me/screening-answers', token, 'PUT', patch);
}

/**
 * Updates candidate profile fields (`POST /api/jobseeker/resume`) from a
 * candidate-approved value filled on an application form.
 */
export async function saveProfileContactPatch(
  patch: Record<string, unknown>,
  token: string,
): Promise<void> {
  await extensionApi<{ success?: boolean }>('/api/jobseeker/resume', token, 'POST', patch);
}

/**
 * Merges and persists one opted-in demographic preference (`gender`, `ageRange`, etc.)
 * via `/api/v1/me/demographic-preferences`.
 */
export async function saveDemographicAnswer(
  key: string,
  answer: string,
  token: string,
): Promise<void> {
  const controller = new AbortController();
  const current = await getDemographicPreferences(token, controller.signal).catch(() => ({
    enabled: false,
    answers: {} as Record<string, string[]>,
  }));
  const clean = answer.trim();
  if (!clean) return;
  const nextAnswers = { ...current.answers, [key]: [clean] };
  await extensionApi<{ ok?: boolean }>('/api/v1/me/demographic-preferences', token, 'PUT', {
    enabled: true,
    answers: nextAnswers,
  });
}

/** Saves an observed or manually confirmed application in the NextKinHR Applied list. */
export async function saveApplicationReceipt(receipt: ApplicationReceipt, token: string, signal?: AbortSignal) {
  const webhook = !receipt.manualAttestation && APPLICATION_RECEIPT_WEBHOOK
    ? new URL(APPLICATION_RECEIPT_WEBHOOK)
    : undefined;
  const result = await extensionApi<{ success?: boolean; duplicate?: boolean; error?: string }>(
    webhook?.pathname ?? '/api/extension/auto-submit', token, 'POST', receipt, signal, webhook?.origin,
  );
  if (!result.success) throw new Error(result.error || 'The application could not be saved.');
  return result;
}

/** What the server did with a page we offered it.
 *  - `found`    the catalog already carried the posting
 *  - `tracked`  imported, and NextKinHR already crawls this company's board
 *  - `imported` imported, and the board behind it is now queued for onboarding
 *  - `queued`   nothing could read the page, so the link went to manual triage */
export type ResolveStatus = 'found' | 'tracked' | 'imported' | 'queued';

export interface ResolvedPage {
  public_slug: string | null;
  status: ResolveStatus;
  /** Set only for `tracked`: the company NextKinHR already covers. */
  company_slug?: string;
}

/**
 * Offers the page to NextKinHR: the server answers with the catalog posting for it,
 * importing the vacancy when it can read the page and queueing the link for a
 * maintainer when it cannot. Authenticated — it makes the server fetch the URL.
 */
export function resolveJob(url: string, token: string): Promise<ResolvedPage> {
  return postData<ResolvedPage>('/api/v1/jobs/resolve', { url, surface: 'extension' }, token);
}

/** The sentence the panel shows for each outcome. Pure. */
export function resolveNotice(status: ResolveStatus): string {
  switch (status) {
    case 'imported':
      return '✓ Added to NextKinHR — here is your match.';
    case 'tracked':
      return '✓ Added — NextKinHR already follows this company, so its other roles will show up too.';
    case 'found':
      return 'NextKinHR already had this posting — here is your match.';
    case 'queued':
      return "We could not read this page, so we'll have a look at the link.";
    default:
      return 'Sent this page to NextKinHR.';
  }
}

/** What `/jobs/find` says about a page: the catalog slug it is, or null when the posting
 *  is not one we carry — and, on a miss, whether the URL is an ATS board the server knows
 *  how to crawl. */
export interface FoundJob {
  slug: string | null;
  atsBoard: boolean;
}

/**
 * Resolves the page's URL to a NextKinHR catalog slug (see `FoundJob`). The server matches
 * on the posting's own identity in the URL; it used to take a company and a guessed title,
 * which was both unreliable and slow enough to time out. Reads the envelope itself rather
 * than through `getData`, because the ATS verdict travels in `meta`.
 */
export async function findJob(url: string, token: string): Promise<FoundJob> {
  const path = `/api/v1/jobs/find?url=${encodeURIComponent(url)}`;
  const res = await authedFetch(path, token);
  const body = await res.text();
  if (!res.ok) throw new Error(apiErrorMessage(path, res.status, body));
  const parsed = JSON.parse(body) as {
    data: { public_slug: string } | null;
    meta?: { ats_board?: boolean };
  };
  return { slug: parsed.data?.public_slug ?? null, atsBoard: parsed.meta?.ats_board === true };
}

/** A tailored CV as `GET /me/cvs` lists it — mirrors internal/api/handler's
 *  cvTailoredResponse. That endpoint only ever lists tailored copies, never the base CV. */
export interface TailoredCV {
  id: string;
  title: string;
  template_id: string;
  created_at: string;
  updated_at: string;
  job_slug: string;
  job_title: string;
  job_company: string;
  agent_session_id: string;
}

/**
 * The caller's tailored CV for a job slug, or null when they have none for that job — they
 * may still have tailored CVs for other jobs. Pure over its input; first match by list order,
 * since the server refuses a second tailoring session for a job that already has one.
 */
export function pickTailoredCVForJob(cvs: TailoredCV[], jobSlug: string): TailoredCV | null {
  return cvs.find((c) => c.job_slug === jobSlug) ?? null;
}

/** The caller's tailored CV for a job slug, read fresh from `GET /me/cvs`, or null. */
export async function getTailoredCVForJob(jobSlug: string, token: string): Promise<TailoredCV | null> {
  const cvs = await getData<TailoredCV[]>('/api/v1/me/cvs', token);
  return pickTailoredCVForJob(cvs, jobSlug);
}

/** What a tailoring run has written onto a CV so far: when it last changed, and its report. */
export interface CVRunState {
  updated_at: string;
  autopilot_report?: unknown;
}

/** One CV's run state from `GET /me/cvs/:id` (the full record; only these fields are read). */
export async function getCVRunState(id: string, token: string): Promise<CVRunState> {
  return getData<CVRunState>(`/api/v1/me/cvs/${encodeURIComponent(id)}`, token);
}

/**
 * The rendered PDF bytes for a CV, straight off `GET /me/cvs/:id/pdf`. Not `unwrap`-shaped —
 * the response body IS the file, not a `{"data": ...}` envelope — so a failure is read as
 * text (the server's ordinary JSON error) while success is read as bytes.
 */
export async function getCVPdfBytes(id: string, token: string): Promise<ArrayBuffer> {
  const path = `/api/v1/me/cvs/${encodeURIComponent(id)}/pdf`;
  const res = await authedFetch(path, token);
  if (!res.ok) {
    throw new Error(apiErrorMessage(path, res.status, await res.text()));
  }
  return res.arrayBuffer();
}
