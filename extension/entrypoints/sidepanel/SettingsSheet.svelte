<script lang="ts">
  import { LogOut } from '@lucide/svelte';
  import type { HireUser } from '../../lib/auth';
  import type { AutofillSettings } from '../../lib/nextkinhr';

  /**
   * Everything the panel can be configured with, folded out of the header.
   *
   * The account, the build and the AI provider mode used to sit in the reading
   * column, where they competed with the one thing the panel is for. They are
   * settings: consulted rarely, changed rarelier. Behind the gear they stop
   * costing the main flow any height, and the column above the Autofill button
   * is only ever the job and the form.
   */
  let {
    user,
    aiSettings,
    settingsBusy,
    settingsError,
    autofilling,
    authBusy,
    onModeChange,
    onSignOut,
  }: {
    user: HireUser;
    aiSettings: AutofillSettings | null;
    settingsBusy: boolean;
    settingsError: string;
    autofilling: boolean;
    authBusy: boolean;
    onModeChange: (mode: 'server' | 'portal_byok') => void;
    onSignOut: () => void;
  } = $props();
</script>

<div class="sheet ev-scale-in">
  <div class="account">
    <span class="avatar" aria-hidden="true">{(user.email || '?').trim().charAt(0).toUpperCase()}</span>
    <span class="who">
      <span class="who-label">Signed in</span>
      <span class="who-email">{user.email}</span>
    </span>
  </div>

  <label class="field">
    <span class="field-label">AI provider</span>
    <select
      value={aiSettings?.mode ?? ''}
      disabled={!aiSettings || settingsBusy || autofilling}
      onchange={(event) => {
        const mode = event.currentTarget.value;
        event.currentTarget.value = aiSettings?.mode ?? '';
        if (mode === 'server' || mode === 'portal_byok') onModeChange(mode);
      }}
    >
      <option value="" disabled>Loading…</option>
      <option value="server">Server</option>
      <option value="portal_byok">Portal API key</option>
      {#if aiSettings?.mode === 'extension_byok'}
        <option value="extension_byok" disabled>Extension API key</option>
      {:else if aiSettings?.mode === 'local'}
        <option value="local" disabled>Local provider</option>
      {/if}
    </select>
  </label>
  {#if settingsError}<p class="field-error" role="alert">{settingsError}</p>{/if}

  <div class="foot">
    <button class="signout" onclick={onSignOut} disabled={authBusy}>
      <LogOut class="size-3.5" />
      Sign out
    </button>
  </div>
</div>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 10px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--surface-sunken);
  }

  .account {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .avatar {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 999px;
    background: var(--brand-muted);
    color: var(--brand-strong);
    font-size: 13px;
    font-weight: 650;
  }

  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .who-label {
    font-size: 10px;
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted-foreground);
  }

  .who-email {
    font-size: 12px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .field-label {
    font-size: 12px;
    color: var(--muted-foreground);
  }

  .field select {
    max-width: 58%;
    height: 32px;
    background: var(--card);
    color: var(--foreground);
    border: 1px solid var(--input);
    border-radius: 10px;
    padding: 0 6px;
    font-size: 13px;
    transition: border-color 150ms, box-shadow 150ms;
  }

  .field select:focus-visible {
    outline: none;
    border-color: var(--ring);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 15%, transparent);
  }

  .field-error {
    margin: -4px 0 0;
    font-size: 12px;
    color: var(--destructive);
  }

  .foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }

  .signout {
    display: flex;
    align-items: center;
    gap: 5px;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted-foreground);
    cursor: pointer;
    transition: color 150ms;
  }

  .signout:hover:not(:disabled) {
    color: var(--destructive);
  }

  .signout:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
