<script lang="ts">
  import { Button, EmptyState, Skeleton } from 'nextkinhr-design-system';
  import type { NextkinhrJob, JobMatch } from '../../lib/nextkinhr';
  import AddJobOffer from './AddJobOffer.svelte';
  import MatchCard from './MatchCard.svelte';
  import JobStrip from './JobStrip.svelte';

  // The Match tab's verdict on the page: the match card, its loading and failed states,
  // or the offer to add a vacancy NextKinHR does not carry yet.
  let {
    status,
    job,
    match,
    hasUploadField,
    closed,
    closedUnknown,
    error,
    onRetry,
    canAddJob,
    contributing,
    onAdd,
    /** The form is the story, not the match: the card folds behind a one-line
     *  strip so the plan stays above the fold (see MatchTab). */
    compact = false,
  }: {
    status: 'idle' | 'loading' | 'ready' | 'error' | 'empty';
    job: NextkinhrJob | null;
    match: JobMatch | null;
    hasUploadField: boolean;
    closed: boolean;
    closedUnknown: boolean;
    error: string;
    onRetry: () => void;
    canAddJob: boolean;
    contributing: boolean;
    onAdd: () => void;
    compact?: boolean;
  } = $props();

  let expanded = $state(false);
</script>

{#if status === 'ready' && job && match}
  <!-- One block, so the column gap never opens between the strip and the card
       it discloses. -->
  <div class="job-block">
  {#if compact}
    <JobStrip {job} {match} {expanded} onToggle={() => (expanded = !expanded)} />
  {/if}
  <!-- Hidden, never unmounted. The card owns the tailoring run it is following,
       the saved state it has loaded and the tailored CV it found; swapping it
       out for the strip would drop all three — and with them "Attach tailored
       CV", which is offered on exactly the upload-bearing pages that put the
       panel into compact mode in the first place. -->
  <div class="card-slot" class:folded={compact && !expanded} class:under-strip={compact}>
    <MatchCard {job} {match} {hasUploadField} {closed} {closedUnknown} />
  </div>
  </div>
{:else if status === 'loading'}
  <div class="match-skeleton">
    <Skeleton class="h-9 w-9 rounded-xl" />
    <div class="match-skeleton-lines">
      <Skeleton class="h-3 w-2/3 rounded" />
      <Skeleton class="h-3 w-1/3 rounded" />
    </div>
  </div>
{:else if status === 'error'}
  <EmptyState title="Match unavailable" description={error}>
    {#snippet action()}
      <Button variant="outline" size="sm" onclick={onRetry}>Retry</Button>
    {/snippet}
  </EmptyState>
{:else if status === 'empty' && canAddJob}
  <!-- Not an empty state but an offer: a vacancy NextKinHR does not carry yet is
       the one moment the panel can ask for something useful, so it leads with
       the action and says what it buys — rather than reporting a miss. Any
       other page gets nothing here (see canAddJob). -->
  <AddJobOffer adding={contributing} {onAdd} />
{/if}

<style>
  .job-block {
    display: flex;
    flex-direction: column;
  }

  .card-slot.folded {
    display: none;
  }

  /* Open under the strip, the two read as one card — and the strip has already
     named the job, so the cards own header steps aside. */
  .card-slot.under-strip :global(.card) {
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }

  .card-slot.under-strip :global(.job) {
    display: none;
  }

  .match-skeleton {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
  }

  .match-skeleton-lines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
</style>
