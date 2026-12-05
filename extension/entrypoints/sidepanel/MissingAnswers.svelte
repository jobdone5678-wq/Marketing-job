<script lang="ts">
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { UserPen } from '@lucide/svelte';
  import { Button, Card } from 'nextkinhr-design-system';
  import type { PlanItem } from '../../lib/applyPlan';
  import type { EnteredAnswer, MissingQuestion } from '../../lib/postFill';

  /**
   * The questions the candidate's profile has no answer for, answerable here: what
   * they type goes into the form and, unless unticked, into their profile.
   */
  let {
    questions,
    saving = false,
    onReveal,
    onSubmit,
  }: {
    questions: MissingQuestion[];
    saving?: boolean;
    onReveal: (item: PlanItem) => void;
    onSubmit: (entries: EnteredAnswer[]) => void;
  } = $props();

  const answers = new SvelteMap<string, string[]>();
  /** Exclusions, so a question that appears later starts ticked like the rest. */
  const unsaved = new SvelteSet<string>();

  const valuesOf = (key: string) => (answers.get(key) ?? []).map((v) => v.trim()).filter(Boolean);

  let entries = $derived(
    questions
      .map((question) => ({ question, values: valuesOf(question.key), save: !unsaved.has(question.key) }))
      .filter((entry) => entry.values.length > 0),
  );

  function set(key: string, value: string) {
    answers.set(key, [value]);
  }

  function toggleChoice(key: string, option: string) {
    const current = answers.get(key) ?? [];
    answers.set(key, current.includes(option) ? current.filter((v) => v !== option) : [...current, option]);
  }

  function toggleSave(key: string) {
    if (!unsaved.delete(key)) unsaved.add(key);
  }

  function inputType(type: string) {
    return ['email', 'tel', 'url', 'number', 'date'].includes(type) ? type : 'text';
  }
</script>

<Card class="missing-answers">
  <p class="title"><UserPen class="size-4" aria-hidden="true" /> Not in your profile</p>
  <p class="hint">
    Your profile doesn't have {questions.length === 1 ? 'this answer' : 'these answers'}. Enter
    {questions.length === 1 ? 'it' : 'them'} here — we'll fill the form and save to your profile for next time.
  </p>

  <ul>
    {#each questions as question (question.key)}
      <li>
        <label class="question" for="missing-{question.key}">
          {question.item.label}{#if question.item.required}<span class="req" aria-label="required"> *</span>{/if}
        </label>

        {#if question.input === 'page'}
          <button type="button" class="link" id="missing-{question.key}" onclick={() => onReveal(question.item)}>
            Choose it on the page
          </button>
        {:else}
          {#if question.input === 'select'}
            <select id="missing-{question.key}" onchange={(e) => set(question.key, e.currentTarget.value)}>
              <option value="">Select…</option>
              {#each question.options as option, i (i)}
                <option value={option}>{option}</option>
              {/each}
            </select>
          {:else if question.input === 'multi'}
            <div class="choices" id="missing-{question.key}">
              {#each question.options as option, i (i)}
                <label>
                  <input type="checkbox" onchange={() => toggleChoice(question.key, option)} />
                  {option}
                </label>
              {/each}
            </div>
          {:else if question.input === 'textarea'}
            <textarea id="missing-{question.key}" rows="3" oninput={(e) => set(question.key, e.currentTarget.value)}></textarea>
          {:else}
            <input
              id="missing-{question.key}"
              type={inputType(question.field.type)}
              oninput={(e) => set(question.key, e.currentTarget.value)}
            />
          {/if}
          <label class="keep">
            <input type="checkbox" checked={!unsaved.has(question.key)} onchange={() => toggleSave(question.key)} />
            Save to my profile
          </label>
        {/if}
      </li>
    {/each}
  </ul>

  {#if questions.some((q) => q.input !== 'page')}
    <Button class="missing-submit" variant="primary" size="sm" onclick={() => onSubmit(entries)} disabled={saving || entries.length === 0}>
      {saving ? 'Saving…' : entries.length === 0 || entries.some((e) => e.save) ? 'Fill & save' : 'Fill the form'}
    </Button>
  {/if}
</Card>

<style>
  :global(.missing-answers) {
    padding: 16px;
    border-radius: 16px;
    box-shadow: none;
    border-color: color-mix(in srgb, var(--warning-strong) 35%, transparent);
  }

  :global(.missing-submit) {
    width: 100%;
    margin-top: 12px;
    border-radius: 999px;
  }

  .title {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }

  .hint {
    margin: 6px 0 12px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--muted-foreground);
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  li {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .question {
    font-size: 12px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  .req {
    color: var(--destructive);
  }

  input:not([type='checkbox']),
  select,
  textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 7px 9px;
    border: 1px solid var(--border);
    border-radius: 9px;
    background: var(--background);
    color: var(--foreground);
    font: inherit;
    font-size: 13px;
  }

  textarea {
    resize: vertical;
  }

  input[type='checkbox'] {
    margin: 0;
    accent-color: var(--brand);
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 140px;
    overflow-y: auto;
    font-size: 12px;
  }

  .choices label,
  .keep {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .keep {
    font-size: 11px;
    color: var(--muted-foreground);
  }

  .link {
    align-self: flex-start;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 12px;
    color: var(--brand-strong);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
</style>
