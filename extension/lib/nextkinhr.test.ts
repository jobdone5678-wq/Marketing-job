import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  nextkinhrSlugFromUrl,
  isNextkinhrOrigin,
  resolveNotice,
  apiErrorMessage,
  partitionBlockers,
  pickTailoredCVForJob,
  requestAutofillPlan,
  getDemographicPreferences,
  getJob,
  saveBankAnswer,
  getAutofillProfile,
  getAutofillSessionProfile,
  ExtensionApiError,
  allowanceRefuses,
  allowanceRemaining,
  type Blocker,
  type TailoredCV,
} from './nextkinhr';
import { clearAutofillCache, readAutofillCache, writeAutofillCache } from './autofillProfileCache';
import { PlanRefused } from './planRefused';
import { HIRE_ORIGIN } from './auth';

describe('nextkinhrSlugFromUrl', () => {
  it('extracts the slug from a NextKinHR or FreeHire job URL', () => {
    expect(nextkinhrSlugFromUrl('https://nextkinhr.com/jobs/backend-engineer-stripe-abc')).toBe(
      'backend-engineer-stripe-abc',
    );
    expect(nextkinhrSlugFromUrl('https://freehire.me/jobs/backend-engineer-stripe-abc')).toBe(
      'backend-engineer-stripe-abc',
    );
  });

  it('works on the dev host', () => {
    expect(nextkinhrSlugFromUrl('http://localhost:5173/jobs/go-dev-acme-t35nijto')).toBe('go-dev-acme-t35nijto');
  });

  it('ignores sub-paths under a job', () => {
    expect(nextkinhrSlugFromUrl('https://nextkinhr.com/jobs/abc/similar')).toBeNull();
  });

  it('ignores non-job NextKinHR pages', () => {
    expect(nextkinhrSlugFromUrl('https://nextkinhr.com/companies')).toBeNull();
  });

  it('ignores foreign hosts even with a /jobs/ path', () => {
    expect(nextkinhrSlugFromUrl('https://jobright.ai/jobs/whatever')).toBeNull();
  });

  it('returns null for junk input', () => {
    expect(nextkinhrSlugFromUrl('not a url')).toBeNull();
  });
});

describe('apiErrorMessage', () => {
  it("carries the server's own sentence, which is the whole diagnosis", () => {
    // /me/autofill/run answers 409 for three unrelated states; only this
    // sentence says which one.
    expect(apiErrorMessage('/api/v1/me/autofill/run', 409, '{"error":"the browser extension is not connected"}')).toBe(
      'the browser extension is not connected (HTTP 409)',
    );
  });

  it('distinguishes the other states behind the same status', () => {
    expect(apiErrorMessage('/api/v1/me/autofill/run', 409, '{"error":"no fillable fields on this page"}')).toBe(
      'no fillable fields on this page (HTTP 409)',
    );
  });

  it('falls back to the path when the body says nothing', () => {
    expect(apiErrorMessage('/api/v1/me/autofill-profile', 500, '')).toBe('/api/v1/me/autofill-profile → HTTP 500');
  });

  it('falls back when a proxy answers with something that is not our JSON', () => {
    expect(apiErrorMessage('/api/v1/jobs/find', 502, '<html>Bad Gateway</html>')).toBe('/api/v1/jobs/find → HTTP 502');
  });

  it('falls back when the JSON carries no error field', () => {
    expect(apiErrorMessage('/api/v1/jobs/find', 404, '{"data":null}')).toBe('/api/v1/jobs/find → HTTP 404');
  });
});

describe('resolveNotice', () => {
  it('tells the user a posting was imported', () => {
    expect(resolveNotice('imported')).toMatch(/added/i);
  });

  it('tells the user the posting was already in the catalog', () => {
    expect(resolveNotice('found')).toMatch(/already/i);
  });

  it('tells the user an unreadable page went to a maintainer', () => {
    expect(resolveNotice('queued')).toMatch(/look/i);
  });

  it('distinguishes a company NextKinHR already follows from a new one', () => {
    // Both imported the posting, so both must confirm it landed — but only one of them can
    // promise the company's other roles will appear, and saying that of an uncrawled company
    // would be a promise we cannot keep until its board is onboarded.
    const tracked = resolveNotice('tracked');
    expect(tracked).toMatch(/added/i);
    expect(tracked).toMatch(/already/i);
    expect(tracked).not.toBe(resolveNotice('imported'));
  });

  it('stays generic for a status it does not know', () => {
    expect(resolveNotice('something-new' as never)).toBeTruthy();
  });
});

