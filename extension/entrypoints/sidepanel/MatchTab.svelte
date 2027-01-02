<script lang="ts">
  import { Button, EmptyState } from 'nextkinhr-design-system';
  import { TOP_FRAME } from '../../lib/tools/attachCv';
  import type { HireUser } from '../../lib/auth';
  import type { AppliedJob } from './applied.svelte';
  import type { PlanItem } from '../../lib/applyPlan';
  import type { PlanRefused } from '../../lib/planRefused';
  import type { AutofillDiagnostics } from '../../lib/formFill';
  import type { AutofillDebugReport } from '../../lib/autofillDebug';
  import type { AnswerOffer } from '../../lib/answerOffer';
  import type { CaptureAppliedJob, CaptureDiagnosticEvent } from '../../lib/protocol';
  import type { FormPlan } from './formPlan.svelte';
  import type { PageMatch } from './pageMatch.svelte';
  import type { EnteredAnswer, FooterState, MissingQuestion } from '../../lib/postFill';
  import MissingAnswers from './MissingAnswers.svelte';
  import MatchStatusView from './MatchStatusView.svelte';
  import AutofillFooter from './AutofillFooter.svelte';
  import FormPlanView from './FormPlanView.svelte';
  import AppliedPrompt from './AppliedPrompt.svelte';
  import CaptureStatusCard from './CaptureStatusCard.svelte';
  import PlanRefusalAlert from './PlanRefusalAlert.svelte';
  import SignedOutHero from './SignedOutHero.svelte';
  import NoticeBanner from './NoticeBanner.svelte';

  // The side panel's "Match" tab: the page's job and match, the application-form plan,
  // the action notices, and the pinned Autofill button. App.svelte owns the state.
  let {
    user,
    authReady,
    authBusy,
    onSignIn,
    pageMatch,
    form,
    onRescan,
    notices,
    asksApplied,
    appliedCandidate,
    savingApplication,
    onConfirmApplication,
    onDismissApplication,
    captureQueue = [],
    captureDiagnostics = [],
    onRetryCapture,
    autofilling,
    walkStop = $bindable(),
    answerOffers,
    savingAnswers,
    autofillRefusal,
    autofillDiagnostics,
    autofillDebugReport = null,
    settingsBusy,
    hasOverrideFill,
    onNotice: _onNotice,
    onReveal,
    onSave,
    onOverrideFill,
    onAutofill,
    footer,
    missingQuestions,
    onFillMissing,
    onPageAction,
  }: {
    user: HireUser | null;
    authReady: boolean;
    authBusy: boolean;
    onSignIn: () => void;
    pageMatch: PageMatch;
    form: FormPlan;
    onRescan: () => Promise<void>;
    notices: string[];
    asksApplied: boolean;
    appliedCandidate: AppliedJob | null;
    savingApplication: boolean;
    onConfirmApplication: (title: string, company: string) => void;
    onDismissApplication: () => void;
    captureQueue?: CaptureAppliedJob[];
    captureDiagnostics?: CaptureDiagnosticEvent[];
    onRetryCapture?: (eventKey: string) => void;
    autofilling: boolean;
    walkStop: boolean;
    answerOffers: AnswerOffer[];
    savingAnswers: boolean;
    autofillRefusal: PlanRefused | null;
    autofillDiagnostics: AutofillDiagnostics | null;
    autofillDebugReport?: AutofillDebugReport | null;
    settingsBusy: boolean;
    hasOverrideFill: boolean;
    onNotice: (text: string) => void;
    onReveal: (item: PlanItem) => void;
    onSave: (chosen: AnswerOffer[]) => void;
    onOverrideFill: () => void;
    onAutofill: () => void;
    footer: FooterState;
    missingQuestions: MissingQuestion[];
    onFillMissing: (entries: EnteredAnswer[]) => void;
    onPageAction: () => void;
  } = $props();

  /**
   * The column reorders itself around what the user is doing.
   *
   * Standing on a job page, the match is the story and the job card leads. The
   * moment a fill starts — or the page turns out to be a form in progress — the
   * story is the form, and a tall match card would push the progress bar below
   * the fold of a 400px panel. So the job collapses to one line and the plan
   * takes the top. This is the whole reason the panel reads as a flow rather
   * than a pile of cards.
   */
  let focusForm = $derived(autofilling || form.plan !== null);
  let emptyScan = $derived(
    form.read && !focusForm && !form.planError && !form.questionsSeen && !form.sent && !form.closed,
  );
  let scanning = $state(false);

  async function rescan() {
    scanning = true;
    try {
      await onRescan();
    } finally {
      scanning = false;
    }
  }

  // A portal can reveal an already mounted form without changing its controls.
  $effect(() => {
    if (!emptyScan) return;
    const timer = window.setTimeout(onRescan, 1500);
    return () => window.clearTimeout(timer);
  });

  let missingCard = $state<HTMLElement | null>(null);

  /** Takes the candidate to the first thing left: the panel's card, and the page. */
  function showMissing() {
    if (footer.mode !== 'missing') return;
    missingCard?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    onReveal(footer.first);
  }
</script>

