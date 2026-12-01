<script lang="ts">
  import { Settings2, Sun, Moon } from '@lucide/svelte';
  import { applyTheme, getTheme, type Theme } from './theme';
import { browser } from 'wxt/browser';
  import { Alert } from 'nextkinhr-design-system';
  import type { HireUser } from '../../lib/auth';
  import type { AutofillSettings } from '../../lib/nextkinhr';
  import SettingsSheet from './SettingsSheet.svelte';

  /**
   * The panel's brand bar: who we are, whether the agent is working, and the
   * gear that folds out everything configurable.
   *
   * Deliberately one line tall. The header is the only fixed chrome above a
   * 400px column, so every row it spends is a row the form plan does not get;
   * the account, the build and the provider mode moved into SettingsSheet for
   * exactly that reason. Signing in is not here either — a signed-out panel has
   * nothing else to say, so the invitation gets the whole column (SignedOutHero).
   */
  let {
    user,
    authReady,
    sending,
    authBusy,
    authError,
    aiSettings,
    settingsBusy,
    settingsError,
    autofilling,
    onSignOut,
    onModeChange,
  }: {
    user: HireUser | null;
    authReady: boolean;
    sending: boolean;
    authBusy: boolean;
    authError: string;
    aiSettings: AutofillSettings | null;
    settingsBusy: boolean;
    settingsError: string;
    autofilling: boolean;
    onSignOut: () => void;
    onModeChange: (mode: 'server' | 'portal_byok') => void;
  } = $props();

  let settingsOpen = $state(false);
  let theme = $state<Theme>(getTheme());

  function toggleTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
  }

  // Signing out takes the sheet's own contents away, so it must not stay open
  // over an empty header.
  $effect(() => {
    if (!user) settingsOpen = false;
  });

  let agentState = $derived(sending ? 'working' : !authReady ? 'waiting' : user ? 'ready' : 'offline');
  let stateLabel = $derived(
    agentState === 'working' ? 'Working' : agentState === 'waiting' ? 'Checking' : agentState === 'ready' ? 'Ready' : 'Signed out',
  );
</script>

<header>
  <div class="bar">
    <span class="brand">
      <img src="/icon/32.png" alt="" class="brand-mark" width="22" height="22" />
      <strong>NextKinHR</strong>
      <span class="build">v{browser.runtime.getManifest().version}</span>
    </span>

    <div class="tools">
      <span class="status {agentState}">
        <span class="dot" aria-hidden="true"></span>
        {stateLabel}
      </span>
      <button
        type="button"
        class="gear"
        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        onclick={toggleTheme}
      >
        {#if theme === 'dark'}<Sun class="size-4" />{:else}<Moon class="size-4" />{/if}
      </button>
      {#if user}
        <button
          type="button"
          class="gear"
          class:open={settingsOpen}
          class:alert={!!settingsError}
          aria-expanded={settingsOpen}
          aria-label={settingsOpen ? 'Close settings' : settingsError ? 'Open settings — a setting needs attention' : 'Open settings'}
          onclick={() => (settingsOpen = !settingsOpen)}
        >
          <Settings2 class="size-4" />
        </button>
      {/if}
    </div>
  </div>

  {#if user && settingsOpen}
    <SettingsSheet
      {user}
      {aiSettings}
      {settingsBusy}
      {settingsError}
      {autofilling}
      {authBusy}
      {onModeChange}
      {onSignOut}
    />
  {/if}

  {#if authError}
    <div class="error"><Alert variant="destructive">{authError}</Alert></div>
  {/if}
</header>

<style>
  header {
    flex: none;
    padding: 12px 14px;
    background: var(--card);
    border-bottom: 1px solid var(--border);
  }

  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .brand strong {
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.015em;
  }

  .brand-mark {
    border-radius: 7px;
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  /* A state chip rather than a badge: the dot carries the state and the word
     only names it, so the chip stays the same width whatever happens. */
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px 0 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    font-size: 11px;
    font-weight: 550;
    color: var(--muted-foreground);
    white-space: nowrap;
  }

  .status.working {
    border-color: color-mix(in srgb, var(--brand) 35%, transparent);
    background: var(--brand-muted);
    color: var(--brand-strong);
  }

  .dot {
    width: 6px;
    height: 6px;
    flex: none;
    border-radius: 999px;
    background: currentcolor;
    opacity: 0.5;
  }

  .status.ready .dot {
    background: var(--success-strong);
    opacity: 1;
  }

  .status.working .dot {
    opacity: 1;
    animation: nk-pulse 1.1s ease-in-out infinite;
  }

  @keyframes nk-pulse {
    50% {
      opacity: 0.25;
    }
  }

  .build {
    font-size: 10px;
    font-weight: 500;
    color: var(--muted-foreground);
    font-variant-numeric: tabular-nums;
  }

  .gear {
    position: relative;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex: none;
    border: 1px solid transparent;
    border-radius: 9px;
    background: none;
    color: var(--muted-foreground);
    cursor: pointer;
  }

  .gear:hover {
    background: var(--accent);
    color: var(--foreground);
  }

  .gear.open {
    border-color: var(--border);
    background: var(--surface-sunken);
    color: var(--foreground);
  }

  /* A dot on the gear, because the message it refers to lives behind it. */
  .gear.alert::after {
    content: "";
    position: absolute;
    top: 3px;
    right: 3px;
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--destructive);
  }

  .error {
    margin-top: 10px;
  }
</style>
