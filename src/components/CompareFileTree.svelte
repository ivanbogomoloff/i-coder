<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { ChevronDown, ChevronRight, File, Folder } from 'lucide-svelte';
  import { openCompareFileAtDiff } from '../lib/git/compare-open';
  import { buildCompareTree, filterCompareTreeByName, type CompareTreeNode } from '../lib/git/compare-model';
  import { commitDiffs, revealCommitDiffFile } from '../lib/git/commit-diff';
  import {
    compareSnapshot,
    compareStats,
    compareTreeReveal,
    revealCompareFile,
  } from '../lib/git/compare';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import TreeNameFilter from './TreeNameFilter.svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { t } from '../lib/i18n';

  let {
    oid = null,
    onToast,
    onNameFilterOpen,
  }: { oid?: string | null; onToast: ToastHandler; onNameFilterOpen?: (open: boolean) => void } =
    $props();

  const session = $derived(oid ? ($commitDiffs[oid] ?? null) : null);
  const snapshot = $derived(oid ? (session?.snapshot ?? null) : $compareSnapshot);
  const stats = $derived(oid ? (session?.stats ?? {}) : $compareStats);
  const treeReveal = $derived(oid ? (session?.treeReveal ?? null) : $compareTreeReveal);

  /** Дерево только изменённых файлов. Это отдельный режим, не обычный проводник. */
  const tree = $derived(buildCompareTree((snapshot?.files ?? []).map((file) => file.path)));
  let filterOpen = $state(false);
  let filterQuery = $state('');
  let filterInputEl = $state<HTMLInputElement | null>(null);
  const filtering = $derived(filterQuery.trim().length > 0);
  const visibleTree = $derived(filterCompareTreeByName(tree, filterQuery));

  /** Свёрнутые папки. По умолчанию все раскрыты. */
  let collapsed = $state<Record<string, boolean>>({});
  /** Файл, показанный через прицел. Подсвечивается в дереве. */
  let highlighted = $state<string | null>(null);
  let root = $state<HTMLDivElement | null>(null);

  let menuPath = $state<string | null>(null);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);

  function toggleDir(path: string) {
    collapsed = { ...collapsed, [path]: !collapsed[path] };
  }

  export async function toggleNameFilter() {
    if (filterOpen) {
      closeNameFilter();
      return;
    }
    filterOpen = true;
    onNameFilterOpen?.(true);
    await tick();
    filterInputEl?.focus();
  }

  export function closeNameFilter() {
    if (!filterOpen && !filterQuery) return;
    filterQuery = '';
    filterOpen = false;
    onNameFilterOpen?.(false);
  }

  onDestroy(() => onNameFilterOpen?.(false));

  /** Папки-предки пути: src/a/b.ts → ['src', 'src/a']. */
  function ancestorDirs(path: string): string[] {
    const parts = path.split('/').filter(Boolean);
    const out: string[] = [];
    let acc = '';
    for (const part of parts.slice(0, -1)) {
      acc = acc ? `${acc}/${part}` : part;
      out.push(acc);
    }
    return out;
  }

  /** Свернуть все папки. Вызывается из панели файлов. */
  export function collapseAll() {
    const next: Record<string, boolean> = {};
    const walk = (nodes: CompareTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind !== 'directory') continue;
        next[node.path] = true;
        walk(node.children);
      }
    };
    walk(tree);
    collapsed = next;
  }

  // Прицел из заголовка файла: раскрыть предков, прокрутить и подсветить строку.
  $effect(() => {
    const reveal = treeReveal;
    if (!reveal) return;
    const parents = ancestorDirs(reveal.path);
    const current = untrack(() => collapsed);
    if (parents.some((dir) => current[dir])) {
      const next = { ...current };
      for (const dir of parents) delete next[dir];
      collapsed = next;
    }
    highlighted = reveal.path;
    void tick().then(() => {
      root
        ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(reveal.path)}"]`)
        ?.scrollIntoView({ block: 'center' });
    });
  });

  function openMenu(event: MouseEvent, path: string) {
    event.preventDefault();
    menuPath = path;
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  function closeMenu() {
    menuOpen = false;
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const path = menuPath;
    if (!path) return [];
    return [
      {
        id: 'open-tab',
        label: $t('modules.common.openInTab'),
        onclick: () => {
          closeMenu();
          const snap = snapshot;
          openCompareFileAtDiff(path, snap?.baseOid ?? '', snap?.headOid ?? '').catch((error: unknown) =>
            reportToastError(onToast, error),
          );
        },
      },
    ];
  });
</script>

<div class="wrap" role="tree" aria-label={$t('modules.git.changedFiles')} bind:this={root}>
  {#if filterOpen}
    <TreeNameFilter bind:value={filterQuery} bind:input={filterInputEl} />
  {/if}
  {#snippet nodes(list: CompareTreeNode[], depth: number)}
    <ul class="tree">
      {#each list as node (node.path)}
        <li>
          {#if node.kind === 'directory'}
            <button
              class="row"
              type="button"
              style:--d={depth}
              data-path={node.path}
              onclick={() => toggleDir(node.path)}
            >
              <span class="chev">
                {#if !filtering && collapsed[node.path]}
                  <ChevronRight size={14} />
                {:else}
                  <ChevronDown size={14} />
                {/if}
              </span>
              <span class="icon" aria-hidden="true"><Folder size={15} strokeWidth={2} /></span>
              <span class="name">{node.name}</span>
            </button>
            {#if filtering || !collapsed[node.path]}
              {@render nodes(node.children, depth + 1)}
            {/if}
          {:else}
            {@const stat = stats[node.path]}
            <button
              class="row"
              class:highlighted={highlighted === node.path}
              type="button"
              style:--d={depth}
              data-path={node.path}
              title={node.path}
              onclick={() => {
                highlighted = node.path;
                if (oid) revealCommitDiffFile(oid, node.path);
                else revealCompareFile(node.path);
              }}
              oncontextmenu={(e) => openMenu(e, node.path)}
            >
              <span class="chev"></span>
              <span class="icon" aria-hidden="true"><File size={15} strokeWidth={2} /></span>
              <span class="name">{node.name}</span>
              {#if stat && (stat.added || stat.deleted)}
                <span class="stat">
                  {#if stat.added}<span class="add">+{stat.added}</span>{/if}
                  {#if stat.deleted}<span class="del">−{stat.deleted}</span>{/if}
                </span>
              {/if}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/snippet}

  {#if tree.length === 0}
    <p class="empty">{$t('modules.common.noChanges')}</p>
  {:else if visibleTree.length === 0}
    <p class="empty">{$t('modules.common.nothingFound')}</p>
  {:else}
    {@render nodes(visibleTree, 0)}
  {/if}
</div>

<ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={closeMenu} />

<style>
  .wrap {
    padding: 0.25rem 0;
    font-size: 0.85rem;
  }

  .empty {
    margin: 0;
    padding: 0.75rem 0.9rem;
    color: var(--fg-muted);
  }

  .tree {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .row {
    width: 100%;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    border: 0;
    background: transparent;
    color: var(--fg);
    padding: 0.28rem 8px 0.28rem calc(8px + var(--d, 0) * 18px);
    text-align: left;
    border-radius: 6px;
    cursor: pointer;
  }

  .row:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.12));
  }

  .row.highlighted {
    background: var(--accent-muted);
    color: var(--fg);
  }

  .chev,
  .icon {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .chev {
    width: 14px;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .stat {
    display: inline-flex;
    gap: 0.3rem;
    flex-shrink: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
  }

  .add {
    color: var(--success);
  }

  .del {
    color: var(--danger);
  }
</style>
