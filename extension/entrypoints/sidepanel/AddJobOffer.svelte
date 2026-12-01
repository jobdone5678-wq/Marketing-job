<script lang="ts">
  import { Plus, Sparkles } from '@lucide/svelte';
  import { Button, Card } from 'nextkinhr-design-system';
  import { jobCatalogEnabled } from '../../lib/pageMatch';

  // The Match tab's offer on a vacancy NextKinHR does not carry yet: add it in one click.
  let { adding, onAdd }: { adding: boolean; onAdd: () => void } = $props();
</script>

<Card class="add-job ev-scale-in">
  <span class="glyph" aria-hidden="true"><Sparkles class="size-5" /></span>
  <Button class="add-job-cta" variant="primary" size="lg" onclick={onAdd} disabled={adding}>
    <Plus class="size-4" />
    {adding ? 'Saving…' : jobCatalogEnabled() ? 'Add this job' : 'Save job'}
  </Button>
  {#if jobCatalogEnabled()}<p class="add-job-hint">See your match score and tailor your CV</p>{/if}
</Card>

<style>
  /* :global — Card renders its own root, which carries the design system's scope
   * hash rather than this component's; the same reason .match-scroll > * is
   * written this way. */
  :global(.add-job) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 22px 16px;
    text-align: center;
    border-radius: 16px;
    box-shadow: none;
    border-style: dashed;
  }

  .glyph {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 14px;
    background: var(--brand-muted);
    color: var(--brand-strong);
  }

  /* The same pill as the pinned Autofill button: this is an invitation on an
   * otherwise empty panel, and it is the only thing to press. */
  :global(.add-job-cta) {
    width: 100%;
    height: 42px;
    border-radius: 9999px;
    font-weight: 600;
    white-space: normal;
    max-width: 100%;
  }

  .add-job-hint {
    color: var(--muted-foreground);
    font-size: 12px;
    line-height: 1.4;
  }
</style>
