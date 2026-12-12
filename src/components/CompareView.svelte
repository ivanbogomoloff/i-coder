<script lang="ts">
  import { Copy, MessageSquarePlus, Send } from 'lucide-svelte';
  import { onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import {
    compareOpen,
    compareReveal,
    compareSnapshot,
    compareStats,
    setCompareOpen,
  } from '../lib/git/compare';
  import { commitDiffs, setCommitDiffOpen } from '../lib/git/commit-diff';
  import { isCompareFileOpen } from '../lib/git/compare-model';
  import { findCompareMatches, type CompareFindHit } from '../lib/git/compare-find';
  import {
    addCompareFindOpener,
    revealCompareMatch,
    setCompareSearchQuery,
    waitForCompareDiffView,
  } from '../lib/git/diff-view';
  import { blobText } from '../lib/git/repo';
  import {
    openReviewDraft,
    placedReviewCards,
    reviewContextMenu,
    reviewLayoutVersion,
    reviewLineCounts,
    reviewState,
  } from '../lib/git/review-threads';
  import { appendMention } from '../lib/stores/composer';
  import CompareFile from './CompareFile.svelte';
  import CompareReviewCard from './CompareReviewCard.svelte';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import LoadStatus from './LoadStatus.svelte';
  import { t } from '../lib/i18n';

  let { oid = null }: { oid?: string | null } = $props();

  let container = $state<HTMLDivElement | null>(null);
  let findOpen = $state(false);
  let query = $state('');
  let findInput = $state<HTMLInputElement | null>(null);
  let hits = $state<CompareFindHit[]>([]);
  let cursor = $state(0);
  let finding = $state(false);
  let findGen = 0;

  const session = $derived(oid ? ($commitDiffs[oid] ?? null) : null);
  const snapshot = $derived(oid ? (session?.snapshot ?? null) : $compareSnapshot);
  const statMap = $derived(oid ? (session?.stats ?? {}) : $compareStats);
  const openMap = $derived(oid ? (session?.open ?? {}) : $compareOpen);
  const revealReq = $derived(oid ? (session?.reveal ?? null) : $compareReveal);
  const hitLabel = $derived(hits.length ? `${cursor + 1}/${hits.length}` : query ? '0/0' : '');
  const reviewMenu = $derived(oid ? null : $reviewContextMenu);
  const reviewMenuItems = $derived.by((): MenuItem[] => {
    const target = reviewMenu;
    if (!target) return [];
    return [
      {
        id: 'create-chat',
        label: $t('shell.review.createChat'),
        icon: MessageSquarePlus,
        onclick: () => {
          target.reveal();
          openReviewDraft({
            path: target.path,
            side: target.side,
            line: target.line,
            endLine: target.endLine,
            lineText: target.lineText,
          });
        },
      },
      {
        id: 'add-chat',
        label: $t('editor.addToChat'),
        icon: Send,
        onclick: () => {
          if (target.selected) {
            appendMention({ path: target.path, startLine: target.line, endLine: target.endLine });
          } else {
            appendMention(target.path);
          }
        },
      },
      {
        id: 'copy',
        label: $t('shell.review.copy'),
        icon: Copy,
        onclick: () => {
          void navigator.clipboard.writeText(target.copyText).catch(() => {});
        },
      },
    ];
  });
  const orphans = $derived.by(() => {
    if (oid || !snapshot || snapshot.loading) return [];
    const files = new Set(snapshot.files.map((file) => file.path));
    return placedReviewCards(files, $reviewLineCounts, $reviewState).orphan;
  });

  $effect(() => {
    if (oid) return;
    const snap = snapshot;
    const version = $reviewLayoutVersion;
    void version;
    if (!snap || snap.loading) return;
    const files = new Set(snap.files.map((file) => file.path));
    for (const card of get(reviewState).cards) {
      if (files.has(card.path)) setCompareOpen(card.path, true);
    }
  });

  function markOpen(path: string, open: boolean) {
    if (oid) setCommitDiffOpen(oid, path, open);
    else setCompareOpen(path, open);
  }

  // Прокрутка к файлу из дерева. Файл уже раскрыт в сессии, здесь только скролл.
  $effect(() => {
    const reveal = revealReq;
    const root = container;
    if (!reveal || !root) return;
    const target = root.querySelector<HTMLElement>(`[data-compare-path="${CSS.escape(reveal.path)}"]`);
    target?.scrollIntoView({ block: 'start' });
  });

  $effect(() => {
    const q = query;
    const open = findOpen;
    const head = snapshot?.headOid ?? '';
    const files = snapshot?.files;
    const root = container;
    if (!open || !q || !files || snapshot?.loading) {
      hits = [];
      cursor = 0;
      finding = false;
      setCompareSearchQuery(root, '');
      return;
    }
    const gen = ++findGen;
    finding = true;
    const stats = oid ? (get(commitDiffs)[oid]?.stats ?? {}) : get(compareStats);
    const list = files.filter((file) => !file.binary && !stats[file.path]?.binary);
    let cancelled = false;
    void (async () => {
      const rows: { path: string; text: string }[] = [];
      for (const file of list) {
        const text = await blobText(head, file.path);
        if (cancelled || gen !== findGen) return;
        if (text.includes('\0')) continue;
        rows.push({ path: file.path, text });
      }
      if (cancelled || gen !== findGen) return;
      const next = findCompareMatches(rows, q);
      hits = next;
      cursor = 0;
      finding = false;
      setCompareSearchQuery(root, q);
      if (next[0]) void revealHit(next[0], gen);
    })();
    return () => {
      cancelled = true;
    };
  });

  // Редактор мог смонтироваться после запроса — подсветка без панели CodeMirror.
  $effect(() => {
    if (!findOpen) return;
    const q = query;
    openMap;
    const root = container;
    queueMicrotask(() => setCompareSearchQuery(root, q));
  });

  function visibleHere(): boolean {
    const root = container;
    if (!root) return false;
    const keep = root.closest('.keep-alive');
    if (keep?.classList.contains('off')) return false;
    const pane = root.closest('.pane');
    if (pane && !pane.classList.contains('focused')) return false;
    return true;
  }

  function openFind(seed: string): boolean {
    if (!visibleHere()) return false;
    findOpen = true;
    if (seed) query = seed;
    void tick().then(() => {
      findInput?.focus();
      findInput?.select();
    });
    return true;
  }

  function closeFind() {
    findOpen = false;
    query = '';
    hits = [];
    cursor = 0;
    finding = false;
    findGen += 1;
    setCompareSearchQuery(container, '');
  }

  function step(delta: number) {
    if (!hits.length) return;
    const next = (cursor + delta + hits.length) % hits.length;
    cursor = next;
    void revealHit(hits[next], findGen);
  }

  async function revealHit(hit: CompareFindHit, gen: number) {
    const root = container;
    if (!root || gen !== findGen) return;
    const file = root.querySelector<HTMLElement>(`[data-compare-path="${CSS.escape(hit.path)}"]`);
    if (hit.kind === 'path') {
      file?.scrollIntoView({ block: 'start' });
      return;
    }
    markOpen(hit.path, true);
    const view = await waitForCompareDiffView(hit.path);
    if (!view || gen !== findGen) return;
    setCompareSearchQuery(root, query);
    revealCompareMatch(hit.path, hit.from, hit.to);
  }

  function onFindKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeFind();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  }

  const stopFind = addCompareFindOpener(openFind);
  onDestroy(() => {
    stopFind();
    setCompareSearchQuery(container, '');
  });
