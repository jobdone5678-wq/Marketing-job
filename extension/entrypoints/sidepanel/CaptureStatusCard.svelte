<script lang="ts">
  import { ChevronDown, RefreshCw } from '@lucide/svelte';
  import { Button, Card } from 'nextkinhr-design-system';
  import type { CaptureAppliedJob, CaptureDiagnosticEvent } from '../../lib/protocol';

  let {
    queue = [],
    diagnostics = [],
    onRetry,
  }: {
    queue: CaptureAppliedJob[];
    diagnostics: CaptureDiagnosticEvent[];
    onRetry: (eventKey: string) => void;
  } = $props();

  let expanded = $state(false);
  let attentionItems = $derived(
    queue.filter(
      (item) =>
        item.state === 'RETRY_PENDING' ||
        item.state === 'REQUIRES_REVIEW' ||
        item.state === 'FAILED' ||
        item.state === 'SENDING'
    )
  );
  let visible = $derived(attentionItems.length > 0 || queue.length > 0 || diagnostics.length > 0);
</script>

{#if visible}
  <Card class="capture-card">
    <button type="button" class="capture-toggle" onclick={() => (expanded = !expanded)}>
      <span class="capture-summary">
        {#if attentionItems.length > 0}
          Capture sync ({attentionItems.length} pending)
        {:else}
          Capture log ({queue.length} tracked)
        {/if}
      </span>
      <ChevronDown class={expanded ? 'size-3.5 rotate' : 'size-3.5'} />
    </button>

    {#if expanded || attentionItems.length > 0}
      <div class="capture-list">
        {#each (expanded ? queue.slice(0, 6) : attentionItems.slice(0, 3)) as item (item.eventKey)}
          <div class="capture-row">
            <div class="capture-meta">
              <div class="capture-title">{item.title || 'Application'} · {item.company || 'Employer'}</div>
              <div class="capture-state">
                {item.state}{#if item.retryCount > 0} · retry #{item.retryCount}{/if}
              </div>
              {#if item.lastError}
                <div class="capture-error">{item.lastError}</div>
              {/if}
            </div>
            {#if item.state === 'RETRY_PENDING' || item.state === 'REQUIRES_REVIEW' || item.state === 'FAILED'}
              <Button variant="ghost" size="sm" onclick={() => onRetry(item.eventKey)}>
                <RefreshCw class="size-3" />
                Retry
              </Button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if expanded && diagnostics.length > 0}
      <div class="diag-list">
        {#each diagnostics.slice(0, 6) as event (event.timestamp + event.stage + event.eventKey)}
          <div class="diag-row">
            <span>{event.stage}</span>
            <span>{event.state}</span>
          </div>
        {/each}
      </div>
    {/if}
  </Card>
{/if}

<style>
  :global(.capture-card) {
    padding: 10px 12px;
    border-radius: 12px;
    box-shadow: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .capture-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    color: var(--foreground);
    cursor: pointer;
  }

  :global(.rotate) {
    transform: rotate(180deg);
  }

  .capture-list,
  .diag-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .capture-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    font-size: 11px;
    border-top: 1px solid var(--border);
    padding-top: 6px;
  }

  .capture-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .capture-title {
    font-weight: 600;
    color: var(--foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .capture-state {
    color: var(--muted-foreground);
  }

  .capture-error {
    color: var(--destructive, #b91c1c);
    word-break: break-word;
  }

  .diag-row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 10px;
    color: var(--muted-foreground);
    border-top: 1px dashed var(--border);
    padding-top: 4px;
  }
</style>
