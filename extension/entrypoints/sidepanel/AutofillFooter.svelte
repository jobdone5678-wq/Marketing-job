<script lang="ts">
  import { Button } from 'nextkinhr-design-system';
  import { Sparkles, Square } from '@lucide/svelte';

  /**
   * The panel's one committed action, pinned below the scroll.
   *
   * It is deliberately the heaviest thing on screen and the only control at
   * this size: whatever else the column is showing, the answer to "what do I do
   * now" is always the same shape in the same place. The line under it says
   * what the button is about to touch, so pressing it is never a guess.
   */
  let {
    autofilling,
    disabled = false,
    walkStop = $bindable(),
    /** How many questions the fill has to work with, for the line under the button. */
    questions = 0,
    onAutofill,
  }: {
    autofilling: boolean;
    disabled?: boolean;
    walkStop: boolean;
    questions?: number;
    onAutofill: () => void;
  } = $props();
</script>

<div class="match-footer">
  {#if autofilling}
    <!-- The same button, not a second one beside it: while a walk runs
         there is exactly one thing to do with it, and a disabled
         "Filling…" left the user watching something they could not
         call off. -->
    <Button class="nk-cta-quiet w-full h-12 rounded-full text-[14px] font-semibold" variant="outline" size="lg" onclick={() => (walkStop = true)} disabled={walkStop}>
      <Square class="size-4" />
      {walkStop ? 'Stopping…' : 'Stop autofill'}
    </Button>
  {:else}
    <Button class="nk-cta w-full h-12 rounded-full text-[14px] font-semibold" variant="primary" size="lg" onclick={onAutofill} {disabled}>
      <Sparkles class="size-4" />
      Autofill this form
    </Button>
  {/if}

  <p class="foot-note">
    {#if autofilling}
      Stay on the page while NextKinHR fills it.
    {:else if questions > 0}
      {questions} question{questions === 1 ? '' : 's'} on this page · nothing is submitted for you
    {:else}
      Nothing is submitted for you — you review and send.
    {/if}
  </p>
</div>

<style>
  .match-footer {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    padding: 12px 12px 13px;
    border-top: 1px solid var(--border);
    background: var(--card);
  }

  /* A promise, not a caption: the one thing a first-time user needs to believe
     before pressing a button that types into a live application form. */
  .foot-note {
    margin: 0;
    font-size: 11px;
    line-height: 1.35;
    text-align: center;
    color: var(--muted-foreground);
  }
</style>
