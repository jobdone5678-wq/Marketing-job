<script lang="ts">
  import { Zap } from '@lucide/svelte';
  import { Button } from 'nextkinhr-design-system';

  /**
   * The whole panel before sign-in: what this does, the three steps it takes,
   * and the one button that starts them.
   *
   * A signed-out panel has exactly one useful action, so it gets the column
   * rather than a line in the header. The numbered steps are not decoration —
   * they are the answer to "I installed this, now what", which a bare sign-in
   * button leaves the reader to guess at.
   */
  let { busy, onSignIn }: { busy: boolean; onSignIn: () => void } = $props();

  const steps = [
    { title: 'Connect your NextKinHR account', body: 'Your profile, CV and saved answers come with you.' },
    { title: 'Open any job application', body: 'The panel reads every question the form asks and keeps count.' },
    { title: 'Autofill, then check it over', body: 'Every answer stays yours to change before you submit.' },
  ];
</script>

<div class="hero ev-rise">
  <span class="glyph" aria-hidden="true"><Zap class="size-6" /></span>
  <h1>Apply without the retyping</h1>
  <p class="sub">NextKinHR fills job applications from your profile and keeps track of the ones you send.</p>

  <ol class="steps">
    {#each steps as step, i (step.title)}
      <li>
        <span class="num" aria-hidden="true">{i + 1}</span>
        <span class="text">
          <span class="step-title">{step.title}</span>
          <span class="step-body">{step.body}</span>
        </span>
      </li>
    {/each}
  </ol>

  <Button class="nk-cta w-full h-12 rounded-full text-[14px] font-semibold" variant="primary" size="lg" onclick={onSignIn} disabled={busy}>
    {busy ? 'Signing in…' : 'Sign in with NextKinHR'}
  </Button>
</div>

<style>
  .hero {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 16px 4px 24px;
  }

  .glyph {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 18px;
    background: var(--brand-muted);
    color: var(--brand-strong);
  }

  h1 {
    margin: 16px 0 0;
    font-size: 18px;
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.25;
  }

  .sub {
    margin: 6px 0 0;
    max-width: 30ch;
    font-size: 13px;
    line-height: 1.45;
    color: var(--muted-foreground);
  }

  .steps {
    list-style: none;
    margin: 20px 0;
    padding: 0;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: left;
  }

  .steps li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
  }

  .num {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 999px;
    background: var(--brand-muted);
    color: var(--brand-strong);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .step-title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
  }

  .step-body {
    font-size: 12px;
    line-height: 1.4;
    color: var(--muted-foreground);
  }
</style>
