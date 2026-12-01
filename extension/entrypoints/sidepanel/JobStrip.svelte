<script lang="ts">
  import { ChevronDown } from '@lucide/svelte';
  import { companyLogoUrl, type NextkinhrJob, type JobMatch } from '../../lib/nextkinhr';
  import { HIRE_ORIGIN } from '../../lib/auth';

  /**
   * The job as a single line, with the full match card folded behind it.
   *
   * While a form is on screen the plan is what the user watches, and a full
   * match card pushes it below the fold of a 400px panel. This keeps the answer
   * to "which job is this" at one line's cost — and stays a disclosure rather
   * than a replacement, because everything the card offers (tailor, attach,
   * save, the closed-posting warning) still has to be reachable from here.
   *
   * Two controls, not one: the row opens the posting, the chevron opens the
   * card. Folding the link into the toggle would have cost the posting link
   * outright, since the card's own header is hidden while this stands in for it.
   */
  let {
    job,
    match,
    expanded,
    onToggle,
  }: {
    job: NextkinhrJob;
    match: JobMatch | null;
    expanded: boolean;
    onToggle: () => void;
  } = $props();

  let logoUrl = $derived(companyLogoUrl(job.company));
  let monogram = $derived((job.company || job.title || '?').trim().charAt(0).toUpperCase());
  let logoFailed = $state(false);
  let jobUrl = $derived(job.public_slug ? `${HIRE_ORIGIN}/jobs/${encodeURIComponent(job.public_slug)}` : '');
  let pct = $derived(match ? Math.max(0, Math.min(100, match.coverage_percent)) : null);
</script>

<div class="strip" class:expanded>
  <svelte:element
    this={jobUrl ? 'a' : 'div'}
    class="main"
    href={jobUrl || undefined}
    target={jobUrl ? '_blank' : undefined}
    rel={jobUrl ? 'noreferrer' : undefined}
  >
    {#key job.company}
      <span class="logo">
        {#if logoUrl && !logoFailed}
          <img src={logoUrl} alt="" onerror={() => (logoFailed = true)} />
        {:else}
          <span class="monogram">{monogram}</span>
        {/if}
      </span>
    {/key}
    <span class="meta">
      <span class="title">{job.title}</span>
      {#if job.company}<span class="company">{job.company}</span>{/if}
    </span>
    {#if pct !== null}
      <span class="pct nk-num">{pct}%</span>
    {/if}
  </svelte:element>

  <button
    type="button"
    class="fold"
    aria-expanded={expanded}
    aria-label="{expanded ? 'Hide' : 'Show'} the match details for {job.title}"
    onclick={onToggle}
  >
    <ChevronDown class="size-4" />
  </button>
</div>

<style>
  .strip {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px 6px 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
  }

  .strip:hover {
    border-color: color-mix(in srgb, var(--brand) 40%, var(--border));
  }

  /* Open, it is the head of the card below it rather than a row of its own. */
  .strip.expanded {
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
    border-bottom-color: transparent;
  }

  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 0;
    text-decoration: none;
    color: inherit;
    border-radius: 10px;
  }

  .logo {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 9px;
    overflow: hidden;
    border: 1px solid var(--border);
    background: var(--muted);
  }

  .logo img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .monogram {
    font-size: 13px;
    font-weight: 700;
    color: var(--muted-foreground);
  }

  .meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .company {
    font-size: 11px;
    color: var(--muted-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pct {
    flex: none;
    font-size: 13px;
    font-weight: 650;
    color: var(--brand-strong);
  }

  .fold {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 9px;
    background: none;
    color: var(--muted-foreground);
    cursor: pointer;
    transition: transform 180ms, background-color 150ms;
  }

  .fold:hover {
    background: var(--accent);
    color: var(--foreground);
  }

  .strip.expanded .fold {
    transform: rotate(180deg);
  }
</style>
