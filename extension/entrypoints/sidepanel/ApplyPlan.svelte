<script lang="ts">
  import { Check, ChevronDown, Loader, TriangleAlert } from '@lucide/svelte';
  import { Card } from 'nextkinhr-design-system';
  import type { ApplyPlan, PlanItem } from '../../lib/applyPlan';
  import type { AutofillDiagnostics } from '../../lib/formFill';
  import { formatSanitizedDebugReport, type AutofillDebugReport } from '../../lib/autofillDebug';
  import { normalizeLabel } from '../../lib/fieldKeys';

  /**
   * The panel's account of the application form in front of the user: what it
   * asks and how far the required and optional questions are along.
   *
   * It reaches the page through nobody — `onReveal` is the one thing it asks for,
   * and App.svelte decides what that means. The plan itself is computed in
   * `lib/applyPlan.ts`, so this file has no arithmetic to get wrong.
   *
   * Visually it is the panel's centrepiece while a walk runs: the percentage is
   * the largest figure on screen, the bar spans the card, and each question is a
   * row whose mark changes under the cursor. Once every required question is
   * answered the card folds itself away — the work is done, and what comes after
   * it in the column is what matters next.
   */
  let {
    plan,
    /** The question being filled right now, by label — the walk's cursor. */
    filling = null,
    /** True while a walk is running: the card's own heading takes over, since
     *  that is where the user is looking while the page scrolls past. */
    walking = false,
    onReveal,
    onCancel,
    autofillDiagnostics = null,
    autofillDebugReport = null,
  }: {
    plan: ApplyPlan;
    filling?: string | null;
    walking?: boolean;
    onReveal: (item: PlanItem) => void;
    onCancel: () => void;
    autofillDiagnostics: AutofillDiagnostics | null;
    autofillDebugReport?: AutofillDebugReport | null;
  } = $props();

  let copiedDebug = $state(false);
  async function copyDebugReport() {
    if (!autofillDebugReport || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(formatSanitizedDebugReport(autofillDebugReport));
      copiedDebug = true;
      setTimeout(() => {
        copiedDebug = false;
      }, 2000);
    } catch {
      copiedDebug = false;
    }
  }

  /** Field ids and normalised labels the last autofill could not complete. */
  let needsReview = $derived.by(() => {
    const report = autofillDiagnostics;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup map rebuilt per derivation
    const ids = new Map<string, string>();
    if (!report) return ids;
    for (const entry of [...report.requiresReview, ...report.unresolved]) {
      const key = entry.fieldId ? `id:${entry.fieldId}` : `label:${normalizeLabel(entry.label)}`;
      ids.set(key, entry.reason || 'Review this question on the form.');
    }
    return ids;
  });

  function reviewState(item: PlanItem) {
    return !item.answered && (needsReview.get(`id:${item.frame}:${item.fieldId}`) || needsReview.get(`label:${normalizeLabel(item.label)}`));
  }

  /** What the icon says, for a reader that cannot see it — the icon itself is
   *  aria-hidden, so without this the state never reaches a screen reader. */
  function itemState(item: PlanItem): string {
    if (filling === item.label) return 'filling now';
    const reason = reviewState(item);
    if (reason) return reason;
    return item.answered ? 'answered' : 'not answered';
  }

  let required = $derived(plan.items.filter((i) => i.required));
  let optional = $derived(plan.items.filter((i) => !i.required));
  let percent = $derived(plan.required?.percent ?? 0);
  let reviewCount = $derived(plan.items.filter(reviewState).length);
  // Complete means nothing is left to do here. A field the last fill could not
  // finish is something left to do, however the required count reads — folding
  // the list away would hide the very rows the note below asks the user to tap.
  let complete = $derived(
    !walking && reviewCount === 0 && !!plan.required && plan.required.answered >= plan.required.total,
  );

  /** Folded once there is nothing left to do here — and reopened by the user,
   *  or forced back open the moment a walk starts or the form regains an
   *  unanswered question, because `complete` flips and this tracks it. */
  let collapsed = $derived(complete);

  let heading = $derived(
    walking
      ? 'Autofilling…'
      : plan.required
        ? `${plan.required.answered}/${plan.required.total} required fields filled`
        : 'Application form',
  );
