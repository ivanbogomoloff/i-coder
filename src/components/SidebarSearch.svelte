<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { BookOpen, ChevronDown, ChevronRight, File, Search, Settings, X } from 'lucide-svelte';
  import { t, locale } from '../lib/i18n';
  import { revealEditorLine } from '../lib/editor/reveal';
  import { searchIndexStatus } from '../lib/search/index-control';
  import { usesLiveSearch } from '../lib/search/project-search';
  import { emptyTextSearchResult, textSearchProject } from '../lib/search/text-search';
  import type { TextSearchMatch, TextSearchResult } from '../lib/search/types';

  export type SidebarSearchState = {
    hasResults: boolean;
    allCollapsed: boolean;
    loading: boolean;
  };

  let {
    onOpen,
    onState,
  }: {
    onOpen: (path: string) => void | Promise<void>;
    onState?: (state: SidebarSearchState) => void;
  } = $props();

  let query = $state('');
  let caseSensitive = $state(false);
  let wholeWord = $state(false);
  let regex = $state(false);
  let include = $state('');
  let exclude = $state('');
  let onlyOpenFiles = $state(false);
  let useIgnoreFiles = $state(true);
  let filtersOpen = $state(true);
  let loading = $state(false);
  let result = $state<TextSearchResult>(emptyTextSearchResult());
  let hiddenFiles = $state<string[]>([]);
  let hiddenMatches = $state<string[]>([]);
  let collapsed = $state<string[]>([]);
  let inputEl = $state<HTMLInputElement | null>(null);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let abort: AbortController | null = null;
  let requestId = 0;
  let indexWasRunning = false;

  const visibleFiles = $derived(
    result.files
      .filter((file) => !hiddenFiles.includes(file.path))
      .map((file) => ({
        ...file,
        matches: file.matches.filter((match) => !hiddenMatches.includes(matchKey(file.path, match))),
      }))
      .filter((file) => file.matches.length > 0),
  );
  const shownMatches = $derived(visibleFiles.reduce((sum, file) => sum + file.matches.length, 0));
  const allCollapsed = $derived(
    visibleFiles.length > 0 && visibleFiles.every((file) => collapsed.includes(file.path)),
  );

  const status = $derived.by(() => {
    if (result.error) return '';
    if (loading) return $t('editor.search.loading');
    if (!query.trim()) return '';
    const indexing = $searchIndexStatus.phase === 'running' || $searchIndexStatus.phase === 'paused';
    if (!visibleFiles.length && indexing && useIgnoreFiles && !onlyOpenFiles && !usesLiveSearch()) {
      return $t('editor.search.indexing');
    }
    if (!visibleFiles.length) return $t('editor.search.none');
    const text = $t('editor.search.summary', {
      matches: matchesPhrase(shownMatches),
      files: filesPhrase(visibleFiles.length),
    });
    return result.truncated ? $t('editor.search.summaryTruncated', { text }) : text;
  });

  function matchKey(path: string, match: TextSearchMatch): string {
    return `${path}:${match.line}:${match.column}:${match.endColumn}`;
  }

  function basename(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(i + 1) : path;
  }

  function dirname(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(0, i) : '';
  }

  function countWord(n: number, one: string, few: string, many: string): string {
    if ($locale === 'en') return n === 1 ? one : many;
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }

  function matchesPhrase(n: number): string {
    return `${n} ${countWord(n, $t('editor.search.matches.one'), $t('editor.search.matches.few'), $t('editor.search.matches.many'))}`;
  }

  function filesPhrase(n: number): string {
    if ($locale === 'en') {
      return `${n} ${$t(n === 1 ? 'editor.search.files.in.one' : 'editor.search.files.in.many')}`;
    }
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    const word =
      last === 1 && abs !== 11 ? $t('editor.search.files.in.one') : $t('editor.search.files.in.many');
    return `${n} ${word}`;
  }

  function resetHits() {
    result = emptyTextSearchResult();
    hiddenFiles = [];
    hiddenMatches = [];
    collapsed = [];
  }

  function schedule(immediate = false) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!query.trim()) {
      abort?.abort();
      requestId += 1;
      loading = false;
      resetHits();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, immediate ? 0 : 150);
  }

  async function run() {
    const text = query;
    if (!text.trim()) {
      resetHits();
      loading = false;
      return;
    }
    const id = ++requestId;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    loading = true;
    try {
      const next = await textSearchProject(
        {
          query: text,
          caseSensitive,
          wholeWord,
          regex,
          include,
          exclude,
          onlyOpenFiles,
          useIgnoreFiles,
        },
        controller.signal,
      );
      if (id !== requestId) return;
      result = next;
      hiddenFiles = [];
      hiddenMatches = [];
      collapsed = [];
    } finally {
      if (id === requestId) loading = false;
    }
  }

  function toggleFlag(flag: 'case' | 'word' | 'regex' | 'open' | 'ignore') {
    if (flag === 'case') caseSensitive = !caseSensitive;
    else if (flag === 'word') wholeWord = !wholeWord;
    else if (flag === 'regex') regex = !regex;
    else if (flag === 'open') onlyOpenFiles = !onlyOpenFiles;
    else useIgnoreFiles = !useIgnoreFiles;
    schedule(true);
  }

  function toggleFile(path: string) {
    collapsed = collapsed.includes(path) ? collapsed.filter((item) => item !== path) : [...collapsed, path];
  }

  function hideFile(path: string) {
    if (!hiddenFiles.includes(path)) hiddenFiles = [...hiddenFiles, path];
  }

  function hideMatch(key: string) {
    if (!hiddenMatches.includes(key)) hiddenMatches = [...hiddenMatches, key];
  }

  function openMatch(path: string, match: TextSearchMatch) {
    revealEditorLine(path, match.line, match.line, match.column, match.endColumn);
    void onOpen(path);
  }

  function onQueryKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      schedule(true);
    }
  }

  export async function focus() {
    await tick();
    inputEl?.focus();
    inputEl?.select();
  }

  export function refresh() {
    if (!query.trim()) return;
    schedule(true);
  }

  export function clear() {
    if (timer) clearTimeout(timer);
    timer = null;
    abort?.abort();
    requestId += 1;
    query = '';
    loading = false;
    resetHits();
  }

  export function reset() {
    caseSensitive = false;
    wholeWord = false;
    regex = false;
    include = '';
    exclude = '';
    onlyOpenFiles = false;
    useIgnoreFiles = true;
    filtersOpen = true;
    clear();
  }

  export function toggleCollapseAll() {
    if (!visibleFiles.length) return;
    if (visibleFiles.every((file) => collapsed.includes(file.path))) collapsed = [];
    else collapsed = visibleFiles.map((file) => file.path);
  }

  let reportedState = '';

  $effect(() => {
    const next = `${visibleFiles.length > 0}:${allCollapsed}:${loading}`;
    if (next === reportedState) return;
    reportedState = next;
    onState?.({
      hasResults: visibleFiles.length > 0,
      allCollapsed,
      loading,
    });
  });

  $effect(() => {
    const phase = $searchIndexStatus.phase;
    if (phase === 'running' || phase === 'paused') {
      indexWasRunning = true;
      return;
    }
    if (phase !== 'done' || !indexWasRunning) return;
    indexWasRunning = false;
    untrack(() => {
      if (!query.trim() || onlyOpenFiles || !useIgnoreFiles || usesLiveSearch()) return;
      schedule(true);
    });
  });

  onDestroy(() => {
    if (timer) clearTimeout(timer);
    abort?.abort();
  });
