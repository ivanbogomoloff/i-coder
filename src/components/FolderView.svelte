<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { ArrowUp, ChevronRight, File, Folder } from 'lucide-svelte';
  import { getWorkspace, treeStore } from '../lib/fs/store';
  import { openFileTab } from '../lib/fs/editor';
  import {
    folderTabId,
    getFolderCursor,
    getFolderScrollTop,
    setFolderCursor,
    setFolderScrollTop,
  } from '../lib/fs/folder-tab';
  import type { FsNode } from '../lib/fs/workspace';
  import { isRasterImagePath, isSvgPath } from '../lib/fs/preview';
  import { createThumbnailLoader, whenInView, type ThumbnailLoader } from '../lib/fs/folder-thumbs';
  import { t, locale, intlLocale } from '../lib/i18n';
  import { ui } from '../lib/stores/app';
  import { reportToastError, type ToastHandler } from '../lib/toast';

  let {
    path,
    onToast,
  }: {
    /** Project-relative folder the tab was opened for. */
    path: string;
    onToast: ToastHandler;
  } = $props();

  // Текущая папка хранится вне компонента: при уходе на файловый таб обозреватель размонтируется.
  let currentPath = $state(untrack(() => getFolderCursor(folderTabId(path))));

  $effect(() => {
    setFolderCursor(folderTabId(path), currentPath);
  });

  let scroller: HTMLElement | undefined;
  /** Прокрутка, которую нужно вернуть после первой загрузки листинга (при возврате на вкладку). */
  let pendingScroll: number | null = untrack(() => {
    const top = getFolderScrollTop(folderTabId(path), currentPath);
    return top > 0 ? top : null;
  });

  $effect(() => {
    if (pendingScroll === null || !scroller || !entries.length) return;
    scroller.scrollTop = pendingScroll;
    pendingScroll = null;
  });

  function onScroll() {
    if (scroller) setFolderScrollTop(folderTabId(path), currentPath, scroller.scrollTop);
  }
  let entries = $state<FsNode[]>([]);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let stats = $state<Record<string, { size: number; mtimeMs: number }>>({});
  /** Miniature object URL per file. `null` means no preview is possible. */
  let thumbs = $state<Record<string, string | null>>({});

  const requestedThumbs = new Set<string>();
  const requestedStats = new Set<string>();

  const thumbLoader: ThumbnailLoader | null = (() => {
    const fs = getWorkspace();
    return fs ? createThumbnailLoader(fs) : null;
  })();

  onDestroy(() => thumbLoader?.dispose());

  const crumbs = $derived.by(() => {
    const parts = currentPath.split('/').filter(Boolean);
    return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
  });

  let loadSeq = 0;

  async function load(dir: string): Promise<void> {
    const seq = ++loadSeq;
    const fs = getWorkspace();
    if (!fs) {
      entries = [];
      error = $t('editor.folder.noProject');
      return;
    }
    loading = true;
    error = null;
    try {
      const list = await fs.listDir(dir);
      if (seq !== loadSeq) return;
      entries = list;
    } catch (e) {
      if (seq !== loadSeq) return;
      entries = [];
      error = e instanceof Error ? e.message : $t('editor.folder.readFailed');
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  // Reload on navigation and whenever the tree changes (includes agent and user file operations).
  $effect(() => {
    const dir = currentPath;
    void $treeStore;
    void load(dir);
  });

  /** Новая папка — новый листинг с самого верха. */
  function navigate(dir: string) {
    pendingScroll = null;
    if (scroller) scroller.scrollTop = 0;
    currentPath = dir;
  }

  function goTo(dir: string) {
    navigate(dir);
  }

  function goUp() {
    const i = currentPath.lastIndexOf('/');
    navigate(i >= 0 ? currentPath.slice(0, i) : '');
  }

  function open(entry: FsNode) {
    if (entry.kind === 'directory') {
      navigate(entry.path);
      return;
    }
    openFileTab(entry.path).catch((e) => reportToastError(onToast, e));
  }

  function previewable(p: string): boolean {
    return isRasterImagePath(p) || isSvgPath(p);
  }

  function ensureThumb(p: string) {
    if (!thumbLoader || !previewable(p) || requestedThumbs.has(p)) return;
    requestedThumbs.add(p);
    void thumbLoader.request(p).then((url) => {
      thumbs[p] = url;
    });
  }

  function ensureStat(p: string) {
    const fs = getWorkspace();
    if (!fs?.fileStat || requestedStats.has(p)) return;
    requestedStats.add(p);
    void fs.fileStat(p)
      .then((s) => {
        stats[p] = s;
      })
      .catch(() => undefined);
  }

  /** Svelte action: runs `cb` once when the element comes near the viewport. */
  function visible(node: HTMLElement, cb: () => void) {
    return { destroy: whenInView(node, cb) };
  }

  function formatSize(n: number): string {
    if (n < 1024) return $t('editor.size.bytes', { n });
    if (n < 1024 ** 2) return $t('editor.size.kb', { n: (n / 1024).toFixed(1) });
    if (n < 1024 ** 3) return $t('editor.size.mb', { n: (n / 1024 ** 2).toFixed(1) });
    return $t('editor.size.gb', { n: (n / 1024 ** 3).toFixed(1) });
  }

  function formatDate(ms: number): string {
    return new Date(ms).toLocaleString(intlLocale($locale), { dateStyle: 'short', timeStyle: 'short' });
  }

  const projectName = $derived(getWorkspace()?.name ?? $t('editor.folder.project'));
</script>

<div class="folder-view" bind:this={scroller} onscroll={onScroll}>
  <nav class="crumbs" aria-label={$t('editor.folder.path')}>
    <button class="crumb" class:current={!currentPath} type="button" onclick={() => goTo('')}>
      {projectName}
    </button>
    {#each crumbs as c (c.path)}
      <ChevronRight size={12} aria-hidden="true" />
      <button
        class="crumb"
        class:current={c.path === currentPath}
        type="button"
        onclick={() => goTo(c.path)}
      >
        {c.name}
      </button>
    {/each}
    <button
      class="up"
      type="button"
      title={$t('editor.folder.up')}
      aria-label={$t('editor.folder.up')}
      disabled={!currentPath}
      onclick={goUp}
    >
      <ArrowUp size={14} />
    </button>
  </nav>

  {#if error}
    <p class="state err">{error}</p>
  {:else if loading && !entries.length}
    <p class="state">{$t('editor.folder.loading')}</p>
  {:else if !entries.length}
    <p class="state">{$t('editor.folder.empty')}</p>
  {:else if $ui.folderViewMode === 'tiles'}
    <ul class="tiles">
      {#each entries as entry (entry.path)}
        <li>
          <button
            class="tile"
            type="button"
            title={entry.path}
            onclick={() => open(entry)}
            use:visible={() => ensureThumb(entry.path)}
          >
            <span class="preview">
              {#if entry.kind === 'directory'}
                <Folder size={40} strokeWidth={1.5} />
              {:else if previewable(entry.path)}
                {#if thumbs[entry.path]}
                  <img src={thumbs[entry.path]} alt="" loading="lazy" />
                {:else if thumbs[entry.path] === null}
                  <File size={36} strokeWidth={1.5} />
                {:else}
                  <span class="skeleton" aria-hidden="true"></span>
                {/if}
              {:else}
                <File size={36} strokeWidth={1.5} />
              {/if}
            </span>
            <span class="label">{entry.name}</span>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <table class="list">
      <thead>
        <tr>
          <th scope="col">{$t('editor.name')}</th>
          <th scope="col" class="num">{$t('editor.folder.size')}</th>
          <th scope="col">{$t('editor.folder.modified')}</th>
        </tr>
      </thead>
      <tbody>
        {#each entries as entry (entry.path)}
          <tr use:visible={() => entry.kind === 'file' && ensureStat(entry.path)}>
            <td>
              <button class="name" type="button" title={entry.path} onclick={() => open(entry)}>
                <span class="icon" aria-hidden="true">
                  {#if entry.kind === 'directory'}
                    <Folder size={15} strokeWidth={2} />
                  {:else}
                    <File size={15} strokeWidth={2} />
                  {/if}
                </span>
                <span class="text">{entry.name}</span>
              </button>
            </td>
            <td class="num">
              {entry.kind === 'file' && stats[entry.path] ? formatSize(stats[entry.path].size) : ''}
            </td>
            <td>
              {entry.kind === 'file' && stats[entry.path] ? formatDate(stats[entry.path].mtimeMs) : ''}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
  .folder-view {
    box-sizing: border-box;
    height: 100%;
    min-height: 0;
    overflow: auto;
    padding: 0.5rem 0.75rem 1rem;
    background: var(--bg);
    color: var(--fg);
  }

  .crumbs {
    position: sticky;
    top: -0.5rem;
    z-index: 1;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.2rem;
    margin: -0.5rem -0.75rem 0.6rem;
    padding: 0.5rem 0.75rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .crumb {
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.1rem 0.3rem;
    font: inherit;
    cursor: pointer;
  }

  .crumb:hover,
  .crumb.current {
    color: var(--fg);
  }

  .crumb:hover {
    background: var(--bg-hover);
  }

  .up {
    display: inline-flex;
    margin-left: auto;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.2rem;
    cursor: pointer;
  }

  .up:hover:not(:disabled) {
    color: var(--fg);
    background: var(--bg-hover);
  }

  .up:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .state {
    margin: 2rem 0;
    text-align: center;
    color: var(--fg-muted);
    font-size: 0.85rem;
  }

  .state.err {
    color: var(--danger, #c33);
  }

  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .tiles > li {
    min-width: 0;
    min-height: 0;
  }

  .tile {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    width: 100%;
    min-width: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: transparent;
    color: var(--fg);
    padding: 0.4rem;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .tile:hover {
    background: var(--bg-hover);
  }

  .preview {
    position: relative;
    display: grid;
    place-items: center;
    width: 100%;
    min-width: 0;
    aspect-ratio: 1 / 1;
    overflow: hidden;
    border-radius: 6px;
    background: var(--bg-hover);
    color: var(--fg-muted);
  }

  /* Картинка вынута из потока: её натуральный размер не растягивает карточку.
     Вписывается в квадрат целиком, длинная сторона ужимается, пропорции сохраняются. */
  .preview img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    min-width: 0;
    min-height: 0;
    object-fit: contain;
  }

  .skeleton {
    width: 100%;
    height: 100%;
    background: linear-gradient(90deg, var(--bg-hover), var(--border), var(--bg-hover));
    opacity: 0.6;
  }

  .label {
    overflow: hidden;
    max-width: 100%;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.75rem;
  }

  .list {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.82rem;
  }

  .list th {
    padding: 0.35rem 0.5rem;
    border-bottom: 1px solid var(--border);
    color: var(--fg-muted);
    font-weight: 600;
    text-align: left;
  }

  .list td {
    padding: 0.2rem 0.5rem;
    border-bottom: 1px solid var(--border);
    color: var(--fg-muted);
    white-space: nowrap;
  }

  .list tbody tr:hover {
    background: var(--bg-hover);
  }

  .list .num {
    width: 6rem;
    text-align: right;
  }

  .name {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    max-width: 100%;
    border: 0;
    background: transparent;
    color: var(--fg);
    padding: 0.15rem 0;
    font: inherit;
    cursor: pointer;
  }

  .name .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name .icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg);
  }
</style>
