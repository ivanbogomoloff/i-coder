<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Search, X } from 'lucide-svelte';
  import { t } from '../lib/i18n';
  import { revealEditorLine } from '../lib/editor/reveal';
  import { searchProject } from '../lib/search/project-search';
  import type { SearchHit } from '../lib/search/types';
  import {
    folderSearchSession,
    folderSearchTabPath,
    patchFolderSearchSession,
  } from '../lib/search/folder-search-tab';
  import { reportToastError, type ToastHandler } from '../lib/toast';

  let {
    tabId,
    active = false,
    onOpenFile,
    onToast,
  }: {
    tabId: string;
    active?: boolean;
    onOpenFile: (path: string) => void;
    onToast: ToastHandler;
  } = $props();

  const initial = folderSearchSession(tabId);
  const folderPath = $derived(folderSearchTabPath(tabId) ?? '');

  let query = $state(initial.query);
  let strict = $state(initial.strict);
  let results = $state<SearchHit[]>(initial.results);
  let loading = $state(initial.loading);
  let completed = $state(initial.completed);
  let inputEl = $state<HTMLInputElement | null>(null);
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const fileHits = $derived(results.filter((hit) => hit.kind === 'file'));
  const contentHits = $derived(results.filter((hit) => hit.kind === 'content'));

  $effect(() => {
    patchFolderSearchSession(tabId, { query, strict, results, loading, completed });
  });

  $effect(() => {
    if (!active) return;
    const el = inputEl;
    queueMicrotask(() => el?.focus());
  });

  onDestroy(() => {
    if (timer) clearTimeout(timer);
  });

  function relativePath(path: string): string {
    const prefix = `${folderPath}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  }

  function basename(path: string): string {
    const rel = relativePath(path);
    const i = rel.lastIndexOf('/');
    return i >= 0 ? rel.slice(i + 1) : rel;
  }

  function dirname(path: string): string {
    const rel = relativePath(path);
    const i = rel.lastIndexOf('/');
    return i >= 0 ? rel.slice(0, i) : '';
  }

  async function submit(word = strict) {
    const text = query.trim();
    if (!text) {
      results = [];
      loading = false;
      completed = false;
      return;
    }
    const token = ++generation;
    loading = true;
    completed = false;
    try {
      const found = await searchProject(text, 50, folderPath, word);
      if (token !== generation) return;
      results = found;
      completed = true;
    } catch (error) {
      if (token === generation) reportToastError(onToast, error);
    } finally {
      if (token === generation) loading = false;
    }
  }

  function toggleStrict(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    strict = !strict;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!query.trim()) return;
    results = [];
    loading = true;
    completed = false;
    void submit(strict);
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    generation += 1;
    if (!query.trim()) {
      results = [];
      loading = false;
      completed = false;
      timer = null;
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void submit(strict);
    }, 80);
  }

  function runNow() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    void submit();
  }

  function clearQuery() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    generation += 1;
    query = '';
    results = [];
    loading = false;
    completed = false;
    inputEl?.focus();
  }

  function openHit(hit: SearchHit) {
    if (hit.kind === 'content' && hit.line) revealEditorLine(hit.path, hit.line);
    onOpenFile(hit.path);
  }
</script>

<div class="folder-search">
  <p class="folder-search-scope" title={folderPath}>{folderPath || $t('editor.folder.root')}</p>
  <div class="folder-search-field">
    <Search size={16} aria-hidden="true" />
    <input
      bind:this={inputEl}
      type="search"
      placeholder={$t('editor.folderSearch.placeholder')}
      autocomplete="off"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      writingsuggestions="false"
      aria-label={$t('editor.folderSearch.label')}
      bind:value={query}
      oninput={schedule}
      onkeydown={(e) => e.key === 'Enter' && runNow()}
    />
    <button
      type="button"
      class="folder-strict-toggle"
      class:active={strict}
      title={$t('editor.search.strictTitle')}
      aria-pressed={strict}
      aria-label={$t('editor.search.strict')}
      onclick={toggleStrict}
    >
      ===
    </button>
    {#if query}
      <button
        class="folder-search-clear"
        type="button"
        title={$t('editor.folderSearch.clear')}
        aria-label={$t('editor.folderSearch.clear')}
        onclick={clearQuery}
      >
        <X size={16} />
      </button>
    {/if}
  </div>
  <div class="folder-search-results" aria-live="polite">
    {#if loading}
      <p class="folder-search-empty">{$t('editor.folderSearch.searching')}</p>
    {:else if completed && !results.length}
      <p class="folder-search-empty">{$t('editor.search.none')}</p>
    {:else}
      {#if fileHits.length}
        <div class="folder-search-section">{$t('editor.search.files')}</div>
        {#each fileHits as hit (hit.kind + ':' + hit.path)}
          <button class="folder-search-hit" type="button" title={hit.path} onclick={() => openHit(hit)}>
            <span class="folder-search-hit-name">{basename(hit.path)}</span>
            <span class="folder-search-hit-path">{dirname(hit.path) || '.'}</span>
          </button>
        {/each}
      {/if}
      {#if contentHits.length}
        <div class="folder-search-section">{$t('editor.search.inFiles')}</div>
        {#each contentHits as hit (hit.kind + ':' + hit.path + ':' + (hit.line ?? 0))}
          <button class="folder-search-hit" type="button" title={hit.path} onclick={() => openHit(hit)}>
            <span class="folder-search-hit-name">
              {basename(hit.path)}{#if hit.line}<span class="folder-search-hit-line">:{hit.line}</span>{/if}
            </span>
            <span class="folder-search-hit-path">{dirname(hit.path) || '.'}</span>
            {#if hit.snippet?.length}
              <span class="folder-search-snippet">
                {#each hit.snippet as row (row.line)}
                  <span class="folder-snippet-line" class:match={row.line === hit.line}>
                    <span class="folder-snippet-no">{row.line}</span>
                    <span class="folder-snippet-text">{row.text}</span>
                  </span>
                {/each}
              </span>
            {:else if hit.preview}
              <span class="folder-search-preview">{hit.preview}</span>
            {/if}
          </button>
        {/each}
      {/if}
    {/if}
  </div>
</div>

<style>
  .folder-search {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 0.75rem 0.9rem 0.7rem;
  }

  .folder-search-field {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    box-sizing: border-box;
    width: 100%;
    padding: 0 0.65rem;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--bg);
  }

  .folder-search-field:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .folder-search-field > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .folder-search-field input {
    flex: 1;
    min-width: 0;
    padding: 0.6rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
  }

  .folder-search-field input::-webkit-search-cancel-button {
    display: none;
  }

  .folder-search-clear {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 1.6rem;
    height: 1.6rem;
    padding: 0;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .folder-search-clear:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .folder-strict-toggle {
    flex-shrink: 0;
    margin: 0;
    padding: 0 0.28rem;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
    line-height: 1.4;
    cursor: pointer;
  }

  .folder-strict-toggle:hover,
  .folder-strict-toggle.active {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
  }

  .folder-search-scope {
    margin: 0 0 0.65rem;
    overflow: hidden;
    color: var(--fg-muted);
    font-size: 0.75rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder-search-results {
    flex: 1;
    min-height: 0;
    margin-top: 0.75rem;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .folder-search-hit {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    width: 100%;
    padding: 0.55rem 0.4rem;
    border: none;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .folder-search-hit:hover {
    background: var(--bg-hover);
  }

  .folder-search-section {
    padding: 0.45rem 0.55rem 0.15rem;
    font-size: 0.65rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .folder-search-hit-name {
    font-size: 0.82rem;
    font-weight: 500;
    color: var(--fg);
  }

  .folder-search-hit-line {
    font-weight: 400;
    color: var(--fg-muted);
  }

  .folder-search-hit-path {
    max-width: 100%;
    overflow: hidden;
    color: var(--fg-muted);
    font-size: 0.72rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder-search-preview {
    max-width: 100%;
    overflow: hidden;
    color: var(--fg-muted);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder-search-snippet {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    margin-top: 0.15rem;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.68rem;
    line-height: 1.35;
    color: var(--fg-muted);
  }

  .folder-snippet-line {
    display: flex;
    gap: 0.45rem;
    min-width: 0;
    border-radius: 3px;
  }

  .folder-snippet-line.match {
    background: var(--accent-muted, rgba(127, 127, 127, 0.16));
    color: var(--fg);
  }

  .folder-snippet-no {
    flex-shrink: 0;
    width: 2.2rem;
    text-align: right;
    opacity: 0.75;
  }

  .folder-snippet-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: pre;
  }

  .folder-search-empty {
    display: grid;
    height: 100%;
    margin: 0;
    place-items: center;
    color: var(--fg-muted);
    font-size: 0.8rem;
    text-align: center;
  }
</style>
