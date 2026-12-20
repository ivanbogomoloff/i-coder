<script lang="ts">
  import { Expand, Search, Shrink, Sparkles } from 'lucide-svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { t } from '../lib/i18n';
  import { matchesPhysical } from '../lib/editor/physical-mod';
  import { revealEditorLine } from '../lib/editor/reveal';
  import {
    embeddingChunkCountStore,
    embeddingQueueCountStore,
    searchCodeIndexHits,
  } from '../lib/embedding/service';
  import { embeddingPrefs } from '../lib/embedding/prefs';
  import { recentFiles } from '../lib/fs/recent-files';
  import { embeddingHitsToSearchHits } from '../lib/search/embedding-hits';
  import { searchIndexStatus } from '../lib/search/index-control';
  import { searchProject, searchPrompt } from '../lib/search/project-search';
  import type { SearchHit } from '../lib/search/types';
  import { currentProjectKey } from '../lib/stores/project-history';
  import SearchHitPreview from './SearchHitPreview.svelte';

  type Props = {
    onOpen: (path: string) => void | Promise<void>;
  };

  let { onOpen }: Props = $props();

  let query = $state('');
  let strict = $state(false);
  let semantic = $state(false);
  let lastSearchedQuery = $state('');
  let searchError = $state<string | null>(null);
  let open = $state(false);
  let expanded = $state(false);
  let narrow = $state(false);
  let loading = $state(false);
  let results = $state<SearchHit[]>([]);
  let active = $state(0);
  let previewKey = $state<string | null>(null);
  let inputEl: HTMLInputElement | undefined = $state();
  let rootEl: HTMLDivElement | undefined = $state();

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let reqGen = 0;
  let seenPrompt = 0;
  let indexWasRunning = false;

  const DEBOUNCE_MS = 80;
  const LIMIT = 20;

  const fileHits = $derived(results.filter((r) => r.kind === 'file'));
  const contentHits = $derived(results.filter((r) => r.kind === 'content'));
  const trimmedQuery = $derived(query.trim());
  const semanticPending = $derived(
    semantic && trimmedQuery.length > 0 && trimmedQuery !== lastSearchedQuery && !loading,
  );
  const emptyLabel = $derived.by(() => {
    if (!semantic) return $t('editor.search.none');
    if ($embeddingChunkCountStore === 0 && $embeddingQueueCountStore > 0) return $t('editor.search.embeddingBuilding');
    if ($embeddingChunkCountStore === 0) return $t('editor.search.embeddingEmpty');
    return $t('editor.search.none');
  });

  function basename(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(i + 1) : path;
  }

  function dirname(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(0, i) : '';
  }

  function hitKey(hit: SearchHit): string {
    return hit.id ?? `${hit.path}:${hit.line ?? 0}`;
  }

  function lineLabel(hit: SearchHit): string {
    if (!hit.line) return '';
    if (hit.endLine && hit.endLine !== hit.line) return `:${hit.line}–${hit.endLine}`;
    return `:${hit.line}`;
  }

  function togglePreview(hit: SearchHit, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const key = hitKey(hit);
    previewKey = previewKey === key ? null : key;
  }

  function recentPathsForSearch(): string[] | undefined {
    const key = currentProjectKey();
    if (!key) return undefined;
    const paths: string[] = [];
    for (const file of $recentFiles) {
      if (file.projectKey === key) paths.push(file.path);
    }
    return paths.length ? paths : undefined;
  }

  async function runSearch(q: string, gen: number, word = strict) {
    loading = true;
    try {
      const items = await searchProject(q, LIMIT, undefined, word, false, recentPathsForSearch());
      if (gen !== reqGen) return;
      results = items;
      active = 0;
      previewKey = null;
      open = q.trim().length > 0;
    } catch {
      if (gen !== reqGen) return;
      results = [];
      open = false;
    } finally {
      if (gen === reqGen) loading = false;
    }
  }

  function toggleStrict(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    strict = !strict;
    if (strict) semantic = false;
    searchError = null;
    lastSearchedQuery = '';
    if (debounceTimer) clearTimeout(debounceTimer);
    const q = query;
    if (!q.trim()) return;
    results = [];
    previewKey = null;
    loading = true;
    const gen = ++reqGen;
    void runSearch(q, gen, strict);
  }

  function toggleSemantic(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    semantic = !semantic;
    if (semantic) strict = false;
    searchError = null;
    lastSearchedQuery = '';
    results = [];
    previewKey = null;
    if (debounceTimer) clearTimeout(debounceTimer);
    reqGen += 1;
    const q = query.trim();
    if (!semantic && q) {
      loading = true;
      open = true;
      const gen = ++reqGen;
      void runSearch(query, gen, strict);
    } else {
      loading = false;
      open = q.length > 0;
    }
    inputEl?.focus();
  }

  async function runSemanticSearch() {
    const q = query.trim();
    if (!q || !semantic) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    const gen = ++reqGen;
    loading = true;
    searchError = null;
    results = [];
    previewKey = null;
    open = true;
    try {
      const hits = await searchCodeIndexHits(q, { limit: LIMIT });
      if (gen !== reqGen) return;
      lastSearchedQuery = q;
      results = embeddingHitsToSearchHits(hits);
      active = 0;
    } catch (err) {
      if (gen !== reqGen) return;
      lastSearchedQuery = q;
      results = [];
      searchError = err instanceof Error ? err.message : $t('editor.search.failed');
    } finally {
      if (gen === reqGen) loading = false;
    }
  }

  function onInput() {
    previewKey = null;
    if (debounceTimer) clearTimeout(debounceTimer);
    const q = query;
    if (!q.trim()) {
      reqGen += 1;
      results = [];
      previewKey = null;
      open = false;
      loading = false;
      searchError = null;
      lastSearchedQuery = '';
      return;
    }
    if (semantic) {
      reqGen += 1;
      searchError = null;
      loading = false;
      open = true;
      return;
    }
    const gen = ++reqGen;
    debounceTimer = setTimeout(() => void runSearch(q, gen, strict), DEBOUNCE_MS);
  }

  async function selectHit(hit: SearchHit) {
    reqGen += 1;
    open = false;
    expanded = false;
    previewKey = null;
    query = '';
    results = [];
    lastSearchedQuery = '';
    searchError = null;
    if (hit.line) revealEditorLine(hit.path, hit.line);
    await onOpen(hit.path);
  }

  function onKeydown(e: KeyboardEvent) {
    const list = results;
    if (e.key === 'Escape') {
      e.preventDefault();
      open = false;
      if (narrow) expanded = false;
      inputEl?.blur();
      return;
    }
    if (semantic && trimmedQuery && trimmedQuery !== lastSearchedQuery) {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!loading) void runSemanticSearch();
      }
      return;
    }
    if (semantic && e.key === 'Enter' && searchError) {
      e.preventDefault();
      if (!loading) void runSemanticSearch();
      return;
    }
    if (!open || !list.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      active = (active + 1) % list.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active - 1 + list.length) % list.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = list[active];
      if (hit) void selectHit(hit);
    }
  }

  async function focusSearch() {
    expanded = true;
    await tick();
    inputEl?.focus();
    inputEl?.select();
    if (query.trim()) open = true;
  }

  function onGlobalKey(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && matchesPhysical(e, 'KeyP')) {
      e.preventDefault();
      void focusSearch();
    }
  }

  function onDocPointer(e: PointerEvent) {
    if (!rootEl) return;
    if (e.target instanceof Node && rootEl.contains(e.target)) return;
    if (open) open = false;
    if (expanded) expanded = false;
  }

  // A query typed while vendor is still being read would otherwise stay empty.
  $effect(() => {
    const phase = $searchIndexStatus.phase;
    if (phase === 'running' || phase === 'paused') {
      indexWasRunning = true;
      return;
    }
    if (phase !== 'done' || !indexWasRunning) return;
    indexWasRunning = false;
    untrack(() => {
      if (!open || semantic) return;
      const q = query.trim();
      if (!q) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      const gen = ++reqGen;
      void runSearch(q, gen, strict);
    });
  });

  $effect(() => {
    const prompt = $searchPrompt;
    if (!prompt || prompt.token === seenPrompt) return;
    seenPrompt = prompt.token;
    const q = prompt.query;
    const word = Boolean(prompt.strict);
    query = q;
    strict = word;
    semantic = false;
    lastSearchedQuery = '';
    searchError = null;
    expanded = true;
    open = true;
    results = [];
    previewKey = null;
    loading = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    const gen = ++reqGen;
    void (async () => {
      await tick();
      inputEl?.focus();
      inputEl?.select();
      await runSearch(q, gen, word);
    })();
  });

  onMount(() => {
    const media = window.matchMedia('(max-width: 960px)');
    const syncNarrow = () => {
      narrow = media.matches;
      if (!media.matches) expanded = false;
    };
    syncNarrow();
    media.addEventListener('change', syncNarrow);
    window.addEventListener('keydown', onGlobalKey);
    document.addEventListener('pointerdown', onDocPointer);
    return () => media.removeEventListener('change', syncNarrow);
  });

  onDestroy(() => {
    window.removeEventListener('keydown', onGlobalKey);
    document.removeEventListener('pointerdown', onDocPointer);
    if (debounceTimer) clearTimeout(debounceTimer);
  });

  $effect(() => {
    if ($embeddingPrefs.embedding === 'yes') return;
    if (!semantic) return;
    semantic = false;
    untrack(() => {
      searchError = null;
      lastSearchedQuery = '';
      const q = query.trim();
      if (!q) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      const gen = ++reqGen;
      loading = true;
      void runSearch(query, gen, strict);
    });
  });
