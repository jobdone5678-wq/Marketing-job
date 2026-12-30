import { pageIdentity } from '../../lib/assistant/pageIdentity';
import { browser } from 'wxt/browser';
import { getToken, HIRE_ORIGIN } from '../../lib/auth';
import { saveCapturedPosting, type NextkinhrJob, type JobMatch } from '../../lib/nextkinhr';
import type { AutofillTarget, RuntimeMessage } from '../../lib/protocol';
import type { CapturedPosting } from '../../lib/applicationCapture';
import { contributePageUrl, isApplicationPageUrl, jobCatalogEnabled, matchPage } from '../../lib/pageMatch';

export type MatchStatus = 'idle' | 'loading' | 'ready' | 'error' | 'empty';

async function readPosting(target: AutofillTarget) {
  const reply: RuntimeMessage | undefined = await browser.runtime.sendMessage({ kind: 'GET_POSTING_TO_SAVE', target } satisfies RuntimeMessage);
  return reply?.kind === 'POSTING_TO_SAVE' ? reply.posting : undefined;
}

/**
 * The "Match" tab's account of the active page: the NextKinHR job it is, the caller's
 * match against it, and the "Add this job" offer when it is not one. `load` re-reads it
 * on every tab switch and page load; `contribute` hands the page to NextKinHR.
 */
export class PageMatch {
  status = $state<MatchStatus>('idle');
  job = $state<NextkinhrJob | null>(null);
  match = $state<JobMatch | null>(null);
  error = $state('');
  // Whether the empty state offers "Add this job": only on a page that is plausibly a
  // vacancy (lib/addJob.ts), decided alongside the miss that put the panel there.
  canAddJob = $state(false);
  contributing = $state(false);
  /** While true (an Easy Apply dialog is open), a re-read keeps the card on screen instead of
   *  swapping it for the loading skeleton — LinkedIn fires page events as the dialog opens. */
  keepCard = false;

  // Bumped at the start of every load() call; a stale call checks its own
  // captured id against the current one before writing shared state, so an
  // earlier in-flight load (e.g. a slow ad-hoc text match) can never clobber a
  // newer one's result after the user has already tabbed or navigated again.
  #requestId = 0;
  /** The page the ready card belongs to: only that page may keep it through a reload. */
  #cardPage = '';
  #saveOffer?: { target: AutofillTarget; posting: CapturedPosting };

  /** `notify` adds a line to the panel's action notices. */
  constructor(private readonly notify: (notice: string) => void) {}

  /** Forgets the card: on sign-out it belongs to the account that left, and an in-flight
   *  load for that account must not write it back. */
  reset() {
    this.#requestId++;
    this.#cardPage = '';
    this.#saveOffer = undefined;
    this.canAddJob = false;
    this.status = 'idle';
    this.job = null;
    this.match = null;
  }

  load = async () => {
    const requestId = ++this.#requestId;
    this.#saveOffer = undefined;
    this.canAddJob = false;
    const token = await getToken();
    if (requestId !== this.#requestId) return;
    if (!token) {
      this.status = 'empty';
      this.canAddJob = false;
      this.job = null;
      this.match = null;
      return;
    }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (requestId !== this.#requestId) return;
    const url = tab?.url ?? '';
    // Plain local parsing, not reactive state; SvelteURL is unnecessary here.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const pageUrl = URL.canParse(url) ? new URL(url) : undefined;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const internalPosting = pageUrl?.origin === new URL(HIRE_ORIGIN).origin &&
      /^\/(?:dashboard\/jobs|jobs\/info)\/[\da-f-]{36}\/?$/i.test(pageUrl.pathname);
    if (!isApplicationPageUrl(url) && !internalPosting) {
      this.status = 'empty';
      this.canAddJob = false;
      return;
    }

    const page = cardPage(url);
    if (!(this.keepCard && this.status === 'ready' && this.#cardPage === page)) this.status = 'loading';
    this.error = '';
    try {
      if (!jobCatalogEnabled()) {
        const target = tab?.id === undefined ? undefined : { tabId: tab.id, url };
        const posting = target && await readPosting(target);
        if (requestId !== this.#requestId) return;
        if (target && posting) this.#saveOffer = { target, posting };
        this.canAddJob = Boolean(posting);
        this.status = 'empty';
        return;
      }
      const result = await matchPage(url, token, () => requestId !== this.#requestId);
      if (!result) return;
      if (result.status === 'ready') {
        this.job = result.job;
        this.match = result.match;
        this.#cardPage = page;
      } else {
        this.canAddJob = result.canAddJob;
      }
      this.status = result.status;
    } catch (err) {
      if (requestId !== this.#requestId) return;
      this.error = err instanceof Error ? err.message : 'Could not load match';
      this.status = 'error';
    }
  };

  /**
   * Hands the current page to NextKinHR. The server imports the vacancy when a link-source
   * adapter can read the page and queues the link for a maintainer when none can; either
   * way the panel says what happened, and a resolved slug re-runs the match so the curated
   * card replaces the ad-hoc one.
   */
  contribute = async () => {
    // Claimed before the first await: `disabled` only follows the flag, so a second
    // activation landing while the token is being read would otherwise pass the guard
    // too and post the page twice — two imports, and two charges against the rate limit
    // the endpoint carries.
    if (this.contributing) return;
    const requestId = this.#requestId;
    const offer = this.#saveOffer;
    this.contributing = true;
    try {
      const token = await getToken();
      if (!token || requestId !== this.#requestId) return;
      if (!jobCatalogEnabled()) {
        if (!offer) return;
        const posting = await readPosting(offer.target);
        if (requestId !== this.#requestId) return;
        if (!posting || posting.jobUrl !== offer.posting.jobUrl || posting.title !== offer.posting.title || posting.company !== offer.posting.company) {
          await this.load();
          return;
        }
        await saveCapturedPosting(posting, token);
        if (requestId !== this.#requestId) return;
        this.canAddJob = false;
        this.notify(`Saved ${posting.title} at ${posting.company}.`);
        return;
      }
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url ?? '';
      if (!isApplicationPageUrl(url)) {
        this.notify('Open an external job posting to add it.');
        return;
      }
      const resolved = await contributePageUrl(url, token);
      this.notify(resolved.notice);
      if (resolved.slug) await this.load();
    } catch (err) {
      if (requestId === this.#requestId) this.notify(`Could not add this page: ${err instanceof Error ? err.message : 'error'}`);
    } finally {
      this.contributing = false;
    }
  };
}

/** The page a card belongs to. LinkedIn's search view picks the job by `currentJobId`, which
 *  `pageIdentity` drops, so a dialog open on job A must not keep A's card on job B. */
function cardPage(url: string): string {
  const jobId = URL.canParse(url) ? new URL(url).searchParams.get('currentJobId') : null;
  return jobId ? `${pageIdentity(url)}?currentJobId=${jobId}` : pageIdentity(url);
}