</script>

{#snippet group(heading: string, items: PlanItem[], count?: string)}
  {#if items.length > 0}
    <div class="group">
      <p class="nk-section">{heading}</p>
      {#if count}<span class="count nk-num" aria-label="{count} optional questions answered">{count}</span>{/if}
    </div>
    <ul>
      {#each items as item (item.key)}
        <li>
          <button
            type="button"
            class="item"
            class:answered={item.answered}
            class:needs-review={reviewState(item)}
            class:active={filling === item.label}
            aria-label="{item.label}: {itemState(item)}"
            onclick={() => onReveal(item)}
          >
            <span class="mark" aria-hidden="true">
              {#if filling === item.label}
                <Loader class="size-3 spin" />
              {:else if reviewState(item)}
                <TriangleAlert class="size-3" />
              {:else if item.answered}
                <Check class="size-3" />
              {/if}
            </span>
            <span class="label">{item.label}</span>
            {#if reviewState(item)}<span class="review-tag" title={itemState(item)}>Review</span>{/if}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

<Card class="apply-plan">
  <div class="head">
    <div class="headline">
      <span class="title">{heading}</span>
      {#if walking}
        <!-- Cancel belongs beside the progress it cancels, not pinned at the far
             end of the panel: while a walk runs, this card is what the user is
             watching. -->
        <button type="button" class="cancel" onclick={onCancel}>Cancel</button>
      {:else if complete}
        <button
          type="button"
          class="fold"
          class:open={!collapsed}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Show the questions' : 'Hide the questions'}
          onclick={() => (collapsed = !collapsed)}
        >
          <ChevronDown class="size-4" />
        </button>
      {/if}
    </div>

    {#if plan.required}
      <!-- The bar states the same figure as the percentage beside it, so it
           carries no label of its own; the figure is what a screen reader reads. -->
      <div class="meter">
        <span
          class="pct nk-num"
          class:done={complete}
          aria-label="{plan.required.answered} of {plan.required.total} required questions answered"
        >
          {percent}%
        </span>
        <div class="bar" role="presentation">
          <div class="fill" class:done={complete} style="width: {percent}%">
            {#if walking && percent > 0}<span class="nk-sheen sheen"></span>{/if}
          </div>
        </div>
      </div>
    {/if}

    {#if reviewCount > 0 && !walking}
      <p class="review-note">
        <TriangleAlert class="size-3.5" />
        {reviewCount} field{reviewCount === 1 ? '' : 's'} left for you — tap one to jump to it.
      </p>
    {/if}
  </div>

  {#if !collapsed}
    <div class="body">
      {@render group('Required', required)}
      {@render group('Optional', optional, plan.optional ? `${plan.optional.answered}/${plan.optional.total}` : undefined)}
    </div>
  {/if}
  {#if autofillDebugReport && !walking}
    <details class="debug-panel">
      <summary class="debug-summary">
        Diagnostics ({autofillDebugReport.domSummary.scopedQuestions} logical / {autofillDebugReport.domSummary.rawControls} raw)
      </summary>
      <div class="debug-body">
        <div class="debug-stats">
          <span>Run: <code>{autofillDebugReport.runId.slice(0, 8)}</code></span>
          {#if autofillDebugReport.completionSummary}
            <span>Req: {autofillDebugReport.completionSummary.requiredFilled}/{autofillDebugReport.completionSummary.requiredTotal} ({autofillDebugReport.completionSummary.requiredPercent}%)</span>
            <span>New: {autofillDebugReport.completionSummary.newlyAutofilled}</span>
            <span>Existing: {autofillDebugReport.completionSummary.preExistingFilled}</span>
            <span>Review: {autofillDebugReport.completionSummary.requiresReview + autofillDebugReport.completionSummary.missingInformation}</span>
          {/if}
          <span>Plan: {autofillDebugReport.metrics.planningCoverage}%</span>
          <span>Complete: {autofillDebugReport.metrics.overallFieldCompletionRate}%</span>
          <span>Resume: {autofillDebugReport.resumeStatus.status}</span>
        </div>
        <button type="button" class="debug-copy" onclick={copyDebugReport}>
          {copiedDebug ? 'Copied' : 'Copy Debug Report'}
        </button>
      </div>
    </details>
  {/if}
</Card>

<style>
  /* Same inset as MatchCard, for the same reason: the panel's own padding is the
   * card's outer margin, so a margin here would double it. */
  :global(.apply-plan) {
    padding: 16px;
    border-radius: 16px;
    box-shadow: none;
  }

  .head {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .headline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .title {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: -0.005em;
  }

  .cancel {
    flex: none;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted-foreground);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .cancel:hover {
    color: var(--destructive);
  }

  .fold {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--muted-foreground);
    cursor: pointer;
    transition: transform 180ms, background-color 150ms;
  }

  .fold:hover {
    background: var(--accent);
  }

  .fold.open {
    transform: rotate(180deg);
  }

  /* The percentage reads first and the bar confirms it, so they share a row with
   * the figure given the weight — the same order the eye takes anyway. */
  .meter {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .pct {
    flex: none;
    min-width: 46px;
    font-size: 22px;
    font-weight: 700;
    line-height: 1;
    color: var(--brand-strong);
  }

  .pct.done {
    color: var(--success-strong);
  }

  .bar {
    flex: 1;
    height: 6px;
    border-radius: 999px;
    background: var(--muted);
    overflow: hidden;
  }

  .fill {
    position: relative;
    height: 100%;
    border-radius: 999px;
    background: var(--brand);
    overflow: hidden;
    transition: width 250ms cubic-bezier(0.16, 1, 0.3, 1);
  }

  .fill.done {
    background: var(--success);
  }

  .sheen {
    position: absolute;
    inset: 0;
  }

  .review-note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 12px;
    color: var(--warning-strong);
  }

  .body {
    margin-top: 4px;
  }

  .group {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 14px 0 6px;
  }

  .count {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted-foreground);
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  /* Every item is actionable, answered or not: going back to a question you have
   * already answered is how you check what went into it. */
  .item {
    width: 100%;
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 6px 8px;
    border: 0;
    border-radius: 9px;
    background: none;
    text-align: left;
    font: inherit;
    font-size: 13px;
    line-height: 1.35;
    color: var(--muted-foreground);
    cursor: pointer;
  }

  .item:hover {
    background: var(--accent);
  }

  .item.answered {
    color: var(--foreground);
  }

  .item.needs-review {
    color: var(--warning-strong);
  }

  /* The row being filled right now, so the cursor is findable in a long list
   * without hunting for the one spinner. */
  .item.active {
    background: var(--brand-muted);
    color: var(--brand-strong);
    font-weight: 500;
  }

  .review-tag {
    margin-left: auto;
    flex: none;
    padding: 1px 6px;
    border: 1px solid color-mix(in srgb, var(--warning-strong) 35%, transparent);
    border-radius: 999px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  /* The state mark: an empty ring until the question is answered, then a filled
   * brand disc. Nothing is drawn inside the empty one — the dash that used to
   * sit there read as "skipped" where it only ever meant "not yet". */
  .mark {
    flex: none;
    margin-top: 1px;
    display: grid;
    place-items: center;
    width: 17px;
    height: 17px;
    border-radius: 999px;
    border: 1.5px solid var(--border);
    color: var(--muted-foreground);
    transition: background-color 150ms, border-color 150ms, color 150ms;
  }

  .item.answered .mark {
    background: var(--brand);
    border-color: var(--brand);
    color: var(--brand-foreground);
  }

  .item.needs-review .mark {
    background: transparent;
    border-color: color-mix(in srgb, var(--warning-strong) 45%, transparent);
    color: var(--warning-strong);
  }

  .item.active .mark {
    border-color: var(--brand);
    color: var(--brand-strong);
  }

  .label {
    min-width: 0;
  }

  .debug-panel {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 11px;
    color: var(--muted-foreground);
  }

  .debug-summary {
    cursor: pointer;
    user-select: none;
    font-weight: 500;
  }

  .debug-body {
    margin-top: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .debug-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
  }

  .debug-copy {
    align-self: flex-start;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--background);
    color: var(--foreground);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .debug-copy:hover {
    background: var(--accent);
  }

  :global(.spin) {
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
