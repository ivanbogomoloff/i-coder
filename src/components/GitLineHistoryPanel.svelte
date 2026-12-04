<script lang="ts">
  import { X } from 'lucide-svelte';
  import { openCommitDiff } from '../lib/git/diff-tab';
  import { logLine, type GitLogEntry } from '../lib/git/repo';
  import { isDesktop } from '../lib/platform/detect';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import LoadStatus from './LoadStatus.svelte';
  import { t, locale, intlLocale } from '../lib/i18n';

  let {
    path,
    line,
    onClose,
    onToast,
  }: {
    path: string;
    line: number;
    onClose: () => void;
    onToast: ToastHandler;
  } = $props();

  const page = isDesktop() ? 30 : 15;

  let depth = $state(page);
  let entries = $state<GitLogEntry[]>([]);
  let origin = $state<GitLogEntry | null>(null);
  let loading = $state(true);
  let hasMore = $state(false);
  let request = 0;

  const shown = $derived(entries.filter((entry) => entry.oid !== origin?.oid));

  function shortHash(oid: string): string {
    return oid.slice(0, 7);
  }

  function formatDate(date: Date): string {
    return date.toLocaleString(intlLocale($locale), { dateStyle: 'medium', timeStyle: 'short' });
  }

  function subject(message: string): string {
    const first = message.split('\n')[0] ?? '';
    return first || $t('modules.common.noMessage');
  }

  async function load(file: string, fileLine: number, nextDepth: number) {
    const token = ++request;
    loading = true;
    try {
      const result = await logLine(file, fileLine, nextDepth);
      if (token !== request) return;
      entries = result.entries;
      origin = result.origin;
      depth = nextDepth;
      hasMore = result.entries.length >= nextDepth;
    } catch (e) {
      if (token !== request) return;
      entries = [];
      origin = null;
      hasMore = false;
      reportToastError(onToast, e);
    } finally {
      if (token === request) loading = false;
    }
  }

  $effect.pre(() => {
    void path;
    void line;
    request += 1;
    loading = true;
    entries = [];
    origin = null;
    hasMore = false;
  });

  $effect(() => {
    void load(path, line, page);
  });

  async function openCommit(entry: GitLogEntry) {
    try {
      await openCommitDiff(path, entry.oid, entry.parent, entry.message);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }
</script>

{#snippet commitRow(entry: GitLogEntry)}
  <button
    class="hash"
    type="button"
    title={$t('modules.common.openDiff')}
    aria-label={$t('modules.common.openDiffHash', { hash: shortHash(entry.oid) })}
    onclick={() => void openCommit(entry)}
  >
    {shortHash(entry.oid)}
  </button>
  <span class="author" title={entry.author}>{entry.author}</span>
  <span class="date">{formatDate(entry.date)}</span>
  <span class="subject" title={entry.message}>{subject(entry.message)}</span>
{/snippet}

<section class="history" aria-label={$t('modules.git.lineHistory')}>
  <header class="history-head">
    <span class="history-title">{$t('modules.git.lineHistory')}</span>
    <span class="history-path" title="{path}:{line}">{path}:{line}</span>
    <button class="history-close" type="button" aria-label={$t('modules.common.closeHistory')} onclick={onClose}>
      <X size={14} />
    </button>
  </header>
  {#if loading && entries.length === 0 && !origin}
    <LoadStatus />
  {:else if shown.length === 0 && !origin}
    <p class="history-empty">{$t('modules.git.noLineCommits')}</p>
  {:else if shown.length > 0}
    <ul class="history-list">
      {#each shown as entry (entry.oid)}
        <li class="history-row">
          {@render commitRow(entry)}
        </li>
      {/each}
    </ul>
  {/if}
  {#if loading && (entries.length > 0 || origin)}
    <LoadStatus compact />
  {/if}
  {#if hasMore}
    <footer class="history-more">
      <button type="button" disabled={loading} onclick={() => void load(path, line, depth + page)}>
        {$t(loading ? 'modules.common.loading' : 'modules.common.more')}
      </button>
    </footer>
  {/if}
  {#if origin}
    <div class="origin">
      <p class="origin-label">{$t('modules.git.lineAdded')}</p>
      <div class="history-row">
        {@render commitRow(origin)}
      </div>
    </div>
  {/if}
</section>

<style>
  .history {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-elevated);
  }

  .history-head {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.35rem 0.6rem;
    border-bottom: 1px solid var(--border);
  }

  .history-title {
    font-size: 0.8rem;
    font-weight: 600;
    flex: 0 0 auto;
  }

  .history-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg-muted);
    font-size: 0.78rem;
  }

  .history-close {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    border-radius: 6px;
    padding: 0.15rem;
  }

  .history-close:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .history-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .history-empty {
    margin: 0.8rem;
    color: var(--fg-muted);
    font-size: 0.85rem;
  }

  .history-row {
    width: 100%;
    display: grid;
    grid-template-columns: 5.2rem minmax(6rem, 10rem) 11rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: center;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    text-align: left;
    padding: 0.4rem 0.7rem;
    font-size: 0.8rem;
  }

  .hash {
    font-family: var(--font-mono);
    color: var(--accent);
    border: 0;
    background: transparent;
    padding: 0;
    text-align: left;
    cursor: pointer;
  }

  .hash:hover {
    text-decoration: underline;
  }

  .author,
  .date,
  .subject {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .author,
  .date {
    color: var(--fg-muted);
  }

  .origin {
    flex: 0 0 auto;
    margin-top: auto;
    border-top: 1px solid var(--border);
    background: var(--bg);
  }

  .origin-label {
    margin: 0;
    padding: 0.35rem 0.7rem 0;
    font-size: 0.72rem;
    color: var(--fg-muted);
  }

  .origin .history-row {
    border-bottom: 0;
  }

  .history-more {
    padding: 0.4rem 0.7rem;
    border-top: 1px solid var(--border);
  }

  .history-more button {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 6px;
    padding: 0.25rem 0.6rem;
    font-size: 0.8rem;
  }

  .history-more button:hover:not(:disabled) {
    background: var(--bg-hover);
  }
</style>