</script>

<div class="project-search" class:expanded bind:this={rootEl}>
  <button
    type="button"
    class="search-toggle"
    aria-label={$t('editor.search.inProject')}
    onclick={() => void focusSearch()}
  >
    <Search size={14} />
  </button>
  <label class="search-field">
    <Search size={14} class="search-icon" aria-hidden="true" />
    <input
      bind:this={inputEl}
      type="search"
      placeholder={semantic ? $t('editor.search.semanticPlaceholder') : $t('editor.search.inProjectPlaceholder')}
      autocomplete="off"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      writingsuggestions="false"
      aria-autocomplete="list"
      aria-controls="project-search-list"
      bind:value={query}
      oninput={onInput}
      onkeydown={onKeydown}
      onfocus={() => {
        if (semantic && query.trim()) open = true;
        else if (query.trim() && results.length) open = true;
      }}
    />
    {#if $embeddingPrefs.embedding === 'yes'}
      <button
        type="button"
        class="strict-toggle"
        class:active={semantic}
        title={$t('editor.search.semantic')}
        aria-pressed={semantic}
        aria-label={$t('editor.search.semantic')}
        onclick={toggleSemantic}
      >
        <Sparkles size={14} />
      </button>
    {/if}
    <button
      type="button"
      class="strict-toggle"
      class:active={strict}
      title={$t('editor.search.strictTitle')}
      aria-pressed={strict}
      aria-label={$t('editor.search.strict')}
      onclick={toggleStrict}
    >
      ===
    </button>
  </label>

  {#if open}
    <div class="dropdown" id="project-search-list" role="listbox">
      {#if semanticPending}
        <button type="button" class="hit start-search" onclick={() => void runSemanticSearch()}>
          <Sparkles size={14} />
          <span class="hit-name">{$t('editor.search.start')}</span>
          <span class="hit-path">Enter</span>
        </button>
      {:else if loading && !results.length}
        <div class="empty">{semantic ? $t('editor.search.embeddingRunning') : $t('editor.search.loading')}</div>
      {:else if searchError}
        <button type="button" class="hit start-search" onclick={() => void runSemanticSearch()}>
          <Sparkles size={14} />
          <span class="hit-name">{$t('editor.search.start')}</span>
          <span class="hit-path">Enter</span>
        </button>
        <div class="empty error">{searchError}</div>
      {:else if !results.length}
        <div class="empty">{emptyLabel}</div>
      {:else}
        {#if fileHits.length}
          <div class="section-label">{$t('editor.search.files')}</div>
          {#each fileHits as hit (hit.path + ':file')}
            {@const idx = results.indexOf(hit)}
            <button
              type="button"
              class="hit"
              class:active={idx === active}
              role="option"
              aria-selected={idx === active}
              onmouseenter={() => (active = idx)}
              onclick={() => void selectHit(hit)}
            >
              <span class="hit-name">{basename(hit.path)}</span>
              <span class="hit-path">{dirname(hit.path) || '.'}</span>
            </button>
          {/each}
        {/if}
        {#if contentHits.length}
          <div class="section-label">{semantic ? $t('editor.search.byMeaning') : $t('editor.search.inFiles')}</div>
          {#each contentHits as hit (hit.id ?? hit.path + ':' + (hit.line ?? 0))}
            {@const idx = results.indexOf(hit)}
            {@const key = hitKey(hit)}
            {@const opened = previewKey === key}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <div
              class="hit content"
              class:active={idx === active}
              class:previewing={opened}
              role="option"
              tabindex="-1"
              aria-selected={idx === active}
              onmouseenter={() => (active = idx)}
              onclick={() => void selectHit(hit)}
              onkeydown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                void selectHit(hit);
              }}
            >
              <span class="hit-name">
                {basename(hit.path)}{#if hit.line}<span class="hit-line">{lineLabel(hit)}</span>{/if}
              </span>
              <button
                type="button"
                class="hit-expand"
                aria-expanded={opened}
                aria-label={opened ? $t('editor.search.collapseFile') : $t('editor.search.expandFile')}
                title={opened ? $t('editor.search.collapse') : $t('editor.search.expand')}
                onclick={(e) => togglePreview(hit, e)}
              >
                {#if opened}
                  <Shrink size={14} />
                {:else}
                  <Expand size={14} />
                {/if}
              </button>
              <span class="hit-path">{dirname(hit.path) || '.'}</span>
              {#if opened}
                <SearchHitPreview path={hit.path} line={hit.line ?? 1} />
              {:else if hit.snippet?.length}
                <span class="hit-snippet">
                  {#each hit.snippet as row (row.line)}
                    <span class="snippet-line" class:match={row.line === hit.line}>
                      <span class="snippet-no">{row.line}</span>
                      <span class="snippet-text">{row.text}</span>
                    </span>
                  {/each}
                </span>
              {:else if hit.preview}
                <span class="hit-preview">{hit.preview}</span>
              {/if}
            </div>
          {/each}
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .project-search {
    position: relative;
    flex-shrink: 0;
    width: min(280px, 32vw);
    margin-left: auto;
  }

  .search-field {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    height: 30px;
    padding: 0 0.55rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--fg-muted);
  }

  .search-field:focus-within {
    border-color: var(--accent-hover, var(--accent));
    color: var(--fg);
  }

  .search-field :global(.search-icon) {
    flex-shrink: 0;
    opacity: 0.7;
  }

  .search-field input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    outline: none;
    font: inherit;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .search-field input::placeholder {
    color: var(--fg-muted);
  }

  .search-field input::-webkit-search-cancel-button {
    cursor: pointer;
  }

  .strict-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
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

  .strict-toggle:hover,
  .strict-toggle.active {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
  }

  .dropdown {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    left: auto;
    z-index: 80;
    width: min(720px, calc(100vw - 1.5rem));
    max-height: min(78vh, 860px);
    overflow: auto;
    padding: 0.35rem 0;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg-elevated);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  }

  .section-label {
    padding: 0.35rem 0.75rem 0.2rem;
    font-size: 0.65rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .hit {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.1rem;
    width: 100%;
    margin: 0;
    padding: 0.4rem 0.75rem;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .hit.content {
    padding-right: 2.1rem;
  }

  .hit.start-search {
    flex-direction: row;
    align-items: center;
    gap: 0.45rem;
  }

  .hit.start-search .hit-name {
    flex: 1;
  }

  .hit-expand {
    position: absolute;
    top: 0.35rem;
    right: 0.4rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
  }

  .hit.content:hover .hit-expand,
  .hit.content.active .hit-expand,
  .hit.content.previewing .hit-expand {
    opacity: 1;
    pointer-events: auto;
  }

  .hit-expand:hover {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
  }

  @media (hover: none) {
    .hit-expand {
      opacity: 1;
      pointer-events: auto;
    }
  }

  .hit.active,
  .hit:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.12));
  }

  .hit-name {
    font-size: 0.8rem;
    font-weight: 500;
    color: var(--fg);
  }

  .hit-line {
    font-weight: 400;
    color: var(--fg-muted);
  }

  .hit-path {
    font-size: 0.7rem;
    color: var(--fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }

  .hit-preview {
    font-size: var(--editor-font-size, 13.5px);
    font-family: var(--editor-font, var(--font-mono));
    color: var(--fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
    opacity: 0.9;
  }

  .hit-snippet {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    margin-top: 0.2rem;
    overflow-x: auto;
    font-family: var(--editor-font, var(--font-mono));
    font-size: var(--editor-font-size, 13.5px);
    line-height: 1.45;
    color: var(--fg-muted);
  }

  .snippet-line {
    display: flex;
    gap: 0.45rem;
    min-width: max-content;
    border-radius: 3px;
  }

  .snippet-line.match {
    background: var(--accent-muted, rgba(127, 127, 127, 0.16));
    color: var(--fg);
  }

  .snippet-no {
    flex-shrink: 0;
    width: 3.25em;
    text-align: right;
    opacity: 0.75;
  }

  .snippet-text {
    white-space: pre;
  }

  .empty {
    padding: 0.75rem;
    font-size: 0.8rem;
    color: var(--fg-muted);
    text-align: center;
  }

  .empty.error {
    color: var(--danger, #c44);
  }

  .search-toggle {
    display: none;
  }

  @media (max-width: 960px) {
    .project-search {
      width: auto;
      margin-left: 0;
    }

    .search-field {
      display: none;
    }

    .search-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      color: var(--fg-muted);
      cursor: pointer;
    }

    .search-toggle:hover {
      color: var(--fg);
    }

    .project-search.expanded {
      position: absolute;
      inset: 0;
      z-index: 6;
      width: auto;
      margin: 0;
      display: flex;
      align-items: stretch;
      background: var(--bg-elevated);
    }

    .project-search.expanded .search-field {
      display: flex;
      flex: 1;
      width: 100%;
      height: auto;
      border: 0;
      border-radius: 0;
      background: var(--bg-elevated);
    }

    .project-search.expanded .search-toggle {
      display: none;
    }

    .project-search.expanded .dropdown {
      left: 0;
      right: 0;
      width: auto;
    }
  }
</style>
