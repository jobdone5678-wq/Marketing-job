<script lang="ts">
  import { CircleCheckBig } from '@lucide/svelte';
  import { Button, Card } from 'nextkinhr-design-system';
  import type { AppliedJob } from './applied.svelte';

  /**
   * The one question the panel asks unprompted, when the page it was filling
   * looks like it just got submitted. It leads the column because the answer is
   * worth little an hour later, and it asks for nothing the page already told us.
   */
  let { job, saving, onConfirm, onDismiss }: {
    job: AppliedJob;
    saving: boolean;
    onConfirm: (title: string, company: string) => void;
    onDismiss: () => void;
  } = $props();

  let title = $state('');
  let company = $state('');
</script>

<Card class="applied-prompt ev-scale-in">
  <div class="head">
    <span class="glyph" aria-hidden="true"><CircleCheckBig class="size-4" /></span>
    <div class="headtext">
      <p class="question">Did you submit this application?</p>
      {#if job.title && job.company}
        <p class="job">{job.title} · {job.company}</p>
      {/if}
    </div>
  </div>

  {#if !(job.title && job.company)}
    <div class="job-details">
      {#if !job.title}
        <label>Job title <input bind:value={title} maxlength="200" disabled={saving} /></label>
      {:else}
        <span>{job.title}</span>
      {/if}
      {#if !job.company}
        <label>Company <input bind:value={company} maxlength="200" disabled={saving} /></label>
      {:else}
        <span>{job.company}</span>
      {/if}
    </div>
  {/if}

  <div class="actions">
    <Button class="applied-no" variant="ghost" size="sm" onclick={onDismiss} disabled={saving}>Not yet</Button>
    <Button
      class="applied-yes"
      variant="primary"
      size="sm"
      onclick={() => onConfirm(job.title || title, job.company || company)}
      disabled={saving || !(job.title || title.trim()) || !(job.company || company.trim())}
    >
      {saving ? 'Saving…' : 'Yes, mark as applied'}
    </Button>
  </div>
</Card>

<style>
  /* Same inset as the other cards in the panel, with the brand tint that marks
   * it as the one card asking rather than reporting. */
  :global(.applied-prompt) {
    padding: 16px;
    border-radius: 16px;
    box-shadow: none;
    border-color: color-mix(in srgb, var(--brand) 28%, var(--border));
    background: color-mix(in srgb, var(--brand-muted) 55%, var(--card));
  }

  .head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .glyph {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 999px;
    background: var(--card);
    color: var(--brand-strong);
  }

  .headtext {
    min-width: 0;
  }

  .question {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.3;
  }

  .job {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted-foreground);
  }

  .job-details,
  .job-details label {
    display: grid;
    gap: 4px;
    margin-top: 10px;
    font-size: 12px;
  }

  .job-details input {
    height: 36px;
    border: 1px solid var(--input);
    border-radius: 10px;
    background: var(--card);
    color: var(--foreground);
    padding: 0 10px;
    font-size: 13px;
    transition: border-color 150ms, box-shadow 150ms;
  }

  .job-details input:focus-visible {
    outline: none;
    border-color: var(--ring);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 15%, transparent);
  }

  .actions {
    margin-top: 12px;
    display: flex;
    gap: 8px;
  }

  :global(.applied-no) {
    border-radius: 999px;
  }

  /* The affirmative takes the room, because it is the answer that does something. */
  :global(.applied-yes) {
    flex: 1;
    border-radius: 999px;
    font-weight: 600;
  }
</style>
