<script lang="ts">
  import { Button } from 'nextkinhr-design-system';
  import { ArrowDown, ArrowRight, Send, Sparkles, Square } from '@lucide/svelte';
  import type { PageAction } from '../../lib/pageAction';
  import type { FooterState } from '../../lib/postFill';

  /**
   * The panel's one committed action, pinned below the scroll.
   *
   * It follows the form: Autofill while there are questions it has not tried, then
   * whatever is left for the candidate, then the page's own Next or Submit. Filling
   * again is a quiet link, never what the button falls back to.
   */
  let {
    autofilling,
    disabled = false,
    walkStop = $bindable(),
    /** How many questions the fill has to work with, for the line under the button. */
    questions = 0,
    footer,
    pageAction = null,
    onAutofill,
    onShowMissing,
    onPageAction,
  }: {
    autofilling: boolean;
    disabled?: boolean;
    walkStop: boolean;
    questions?: number;
    footer: FooterState;
    pageAction?: PageAction | null;
    onAutofill: () => void;
    onShowMissing: () => void;
    onPageAction: () => void;
  } = $props();

  const cta = 'nk-cta w-full h-12 rounded-full text-[14px] font-semibold';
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
    <p class="foot-note">Stay on the page while NextKinHR fills it.</p>
  {:else if footer.mode === 'autofill'}
    <Button class={cta} variant="primary" size="lg" onclick={onAutofill} {disabled}>
      <Sparkles class="size-4" />
      Autofill this form
    </Button>
    <p class="foot-note">
      {#if questions > 0}
        {questions} question{questions === 1 ? '' : 's'} on this page · nothing is submitted for you
      {:else}
        Nothing is submitted for you — you review and send.
      {/if}
    </p>
  {:else}
    {#if footer.mode === 'missing'}
      <Button class={cta} variant="primary" size="lg" onclick={onShowMissing}>
        <ArrowDown class="size-4" />
        {footer.count} required answer{footer.count === 1 ? '' : 's'} left
      </Button>
      <p class="foot-note">Complete {footer.count === 1 ? 'it' : 'them'} to continue.</p>
    {:else if pageAction?.kind === 'next'}
      <Button class={cta} variant="primary" size="lg" onclick={onPageAction}>
        Next step
        <ArrowRight class="size-4" />
      </Button>
      <p class="foot-note">Presses “{pageAction.label}” on the page.</p>
    {:else if pageAction}
      <Button class={cta} variant="primary" size="lg" onclick={onPageAction}>
        <Send class="size-4" />
        Review &amp; submit
      </Button>
      <p class="foot-note">Takes you to “{pageAction.label}” — you press it to send.</p>
    {:else}
      <p class="done">Form filled</p>
      <p class="foot-note">Review it, then continue with the button on the page.</p>
    {/if}
    <button type="button" class="again" onclick={onAutofill} {disabled}>Autofill again</button>
  {/if}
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

  .done {
    margin: 0;
    font-size: 14px;
    font-weight: 650;
    color: var(--success-strong);
  }

  .again {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 11px;
    color: var(--muted-foreground);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .again:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
