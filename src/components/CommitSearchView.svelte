<script lang="ts">
  import { openCommitCompare } from '../lib/git/compare';
  import { searchCommits, type GitLogEntry } from '../lib/git/repo';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { t, locale, intlLocale } from '../lib/i18n';

  let { active = false, onToast }: { active?: boolean; onToast: ToastHandler } = $props();

  const page = 50;

  let query = $state('');
  let depth = $state(page);
  let entries = $state<GitLogEntry[]>([]);
  let loading = $state(false);
  let request = 0;
  let inputEl = $state<HTMLInputElement | null>(null);

  function subject(message: string): string {
    return message.split('\n')[0]?.trim() || $t('modules.common.noMessage');
  }

  function shortHash(oid: string): string {
    return oid.slice(0, 7);
  }

  function formatDate(date: Date): string {
    return date.toLocaleString(intlLocale($locale), { dateStyle: 'medium', timeStyle: 'short' });
  }

  async function load(text: string, nextDepth: number) {
    const token = ++request;
    loading = true;
    try {
      const rows = await searchCommits(text, nextDepth);
      if (token !== request) return;
      entries = rows;
      depth = nextDepth;
    } catch (error) {
      if (token !== request) return;
      entries = [];
      reportToastError(onToast, error);
    } finally {
      if (token === request) loading = false;
    }
  }

  $effect(() => {
    if (!active) return;
    const el = inputEl;
    queueMicrotask(() => el?.focus());
  });

  $effect(() => {
    const text = query;
    loading = true;
    const handle = setTimeout(() => {
      void load(text, page);
    }, 200);
    return () => clearTimeout(handle);
  });

  function pick(entry: GitLogEntry) {
    openCommitCompare(entry);
  }
</script>

<div class="commit-search">
  <input
    bind:this={inputEl}
    class="query"
    type="search"
    placeholder={$t('modules.git.commitQuery')}
    bind:value={query}
    aria-label={$t('modules.git.commitMessage')}
    spellcheck="false"
    autocorrect="off"
    autocapitalize="off"
    autocomplete="off"
    writingsuggestions="false"
  />
  <div class="results">
    {#if loading && entries.length === 0}
      <p class="hint">{$t('modules.common.loading')}</p>
    {:else if entries.length === 0}
      <p class="hint">{$t('modules.common.nothingFound')}</p>
    {:else}
      <ul class="list">
        {#each entries as entry (entry.oid)}
          <li>
            <button class="row" type="button" onclick={() => pick(entry)}>
              <span class="hash">{shortHash(entry.oid)}</span>
              <span class="author" title={entry.author}>{entry.author}</span>
              <span class="date">{formatDate(entry.date)}</span>
              <span class="subject" title={entry.message}>{subject(entry.message)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
  <div class="more">
    <button type="button" disabled={loading || entries.length === 0} onclick={() => void load(query, depth + page)}>
      {$t(loading ? 'modules.common.loading' : 'modules.common.more')}
    </button>
  </div>
</div>

<style>
  .commit-search {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 0.75rem 0.9rem 0.7rem;
  }

  .query {
    width: 100%;
    margin-bottom: 0.75rem;
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }

  .results {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .hint {
    margin: 0;
    color: var(--fg-muted);
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .row {
    display: grid;
    grid-template-columns: 5.2rem minmax(6rem, 9rem) 11rem minmax(0, 1fr);
    gap: 0.6rem;
    width: 100%;
    padding: 0.4rem 0.2rem;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .row:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.08));
  }

  .hash {
    font-family: var(--font-mono, ui-monospace, monospace);
    color: var(--accent, var(--fg));
  }

  .author,
  .date,
  .subject {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .author,
  .date {
    color: var(--fg-muted);
  }

  .more {
    margin-top: 0.6rem;
  }

  .more button {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 8px;
    padding: 0.25rem 0.7rem;
    cursor: pointer;
  }

  .more button:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
