<script lang="ts">
  import { Bell, X } from '@lucide/svelte';
  import { SvelteSet } from 'svelte/reactivity';

  /**
   * What the panel has to say that is not the job or the form: a page that
   * changed mid-fill, a field it could not find, a save that failed.
   *
   * One banner for the lot, stacked at the top of the column rather than
   * scattered down it, because a notice the user has scrolled past is a notice
   * they will not act on. Dismissal is local: these are transient remarks, and
   * the owning state resets them on the next page anyway.
   */
  let { notices }: { notices: string[] } = $props();

  const hidden = new SvelteSet<number>();

  // A new page pushes a fresh list and the indices start over, so a dismissal
  // kept against the old ones would silence whatever inherits those slots. The
  // list only ever grows while a page lasts: any shrink is a rebuild.
  let count = $derived(notices.length);
  let seen = $state(0);
  $effect(() => {
    if (count < seen) hidden.clear();
    seen = count;
  });

  let shown = $derived(notices.map((text, i) => ({ text, i })).filter(({ i }) => !hidden.has(i)));

  function dismiss(i: number) {
    hidden.add(i);
  }
</script>

{#each shown as item (item.i)}
  <div class="notice" role="status">
    <Bell class="size-3.5 glyph" aria-hidden="true" />
    <p>{item.text}</p>
    <button type="button" aria-label="Dismiss" onclick={() => dismiss(item.i)}>
      <X class="size-3.5" />
    </button>
  </div>
{/each}

<style>
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 10px 11px;
    border: 1px solid color-mix(in srgb, var(--warning-strong) 22%, transparent);
    border-radius: 12px;
    background: var(--warning-muted);
    color: var(--warning-strong);
  }

  .notice :global(.glyph) {
    flex: none;
    margin-top: 1px;
  }

  p {
    margin: 0;
    flex: 1;
    min-width: 0;
    font-size: 12px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  button {
    flex: none;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    margin-top: 1px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: inherit;
    opacity: 0.6;
    cursor: pointer;
  }

  button:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--warning-strong) 12%, transparent);
  }
</style>
