<script lang="ts">
  import { t } from '../lib/i18n';
  import type { PlanQuestion } from '../lib/types';
  import { planAnswersComplete } from '../lib/agent/plan-questions';

  let {
    questions,
    disabled = false,
    onSubmit,
  }: {
    questions: PlanQuestion[];
    disabled?: boolean;
    onSubmit: (answers: Record<string, string>) => void;
  } = $props();

  let selected = $state<Record<string, string>>({});
  let custom = $state<Record<string, string>>({});

  const answers = $derived.by(() => {
    const next: Record<string, string> = {};
    for (const question of questions) {
      const own = (custom[question.id] ?? '').trim();
      next[question.id] = own || (selected[question.id] ?? '').trim();
    }
    return next;
  });
  const canSubmit = $derived(!disabled && planAnswersComplete(questions, answers));

  function choose(id: string, option: string) {
    selected = { ...selected, [id]: option };
    custom = { ...custom, [id]: '' };
  }

  function setCustom(id: string, value: string) {
    custom = { ...custom, [id]: value };
    if (value.trim()) selected = { ...selected, [id]: '' };
  }

  function submit(event: Event) {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit(answers);
  }
</script>

<form class="plan-questions" onsubmit={submit}>
  <p class="lead">{$t('chat.plan.questionsLead')}</p>
  {#each questions as question, index (question.id)}
    <fieldset class="question" disabled={disabled}>
      <legend>{index + 1}. {question.prompt}</legend>
      {#if question.options.length}
        <div class="options">
          {#each question.options as option (`${question.id}:${option}`)}
            <label class="option">
              <input
                type="radio"
                name={`plan-q-${question.id}`}
                value={option}
                checked={selected[question.id] === option && !(custom[question.id] ?? '').trim()}
                onchange={() => choose(question.id, option)}
              />
              <span>{option}</span>
            </label>
          {/each}
        </div>
      {/if}
      <label class="custom">
        <span>{$t('chat.plan.questionsCustom')}</span>
        <input
          type="text"
          value={custom[question.id] ?? ''}
          placeholder={$t('chat.plan.questionsCustomPlaceholder')}
          oninput={(event) => setCustom(question.id, event.currentTarget.value)}
        />
      </label>
    </fieldset>
  {/each}
  <button class="btn btn-sm" type="submit" disabled={!canSubmit}>
    {$t('chat.plan.questionsSubmit')}
  </button>
</form>

<style>
  .plan-questions {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-top: 0.5rem;
  }

  .lead {
    margin: 0;
    font-size: 0.875rem;
  }

  .question {
    margin: 0;
    padding: 0.65rem 0.75rem;
    border: 1px solid var(--border);
    border-radius: 10px;
  }

  legend {
    padding: 0 0.2rem;
    font-size: 0.875rem;
    font-weight: 600;
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    margin: 0.45rem 0;
  }

  .option {
    display: flex;
    align-items: flex-start;
    gap: 0.45rem;
    font-size: 0.85rem;
  }

  .custom {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin-top: 0.4rem;
    font-size: 0.8rem;
  }

  .custom input {
    width: 100%;
    box-sizing: border-box;
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg, transparent);
    color: inherit;
  }
</style>