describe('partitionBlockers', () => {
  const b = (category: string, severity: Blocker['severity'], score_cap: number, met: boolean): Blocker => ({
    category,
    severity,
    score_cap,
    reason: `${category} reason`,
    action: '',
    met,
  });

  it('splits unmet from met and orders unmet hardest-first', () => {
    const { unmet, met } = partitionBlockers([
      b('location_work_mode', 'soft', 75, false),
      b('certification', 'hard', 60, false),
      b('education', 'medium', 65, true),
    ]);
    expect(unmet.map((x) => x.category)).toEqual(['certification', 'location_work_mode']);
    expect(met.map((x) => x.category)).toEqual(['education']);
  });

  it('is empty for an empty list', () => {
    expect(partitionBlockers([])).toEqual({ unmet: [], met: [] });
  });

  it('is empty when blockers is undefined, as POST /me/match-text sends (no blockers field at all)', () => {
    expect(partitionBlockers(undefined)).toEqual({ unmet: [], met: [] });
  });
});

describe('pickTailoredCVForJob', () => {
  const cv = (id: string, jobSlug: string): TailoredCV => ({
    id,
    title: `Tailored for ${jobSlug}`,
    template_id: 'classic-ats',
    created_at: '2026-09-01T00:00:00Z',
    updated_at: '2026-09-01T00:00:00Z',
    job_slug: jobSlug,
    job_title: 'Backend Engineer',
    job_company: 'Acme',
    agent_session_id: '',
  });

  it('returns the tailored CV matching the job slug', () => {
    const cvs = [cv('a', 'frontend-acme'), cv('b', 'backend-acme')];
    expect(pickTailoredCVForJob(cvs, 'backend-acme')?.id).toBe('b');
  });

  it('returns null when no tailored CV matches the slug', () => {
    const cvs = [cv('a', 'frontend-acme'), cv('b', 'devops-acme')];
    expect(pickTailoredCVForJob(cvs, 'backend-acme')).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(pickTailoredCVForJob([], 'backend-acme')).toBeNull();
  });

  it('picks the one match out of several unrelated tailored CVs', () => {
    const cvs = [cv('a', 'frontend-acme'), cv('b', 'backend-acme'), cv('c', 'devops-acme')];
    expect(pickTailoredCVForJob(cvs, 'backend-acme')?.id).toBe('b');
  });
});

describe('a 402 from a plain call', () => {
  const runPlan = () => requestAutofillPlan({ candidateId: 'candidate-id', fields: [] }, 'tok', new AbortController().signal);
  afterEach(() => vi.unstubAllGlobals());

  // Agent autofill is a model call like the assistant's turn, and the plan refuses it
  // the same way. Read as an ordinary error it printed "(HTTP 402)" and dropped the
  // upgrade link the server sent — the one thing the person could act on.
  it('rejects with a PlanRefused carrying the message and the upgrade link', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ error: "Your plan doesn't include this.", upgrade_url: '/pricing' }),
    }));

    const err = await runPlan().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanRefused);
    expect((err as PlanRefused).message).toBe("Your plan doesn't include this.");
    expect((err as PlanRefused).upgradeUrl).toBe('/pricing');
  });

  it('still rejects with a PlanRefused when the body is not JSON', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 402, text: async () => '<html>' }));

    const err = await runPlan().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanRefused);
    expect((err as PlanRefused).upgradeUrl).toBeNull();
  });
});

describe('authenticated calls', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves an answer against the canonical bank response and surfaces rejected saves', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, entry: { id: 'answer-id' } }))
      .mockResolvedValueOnce(Response.json({ error: 'Question is excluded.' }, { status: 422 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(saveBankAnswer('Preferred language?', 'TypeScript', 'tok')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/api\/v1\/me\/answer-bank$/), {
      method: 'PUT',
      credentials: 'omit',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Preferred language?', answer: 'TypeScript' }),
    });
    await expect(saveBankAnswer('Excluded question?', 'Answer', 'tok')).rejects.toThrow('Question is excluded.');
  });

  it('omit cookies and keep the Bearer header on GET and POST', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => '{"data":{}}' }));
    vi.stubGlobal('fetch', fetchMock);
    await getJob('slug', 'tok');
    await requestAutofillPlan({ candidateId: 'candidate-id', fields: [] }, 'tok', new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(call[1].credentials).toBe('omit');
      expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer tok');
    }
    const post = (fetchMock.mock.calls as unknown as [string, RequestInit][])[1];
    expect((post?.[1].headers as Record<string, string> | undefined)?.['Content-Type']).toBeTruthy();
  });

  it('fetches demographic preferences from the backend with Bearer auth and omits cookies', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      Response.json({
        ok: true,
        demographic_preferences: {
          enabled: true,
          answers: { gender: ['Male'], raceEthnicity: [' Asian ', 'Asian'] },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const prefs = await getDemographicPreferences('tok');
    expect(prefs).toEqual({
      enabled: true,
      answers: { gender: ['Male'], raceEthnicity: ['Asian'] },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v1\/me\/demographic-preferences$/),
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
      }),
    );
  });
});