</script>

<div class="sidebar-search">
  <div class="query-box" class:invalid={!!result.error}>
    <Search size={14} aria-hidden="true" />
    <input
      bind:this={inputEl}
      type="search"
      placeholder={$t('editor.search')}
      aria-label={$t('editor.search')}
      autocomplete="off"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      writingsuggestions="false"
      bind:value={query}
      oninput={() => schedule()}
      onkeydown={onQueryKey}
    />
    <div class="query-toggles">
      <button
        type="button"
        class="mode"
        class:active={caseSensitive}
        title={$t('editor.search.matchCase')}
        aria-label={$t('editor.search.matchCase')}
        aria-pressed={caseSensitive}
        onclick={() => toggleFlag('case')}
      >Aa</button>
      <button
        type="button"
        class="mode"
        class:active={wholeWord}
        title={$t('editor.find.wholeWord')}
        aria-label={$t('editor.find.wholeWord')}
        aria-pressed={wholeWord}
        onclick={() => toggleFlag('word')}
      >ab</button>
      <button
        type="button"
        class="mode"
        class:active={regex}
        title={$t('editor.find.regexp')}
        aria-label={$t('editor.find.regexp')}
        aria-pressed={regex}
        onclick={() => toggleFlag('regex')}
      >.*</button>
    </div>
  </div>

  <div class="filters-bar">
    <button
      type="button"
      class="ellipsis"
      title={filtersOpen ? $t('editor.search.hideFileFilters') : $t('editor.search.fileFilters')}
      aria-label={filtersOpen ? $t('editor.search.hideFileFilters') : $t('editor.search.fileFilters')}
      aria-expanded={filtersOpen}
      onclick={() => (filtersOpen = !filtersOpen)}
    >...</button>
  </div>

  {#if filtersOpen}
    <label class="filter-label" for="sidebar-search-include">{$t('editor.search.include')}</label>
    <div class="filter-box">
      <input
        id="sidebar-search-include"
        type="text"
        placeholder="./"
        autocomplete="off"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        writingsuggestions="false"
        bind:value={include}
        oninput={() => schedule()}
        onkeydown={onQueryKey}
      />
      <button
        type="button"
        class="filter-toggle"
        class:active={onlyOpenFiles}
        title={$t('editor.search.openFilesOnly')}
        aria-label={$t('editor.search.openFilesOnly')}
        aria-pressed={onlyOpenFiles}
        onclick={() => toggleFlag('open')}
      >
        <BookOpen size={14} />
      </button>
    </div>

    <label class="filter-label" for="sidebar-search-exclude">{$t('editor.search.exclude')}</label>
    <div class="filter-box">
      <input
        id="sidebar-search-exclude"
        type="text"
        placeholder={$t('editor.search.excludePlaceholder')}
        autocomplete="off"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        writingsuggestions="false"
        bind:value={exclude}
        oninput={() => schedule()}
        onkeydown={onQueryKey}
      />
      <button
        type="button"
        class="filter-toggle"
        class:active={useIgnoreFiles}
        title={$t('editor.search.useIgnore')}
        aria-label={$t('editor.search.useIgnore')}
        aria-pressed={useIgnoreFiles}
        onclick={() => toggleFlag('ignore')}
      >
        <Settings size={14} />
      </button>
    </div>
  {/if}

  {#if result.error}
    <p class="search-error">{result.error}</p>
  {/if}
  {#if status}
    <p class="search-status">{status}</p>
  {/if}

  <div class="search-results">
    {#each visibleFiles as file (file.path)}
      <div class="file-block">
        <div class="file-head">
          <button
            type="button"
            class="file-toggle"
            aria-expanded={!collapsed.includes(file.path)}
            onclick={() => toggleFile(file.path)}
          >
            <span class="chev" aria-hidden="true">
              {#if collapsed.includes(file.path)}
                <ChevronRight size={14} />
              {:else}
                <ChevronDown size={14} />
              {/if}
            </span>
            <File size={14} aria-hidden="true" />
            <span class="file-name">{basename(file.path)}</span>
            {#if dirname(file.path)}
              <span class="file-dir">{dirname(file.path)}</span>
            {/if}
          </button>
          <span class="badge">{file.matches.length > 99 ? '99+' : file.matches.length}</span>
          <button
            type="button"
            class="dismiss"
            title={$t('editor.search.removeFile')}
            aria-label={$t('editor.search.removeFile')}
            onclick={() => hideFile(file.path)}
          >
            <X size={14} />
          </button>
        </div>
        {#if !collapsed.includes(file.path)}
          {#each file.matches as match (matchKey(file.path, match))}
            <div class="match-row">
              <button
                type="button"
                class="match"
                title={`${file.path}:${match.line}`}
                onclick={() => openMatch(file.path, match)}
              >
                <span class="line-text">
                  {match.text.slice(0, match.matchStart)}<mark>{match.text.slice(match.matchStart, match.matchEnd)}</mark>{match.text.slice(match.matchEnd)}
                </span>
              </button>
              <button
                type="button"
                class="dismiss"
                title={$t('editor.search.removeMatch')}
                aria-label={$t('editor.search.removeMatch')}
                onclick={() => hideMatch(matchKey(file.path, match))}
              >
                <X size={14} />
              </button>
            </div>
          {/each}
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .sidebar-search {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 0.35rem 0.45rem 0.45rem;
    gap: 0.35rem;
    overflow: auto;
  }

  .query-box,
  .filter-box {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    padding: 0 0.35rem;
  }

  .query-box {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--bg);
  }

  .query-box:focus-within,
  .filter-box:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .query-box.invalid {
    border-color: var(--danger);
  }

  .query-box > :global(svg),
  .file-toggle > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .query-box input,
  .filter-box input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
    padding: 0.38rem 0;
  }

  .query-box input::-webkit-search-cancel-button {
    display: none;
  }

  .query-toggles,
  .filter-toggle {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 0.1rem;
  }

  .mode,
  .filter-toggle,
  .ellipsis,
  .dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .mode {
    min-width: 1.35rem;
    height: 1.35rem;
    padding: 0 0.2rem;
    border-radius: 4px;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.68rem;
    line-height: 1;
  }

  .filter-toggle {
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border-radius: 4px;
  }

  .mode:hover,
  .filter-toggle:hover,
  .ellipsis:hover,
  .dismiss:hover {
    color: var(--fg);
    background: var(--bg-hover);
  }

  .mode.active,
  .filter-toggle.active {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
  }

  .filters-bar {
    display: flex;
    justify-content: flex-end;
  }

  .ellipsis {
    height: 1.2rem;
    padding: 0 0.25rem;
    border-radius: 4px;
    font-size: 0.85rem;
    letter-spacing: 0.04em;
  }

  .filter-label {
    margin: 0.15rem 0 0;
    color: var(--fg-muted);
    font-size: 0.72rem;
  }

  .search-error,
  .search-status {
    margin: 0;
    color: var(--fg-muted);
    font-size: 0.72rem;
  }

  .search-error {
    color: var(--danger);
  }

  .search-results {
    overflow: visible;
  }

  .file-block {
    margin-bottom: 0.15rem;
  }

  .file-head,
  .match-row {
    display: flex;
    align-items: center;
    min-width: 0;
    border-radius: 6px;
  }

  .file-head:hover,
  .match-row:hover {
    background: var(--bg-hover);
  }

  .file-toggle,
  .match {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
    padding: 0.22rem 0.2rem;
    border: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .match {
    padding-left: 1.7rem;
  }

  .chev {
    display: inline-flex;
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    color: var(--fg-muted);
  }

  .file-name {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 0.78rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-dir {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--fg-muted);
    font-size: 0.68rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    display: inline-grid;
    flex-shrink: 0;
    place-items: center;
    min-width: 1.25rem;
    height: 1.25rem;
    margin-right: 0.2rem;
    padding: 0 0.28rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--btn-fg, #fff);
    font-size: 0.65rem;
    line-height: 1;
  }

  .dismiss {
    display: none;
    flex-shrink: 0;
    width: 1.35rem;
    height: 1.35rem;
    margin-right: 0.15rem;
    padding: 0;
    border-radius: 4px;
  }

  .file-head:hover .badge,
  .match-row:hover .badge {
    display: none;
  }

  .file-head:hover .dismiss,
  .match-row:hover .dismiss,
  .file-head:focus-within .dismiss,
  .match-row:focus-within .dismiss {
    display: inline-flex;
  }

  .line-text {
    min-width: 0;
    overflow: hidden;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
    line-height: 1.35;
    text-overflow: ellipsis;
    white-space: pre;
  }

  .line-text mark {
    padding: 0 0.05rem;
    border-radius: 2px;
    background: var(--accent-muted, rgba(127, 127, 127, 0.28));
    color: var(--fg);
  }
</style>
