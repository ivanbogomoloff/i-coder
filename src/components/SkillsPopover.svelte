<script lang="ts">
  import { createPopover, melt } from '@melt-ui/svelte';
  import { Pin, Sparkles } from 'lucide-svelte';
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n';
  import { filterSkills, scanSkills, type SkillRecord } from '../lib/skills/catalog';

  let {
    placement = 'left-start',
    pinnedIds = [],
    onInsert,
    onCreate,
    onTogglePin,
  }: {
    placement?: 'left-start' | 'bottom-start' | 'top-start';
    pinnedIds?: string[];
    onInsert: (skill: SkillRecord) => void;
    onCreate: () => void;
    onTogglePin: (id: string) => void;
  } = $props();

  let skills = $state<SkillRecord[]>([]);
  let issues = $state<string[]>([]);
  let loading = $state(false);
  let query = $state('');
  let scanError = $state('');

  const visible = $derived(filterSkills(skills, query));
  const projectSkills = $derived(visible.filter((skill) => skill.source === 'project'));
  const personalSkills = $derived(visible.filter((skill) => skill.source === 'personal'));

  const {
    elements: { trigger, content },
    states: { open },
  } = createPopover({
    preventScroll: false,
    positioning: {
      placement: untrack(() => placement),
      gutter: 8,
      flip: { fallbackPlacements: ['top-end', 'top-start'] },
    },
  });

  async function refresh() {
    loading = true;
    scanError = '';
    skills = [];
    issues = [];
    try {
      const scanned = await scanSkills();
      skills = scanned.skills;
      issues = scanned.issues;
    } catch (error) {
      skills = [];
      issues = [];
      scanError = error instanceof Error ? error.message : $t('chat.skills.readFailedPopover');
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (!$open) return;
    void refresh();
  });

  function choose(skill: SkillRecord) {
    if (skill.error) return;
    onInsert(skill);
    open.set(false);
  }

  function createSkill() {
    onCreate();
    open.set(false);
  }
</script>

<button
  type="button"
  class="skills-btn"
  use:melt={$trigger}
  aria-label={$t('chat.skills.label')}
  title={$t('chat.skills.label')}
>
  <Sparkles size={14} />
</button>

{#if $open}
  <div class="skills-popover" use:melt={$content}>
    <input
      class="filter"
      type="search"
      placeholder={$t('chat.skills.search')}
      aria-label={$t('chat.skills.search')}
      bind:value={query}
    />
    <button type="button" class="create" onclick={createSkill}>{$t('chat.skills.create')}</button>
    {#if loading}
      <p class="status">{$t('chat.skills.searching')}</p>
    {:else if scanError}
      <p class="status">{scanError}</p>
    {:else if !visible.length}
      <p class="status">{$t('chat.skills.none')}</p>
    {:else}
      {#snippet group(title: string, items: SkillRecord[])}
        {#if items.length}
          <section>
            <h3>{title}</h3>
            <ul>
              {#each items as skill (skill.id)}
                <li>
                  <button
                    type="button"
                    class="skill"
                    disabled={!!skill.error}
                    onclick={() => choose(skill)}
                  >
                    <span class="name">{skill.name}</span>
                    <span class="description">{skill.error || skill.description || skill.filePath}</span>
                  </button>
                  <button
                    type="button"
                    class="pin"
                    class:pinned={pinnedIds.includes(skill.id)}
                    aria-label={pinnedIds.includes(skill.id) ? $t('chat.skills.unpin') : $t('chat.skills.pin')}
                    aria-pressed={pinnedIds.includes(skill.id)}
                    disabled={!!skill.error}
                    onclick={() => onTogglePin(skill.id)}
                  >
                    <Pin size={13} />
                  </button>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      {/snippet}
      {@render group($t('chat.skills.project'), projectSkills)}
      {@render group($t('chat.skills.personal'), personalSkills)}
    {/if}
    {#if issues.length}
      <ul class="issues">
        {#each issues as issue (issue)}
          <li>{issue}</li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .skills-btn {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    padding: 0.2rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .skills-btn:hover,
  .skills-btn[data-state='open'] {
    color: var(--fg);
    background: var(--accent-muted);
  }

  .skills-popover {
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    width: 18rem;
    max-height: 22rem;
    overflow: auto;
    padding: 0.45rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
  }

  .create {
    padding: 0.35rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    font: inherit;
    font-size: 0.8rem;
    text-align: left;
  }

  .create:hover {
    background: var(--accent-muted);
  }

  .filter {
    width: 100%;
    padding: 0.35rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
  }

  .status {
    margin: 0;
    color: var(--fg-muted);
    font-size: 0.75rem;
  }

  section h3 {
    margin: 0.15rem 0;
    color: var(--fg-muted);
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: stretch;
    gap: 0.15rem;
  }

  .skill {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    padding: 0.35rem 0.4rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    text-align: left;
  }

  .skill:hover:not(:disabled) {
    background: var(--accent-muted);
  }

  .skill:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .name {
    font-size: 0.8rem;
    font-weight: 600;
  }

  .description {
    color: var(--fg-muted);
    font-size: 0.72rem;
    line-height: 1.3;
  }

  .pin {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    width: 1.7rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .pin.pinned,
  .pin:hover:not(:disabled) {
    color: var(--fg);
    background: var(--accent-muted);
  }

  .issues {
    color: var(--fg-muted);
    font-size: 0.7rem;
    line-height: 1.35;
  }
</style>