describe('match analysis allowance', () => {
  const a = (o: object) => ({ used: 5, limit: 5, unlimited: false, enforced: true, resets_at: '', ...o });
  it('refuses only when enforced, limited and exhausted', () => {
    expect(allowanceRefuses(null)).toBe(false);
    expect(allowanceRefuses(a({ enforced: false }))).toBe(false);
    expect(allowanceRefuses(a({}))).toBe(true);
    expect(allowanceRefuses(a({ used: 4 }))).toBe(false);
    expect(allowanceRefuses(a({ unlimited: true }))).toBe(false);
  });
  it('reports what is left', () => {
    expect(allowanceRemaining(a({ used: 7 }))).toBe(0);
    expect(allowanceRemaining(a({ used: 2 }))).toBe(3);
    expect(allowanceRemaining(a({ unlimited: true }))).toBeNull();
  });
});

describe('autofill profile cache', () => {
  const profile = {
    full_name: 'Ada Lovelace',
    first_name: 'Ada',
    last_name: 'Lovelace',
    email: 'ada@example.com',
    phone: '',
    location: '',
    linkedin: '',
    github: '',
    portfolio: '',
    authorized_countries: '',
    visa_sponsorship_needed: '',
    desired_salary: '',
    notice_period: '',
    willing_to_relocate: '',
    age_18_or_older: '',
  };
  const body = { data: profile, meta: { candidateId: 'candidate-1', profileRevision: 3 } };
  const stored = (savedAt: number) => ({
    tokenKey: '',
    etag: '"v3"',
    body,
    savedAt,
    revision: 3,
  });

  afterEach(() => vi.unstubAllGlobals());
  beforeEach(async () => {
    await clearAutofillCache();
  });

  it('returns a fresh cached body without calling fetch', async () => {
    await writeAutofillCache('tok', stored(Date.now()));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await getAutofillSessionProfile('tok');
    expect(result).toEqual(body);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(getAutofillProfile('tok')).resolves.toEqual(profile);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends If-None-Match for an expired entry and reuses the body on 304', async () => {
    await writeAutofillCache('tok', stored(Date.now() - 130_000));
    const fetchMock = vi.fn(async () => new Response(null, { status: 304, headers: { ETag: '"v3"' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAutofillSessionProfile('tok')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/me\/autofill-profile$/);
    expect(init.credentials).toBe('omit');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok', 'If-None-Match': '"v3"' });

    // The 304 refreshed savedAt, so the next read is a fresh cache hit.
    await expect(getAutofillSessionProfile('tok')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stores the ETag, body and profile revision on 200', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(body, { headers: { ETag: '"v3"' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAutofillSessionProfile('tok')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const cached = await readAutofillCache('tok');
    expect(cached?.etag).toBe('"v3"');
    expect(cached?.body).toEqual(body);
    expect(cached?.revision).toBe(3);

    await expect(getAutofillSessionProfile('tok')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws ExtensionApiError for non-200 responses', async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: 'profile unavailable' }, { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    const err = await getAutofillSessionProfile('tok').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtensionApiError);
    expect((err as ExtensionApiError).status).toBe(500);
    expect((err as ExtensionApiError).message).toBe('profile unavailable (HTTP 500)');
  });

  it('does not reuse another account\'s cached profile', async () => {
    await writeAutofillCache('token-a', stored(Date.now()));
    const otherBody = { data: { ...profile, email: 'other@example.com' }, meta: { candidateId: 'candidate-2', profileRevision: 1 } };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(otherBody, { headers: { ETag: '"v1"' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAutofillSessionProfile('token-b')).resolves.toEqual(otherBody);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });

  it('retries once without If-None-Match when a 304 arrives with no cached body', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(Response.json(body, { headers: { ETag: '"v3"' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getAutofillSessionProfile('tok')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const second = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect((first.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    expect((second.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });
});

describe('isNextkinhrOrigin', () => {
  it('classifies a bare origin and a full page URL on it alike', () => {
    expect(isNextkinhrOrigin('https://nextkinhr.com')).toBe(true);
    expect(isNextkinhrOrigin('https://nextkinhr.com/my/profile')).toBe(true);
    expect(isNextkinhrOrigin('https://freehire.me')).toBe(true);
    expect(isNextkinhrOrigin('https://freehire.me/jobs/backend-engineer')).toBe(true);
    expect(isNextkinhrOrigin(HIRE_ORIGIN)).toBe(true);
    expect(isNextkinhrOrigin(new URL('/my/profile', HIRE_ORIGIN).href)).toBe(true);
  });

  it('leaves other sites and look-alike hosts out', () => {
    expect(isNextkinhrOrigin('https://www.linkedin.com/jobs/view/1')).toBe(false);
    expect(isNextkinhrOrigin('https://nextkinhr.com.evil.com/')).toBe(false);
    expect(isNextkinhrOrigin('not a url')).toBe(false);
  });
});