<div class="match-panel">
  <div class="match-scroll">
    {#if user}
      <NoticeBanner {notices} />

      {#if asksApplied && appliedCandidate}
        {#key appliedCandidate.eventKey}
          <AppliedPrompt job={appliedCandidate} saving={savingApplication} onConfirm={onConfirmApplication} onDismiss={onDismissApplication} />
        {/key}
      {/if}

      {#if missingQuestions.length > 0}
        <div bind:this={missingCard}>
          <MissingAnswers questions={missingQuestions} saving={savingAnswers} {onReveal} onSubmit={onFillMissing} />
        </div>
      {/if}

      {#if focusForm}
        <!-- One line of context, then the progress the user is actually
             watching. The full match card would push that progress below the
             fold of a 400px panel; this costs it nothing. -->
        <MatchStatusView
          compact
          status={pageMatch.status}
          job={pageMatch.job}
          match={pageMatch.match}
          hasUploadField={form.resumeStep || form.uploads.some((u) => u.frame === TOP_FRAME)}
          closed={form.closed}
          closedUnknown={!form.read}
          error={pageMatch.error}
          onRetry={pageMatch.load}
          canAddJob={pageMatch.canAddJob}
          contributing={pageMatch.contributing}
          onAdd={pageMatch.contribute}
        />
        <FormPlanView
          plan={form.plan}
          planError={form.planError}
          questionsSeen={form.questionsSeen}
          quiet={pageMatch.status === 'ready'}
          fillingLabel={form.fillingLabel}
          {autofilling}
          {onReveal}
          onCancel={() => (walkStop = true)}
          {answerOffers}
          {savingAnswers}
          {onSave}
          {autofillDiagnostics}
          {autofillDebugReport}
        />
      {:else}
        <MatchStatusView
          status={pageMatch.status}
          job={pageMatch.job}
          match={pageMatch.match}
          hasUploadField={form.resumeStep || form.uploads.some((u) => u.frame === TOP_FRAME)}
          closed={form.closed}
          closedUnknown={!form.read}
          error={pageMatch.error}
          onRetry={pageMatch.load}
          canAddJob={pageMatch.canAddJob}
          contributing={pageMatch.contributing}
          onAdd={pageMatch.contribute}
        />
        <FormPlanView
          plan={form.plan}
          planError={form.planError}
          questionsSeen={form.questionsSeen}
          quiet={pageMatch.status === 'ready'}
          fillingLabel={form.fillingLabel}
          {autofilling}
          {onReveal}
          onCancel={() => (walkStop = true)}
          {answerOffers}
          {savingAnswers}
          {onSave}
          {autofillDiagnostics}
          {autofillDebugReport}
        />
      {/if}

      {#if emptyScan && pageMatch.status === 'empty' && !pageMatch.canAddJob && !asksApplied}
        <EmptyState
          title="No application fields found"
          description="Open the application form, then scan again. If the form is already visible, check that NextKinHR has access to this site."
        >
          {#snippet action()}
            <Button variant="outline" size="sm" onclick={rescan} disabled={scanning}>
              {scanning ? 'Scanning…' : 'Scan again'}
            </Button>
          {/snippet}
        </EmptyState>
      {/if}

      {#if autofillRefusal}
        <PlanRefusalAlert refusal={autofillRefusal} />
      {/if}

      {#if hasOverrideFill}
        <button class="override" onclick={onOverrideFill} disabled={autofilling || settingsBusy}>Fill it anyway</button>
      {/if}

      {#if onRetryCapture && (captureQueue.length > 0 || captureDiagnostics.length > 0)}
        <CaptureStatusCard queue={captureQueue} diagnostics={captureDiagnostics} onRetry={onRetryCapture} />
      {/if}
    {:else if authReady}
      <SignedOutHero busy={authBusy} {onSignIn} />
    {/if}
  </div>

  {#if user && (autofilling || (!form.closed && !form.sent && (form.questionsSeen > 0 || form.uploads.some((upload) => upload.resume))))}
    <AutofillFooter
      {autofilling}
      disabled={settingsBusy}
      bind:walkStop
      questions={form.plan?.items.length ?? form.questionsSeen}
      {onAutofill}
      {footer}
      pageAction={form.pageAction}
      onShowMissing={showMissing}
      {onPageAction}
    />
  {/if}
</div>

<style>
  /* Plain flex wrapper: .match-scroll is the part that scrolls, the Autofill
   * button stays pinned below it. */
  .match-panel {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .match-scroll {
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  /* :global — a direct child can be a component's own root (MatchCard's card),
   * which carries that component's own scope hash, not this one. Without this, a
   * flex column with `overflow-y: auto` still shrinks its children to fit before
   * it scrolls — content taller than the visible area (a fully loaded MatchCard,
   * well over a short skeleton) proportionally squashed every child's height.
   * `flex-shrink: 0` makes .match-scroll actually scroll instead of squeezing
   * its children. */
  .match-scroll > :global(*) {
    flex-shrink: 0;
  }

  .match-scroll > :global(.hero) {
    flex-grow: 1;
  }

  /* The escape hatch after a refusal. A quiet underlined line, not a button:
   * overriding the agent's own judgement should take a deliberate read. */
  .override {
    align-self: center;
    border: 0;
    background: none;
    padding: 4px;
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    color: var(--brand-strong);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .override:hover:not(:disabled) {
    opacity: 0.75;
  }

  .override:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
