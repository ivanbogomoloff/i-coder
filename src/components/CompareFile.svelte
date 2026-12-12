<script lang="ts">
  import { ChevronDown, ChevronRight, Copy, Crosshair, File } from 'lucide-svelte';
  import { openCompareFileAtDiff } from '../lib/git/compare-open';
  import { compareFileDiffMention } from '../lib/git/chat-focus';
  import { revealCommitDiffInTree, setCommitDiffOpen } from '../lib/git/commit-diff';
  import { revealInCompareTree, setCompareOpen } from '../lib/git/compare';
  import { mountDiffView } from '../lib/git/diff-view';
  import { blobText } from '../lib/git/repo';
  import { reportReviewLines, reviewState } from '../lib/git/review-threads';
  import { appendMention } from '../lib/stores/composer';
  import { ui } from '../lib/stores/app';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import { t } from '../lib/i18n';

  let {
    path,
    commitOid = null,
    added,
    deleted,
    binary,
    pending,
    open,
    baseOid,
    headOid,
    review = false,
  }: {
    path: string;
    /** Снимок коммита. Пусто — общее сравнение веток. */
    commitOid?: string | null;
    added: number;
    deleted: number;
    binary: boolean;
    /** ± ещё считаются в фоне. */
    pending: boolean;
    /** Раскрыт ли файл. Решает CompareView по умолчанию и по выбору пользователя. */
    open: boolean;
    baseOid: string;
    headOid: string;
    /** Замечания на строках. Только общая вкладка «Сравнение». */
    review?: boolean;
  } = $props();

  let before = $state('');
  let after = $state('');
  let loading = $state(false);
  let loadError = $state('');
  let host = $state<HTMLDivElement | null>(null);
  let copied = $state(false);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);

  function openMenu(event: MouseEvent) {
    // Внутри кода — системное меню «Копировать», не наше «Добавить в чат».
    if ((event.target as Element | null)?.closest?.('.cm-editor')) return;
    event.preventDefault();
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  const menuItems = $derived.by((): MenuItem[] => [
    {
      id: 'add-chat',
      label: $t('modules.common.addToChat'),
      onclick: () => {
        appendMention(compareFileDiffMention(path, baseOid, headOid));
        menuOpen = false;
      },
    },
  ]);

  function toggle() {
    if (commitOid) setCommitDiffOpen(commitOid, path, !open);
    else setCompareOpen(path, !open);
  }

  async function copyPath(event: MouseEvent) {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(path);
      copied = true;
      window.setTimeout(() => {
        copied = false;
      }, 1200);
    } catch {
      copied = false;
    }
  }

  async function openPath(event: MouseEvent) {
    event.stopPropagation();
    try {
      await openCompareFileAtDiff(path, baseOid, headOid);
    } catch {
      /* файла может не быть в рабочей копии */
    }
  }

  function revealPath(event: MouseEvent) {
    event.stopPropagation();
    if (commitOid) revealCommitDiffInTree(commitOid, path);
    else revealInCompareTree(path);
  }

  // Текст грузится только для раскрытого файла. Повторно blob берётся из кеша репозитория.
  $effect(() => {
    if (!open || binary) return;
    const base = baseOid;
    const head = headOid;
    const file = path;
    let cancelled = false;
    loading = true;
    loadError = '';
    void Promise.all([base ? blobText(base, file) : Promise.resolve(''), blobText(head, file)])
      .then(([left, right]) => {
        if (cancelled) return;
        if (left.includes('\0') || right.includes('\0')) {
          loadError = $t('modules.common.binaryFile');
          before = '';
          after = '';
        } else {
          before = left;
          after = right;
        }
        loading = false;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        loadError = error instanceof Error ? error.message : String(error);
        loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  // $derived по примитиву: эффект перезапускается только при смене режима/темы,
  // а не при любом ui.update (клик по панели создаёт новый объект ui и пересоздавал diff).
  const mode = $derived($ui.diffViewMode);
  const theme = $derived($ui.editorTheme);
  const reviewCount = $derived(
    review ? $reviewState.cards.filter((card) => card.path === path).length : 0,
  );

  function lineCount(text: string): number {
    return text.split('\n').length;
  }

  $effect(() => {
    if (!review) return;
    if (!open || binary) {
      reportReviewLines(path, 'old', binary ? 0 : null);
      reportReviewLines(path, 'new', binary ? 0 : null);
      return () => {
        reportReviewLines(path, 'old', null);
        reportReviewLines(path, 'new', null);
      };
    }
    if (loading) return;
    if (loadError) {
      reportReviewLines(path, 'old', 0);
      reportReviewLines(path, 'new', 0);
      return;
    }
    reportReviewLines(path, 'old', lineCount(before));
    reportReviewLines(path, 'new', lineCount(after));
    return () => {
      reportReviewLines(path, 'old', null);
      reportReviewLines(path, 'new', null);
    };
  });

  $effect(() => {
    const parent = host;
    const allowReview = review;
    if (!parent || !open || loading || loadError) return;
    return mountDiffView(parent, { path, before, after, mode, theme, review: allowReview });
  });
</script>

<section class="file" oncontextmenucapture={openMenu}>
  <ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />
  <div class="head">
    <button class="toggle" type="button" onclick={toggle} aria-expanded={open}>
      {#if open}
        <ChevronDown size={14} />
      {:else}
        <ChevronRight size={14} />
      {/if}
      <span class="path" title={path}>{path}</span>
      {#if reviewCount}
        <span class="review-count">{reviewCount}</span>
      {/if}
    </button>
    <button class="icon" type="button" title={copied ? $t('modules.git.pathCopied') : $t('modules.git.copyPath')} aria-label={$t('modules.git.copyPath')} onclick={copyPath}>
      <Copy size={14} />
    </button>
    <button class="icon" type="button" title={$t('modules.git.openFile')} aria-label={$t('modules.git.openFile')} onclick={openPath}>
      <File size={14} />
    </button>
    <button
      class="icon"
      type="button"
      title={$t('modules.git.showInTree')}
      aria-label={$t('modules.git.showInTree')}
      onclick={revealPath}
    >
      <Crosshair size={14} />
    </button>
    {#if binary}
      <span class="binary">{$t('modules.git.binaryShort')}</span>
    {:else if pending}
      <span class="binary" title={$t('modules.git.countingLines')}>…</span>
    {:else}
      <span class="counts">
        {#if added}<span class="add">+{added}</span>{/if}
        {#if deleted}<span class="del">−{deleted}</span>{/if}
      </span>
    {/if}
  </div>
  {#if open}
    {#if binary}
      <p class="note">{$t('modules.common.binaryFile')}</p>
    {:else if loading}
      <p class="note">{$t('modules.common.loading')}</p>
    {:else if loadError}
      <p class="note">{loadError}</p>
    {:else}
      <div class="merge" class:side={$ui.diffViewMode === 'side-by-side'} bind:this={host}></div>
    {/if}
  {/if}
</section>

<style>
  .file {
    border-bottom: 1px solid var(--border);
  }

  .head {
    position: sticky;
    top: var(--compare-find-offset, 0px);
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 0.15rem;
    width: 100%;
    padding: 0.25rem 0.45rem 0.25rem 0.35rem;
    background: var(--bg-elevated);
    color: var(--fg);
  }

  .toggle {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex: 1;
    min-width: 0;
    padding: 0.2rem 0.35rem;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 1.6rem;
    height: 1.6rem;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .icon:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.12));
    color: var(--fg);
  }

  .review-count {
    flex-shrink: 0;
    min-width: 1rem;
    padding: 0 0.28rem;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 0.68rem;
    line-height: 1.2rem;
    text-align: center;
  }

  .path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.78rem;
  }

  .counts {
    display: inline-flex;
    gap: 0.35rem;
    flex-shrink: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.75rem;
  }

  .add {
    color: var(--success);
  }

  .del {
    color: var(--danger);
  }

  .binary,
  .note {
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .note {
    margin: 0;
    padding: 0.55rem 0.9rem 0.7rem;
  }

  .merge {
    min-height: 4rem;
    user-select: text;
    -webkit-user-select: text;
  }

  .merge :global(.cm-mergeView) {
    min-height: 4rem;
    height: auto !important;
    overflow: visible !important;
  }

  .merge :global(.cm-mergeViewEditors) {
    min-width: 0;
    align-items: stretch;
  }

  .merge :global(.cm-mergeViewEditor) {
    min-width: 0;
    flex: 1 1 0;
    overflow: hidden;
  }

  /* Высота по контенту: вертикальный скролл только у таба сравнения. */
  .merge :global(.cm-editor),
  .merge :global(.cm-scroller) {
    height: auto !important;
  }

  .merge :global(.cm-scroller) {
    overflow-x: auto;
    overflow-y: hidden;
  }

  .merge.side :global(.cm-merge-a .cm-changedText),
  .merge.side :global(.cm-merge-b .cm-changedText),
  .merge.side :global(.cm-deletedChunk .cm-deletedText) {
    background: none !important;
  }

  /* Встроенный режим: без зелёного подчёркивания добавленного текста. */
  .merge:not(.side) :global(.cm-merge-b .cm-changedText) {
    background: none !important;
  }
</style>
