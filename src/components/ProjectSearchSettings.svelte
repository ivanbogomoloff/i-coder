<script lang="ts">
  import { get } from 'svelte/store';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { fsReady } from '../lib/fs/store';
  import { saveSearchRules, searchRules } from '../lib/search/rules';
  import { usesLiveSearch } from '../lib/search/project-search';
  import { tr, t } from '../lib/i18n';

  const projectKey = currentProjectKey();

  let text = $state(get(searchRules).text);
  let focused = $state(false);
  let pending = $state(false);
  let error = $state('');
  let indexSize = $state('');
  let indexSizeError = $state('');
  let indexSizeBusy = $state(false);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const indexed = $derived($fsReady && !usesLiveSearch());

  $effect(() => {
    const next = $searchRules.text;
    if (!focused) text = next;
  });

  async function persist(prefs = get(searchRules)) {
    if (!projectKey) return;
    pending = true;
    error = '';
    try {
      await saveSearchRules(projectKey, prefs);
      const { reindexProjectSearch } = await import('../lib/search/project-search');
      await reindexProjectSearch();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      pending = false;
    }
  }

  function onText(value: string) {
    text = value;
    const next = { ...get(searchRules), text: value, customized: true };
    searchRules.set(next);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void persist(next), 400);
  }

  async function toggle(on: boolean) {
    if (!projectKey) return;
    const next = { ...get(searchRules), enabled: on };
    searchRules.set(next);
    await persist(next);
  }

  async function onShowIndexSize() {
    indexSize = '';
    indexSizeError = '';
    indexSizeBusy = true;
    try {
      const { getProjectSearchIndexSize } = await import('../lib/search/project-search');
      const stats = await getProjectSearchIndexSize();
      if (!stats) {
        indexSize = tr('settings.search.off');
        return;
      }
      const mb = (stats.bytes / 1024 / 1024).toFixed(2);
      const busy = stats.indexing ? tr('settings.search.indexing') : '';
      indexSize = tr('settings.search.indexSize', { mb, files: stats.files, busy });
    } catch (err) {
      indexSizeError = err instanceof Error ? err.message : String(err);
    } finally {
      indexSizeBusy = false;
    }
  }
</script>

<section class="project-search">
  <h3 class="project-search-title">{$t('settings.project.section.search')}</h3>

  {#if !projectKey}
    <p class="hint">{$t('settings.search.open')}</p>
  {:else}
    <label class="check-row">
      <input
        type="checkbox"
        checked={$searchRules.enabled}
        disabled={pending}
        onchange={(e) => void toggle((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>
        <span class="check-label">{$t('settings.search.enable')}</span>
        <span class="hint">{$t('settings.search.enable.hint')}</span>
      </span>
    </label>

    <label class="rules-label" for="project-search-rules">{$t('settings.search.rules')}</label>
    <textarea
      id="project-search-rules"
      class="rules"
      spellcheck="false"
      rows="14"
      value={text}
      onfocus={() => (focused = true)}
      onblur={() => (focused = false)}
      oninput={(e) => onText((e.currentTarget as HTMLTextAreaElement).value)}
    ></textarea>

    {#if indexed}
      <div class="index-size-row">
        <button class="btn btn-sm" type="button" disabled={indexSizeBusy} onclick={() => void onShowIndexSize()}>
          {$t('settings.search.showSize')}
        </button>
        {#if indexSize}<span class="hint">{indexSize}</span>{/if}
        {#if indexSizeError}<span class="hint index-size-error">{indexSizeError}</span>{/if}
      </div>
    {/if}
    {#if error}<p class="hint index-size-error">{error}</p>{/if}
  {/if}
</section>

<style>
  .project-search-title {
    margin: 0 0 0.75rem;
    font-size: 0.95rem;
  }

  .check-row {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
  }

  .check-label {
    display: block;
  }

  .hint {
    display: block;
    margin-top: 0.25rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.4;
  }

  .rules-label {
    display: block;
    margin-top: 0.9rem;
    margin-bottom: 0.35rem;
    font-size: 0.85rem;
  }

  .rules {
    width: 100%;
    min-height: 16rem;
    resize: vertical;
    box-sizing: border-box;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.8rem;
    line-height: 1.45;
  }

  .index-size-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }

  .index-size-error {
    color: var(--danger, #c44);
  }
</style>