</script>

<div class="compare" class:finding={findOpen} bind:this={container}>
  {#if findOpen}
    <div class="compare-find" onkeydown={onFindKey}>
      <input
        bind:this={findInput}
        bind:value={query}
        type="search"
        placeholder={$t('modules.common.find')}
        aria-label={$t('modules.common.find')}
        autocomplete="off"
        spellcheck="false"
      />
      <button type="button" onclick={() => step(1)} disabled={!hits.length}>{$t('modules.git.findNext')}</button>
      <button type="button" onclick={() => step(-1)} disabled={!hits.length}>{$t('modules.git.findPrev')}</button>
      <span class="count">
        {#if finding}
          <span class="find-pulse" aria-label={$t('modules.common.searching')}></span>
        {:else}
          {hitLabel}
        {/if}
      </span>
      <button type="button" aria-label={$t('modules.git.closeSearch')} onclick={closeFind}>×</button>
    </div>
  {/if}
  {#if !oid && orphans.length}
    <section class="review-orphans">
      <h2>{$t('shell.review.orphans')}</h2>
      {#each orphans as card (card.id)}
        <CompareReviewCard itemId={card.id} />
      {/each}
    </section>
  {/if}
  {#if !snapshot || snapshot.loading}
    <LoadStatus />
  {:else if snapshot.error}
    <p class="status">{snapshot.error}</p>
  {:else if snapshot.files.length === 0}
    <p class="status">{$t('modules.common.noChanges')}</p>
  {:else}
    {#each snapshot.files as file (file.path)}
      {@const stat = statMap[file.path]}
      <div data-compare-path={file.path}>
        <CompareFile
          path={file.path}
          commitOid={oid}
          added={stat?.added ?? 0}
          deleted={stat?.deleted ?? 0}
          binary={stat?.binary ?? false}
          pending={!stat}
          open={isCompareFileOpen(file.path, openMap, snapshot.collapseByDefault, stat)}
          baseOid={snapshot.baseOid}
          headOid={snapshot.headOid}
          review={!oid}
        />
      </div>
    {/each}
  {/if}
  {#if reviewMenu}
    <ContextMenu
      open={true}
      x={reviewMenu.x}
      y={reviewMenu.y}
      items={reviewMenuItems}
      onClose={() => reviewContextMenu.set(null)}
    />
  {/if}
</div>

<style>
  .compare {
    height: 100%;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    background: var(--bg);
  }

  .compare.finding {
    --compare-find-offset: 2.35rem;
  }

  .compare.finding :global(.cm-line),
  .compare.finding [data-compare-path] {
    scroll-margin-top: var(--compare-find-offset);
  }

  .compare-find {
    position: sticky;
    top: 0;
    z-index: 4;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.35rem 0.5rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .compare-find input {
    flex: 1;
    min-width: 0;
    padding: 0.28rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 0.85rem;
  }

  .compare-find input:focus {
    outline: none;
    border-color: var(--accent-hover, var(--accent));
  }

  .compare-find input::-webkit-search-cancel-button {
    display: none;
  }

  .compare-find button {
    padding: 0.22rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .compare-find button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .count {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 2.5rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .find-pulse {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    background: var(--accent);
    animation: find-pulse 1.2s ease-in-out infinite;
  }

  @keyframes find-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.35;
      transform: scale(0.7);
    }
  }

  .status {
    margin: 0;
    padding: 1rem 1.1rem;
    color: var(--fg-muted);
  }

  .review-orphans {
    padding: 0.6rem 0.7rem 0.2rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  .review-orphans h2 {
    margin: 0 0 0.35rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
    font-weight: 600;
  }
</style>
