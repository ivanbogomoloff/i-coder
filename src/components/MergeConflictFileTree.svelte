<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { ChevronDown, ChevronRight, File, Folder } from 'lucide-svelte';
  import { openFileTab } from '../lib/fs/editor';
  import { buildCompareTree, filterCompareTreeByName, type CompareTreeNode } from '../lib/git/compare-model';
  import {
    acceptAllFileConflicts,
    conflictCounts,
    conflictFiles,
    conflictScanning,
  } from '../lib/git/merge/conflict-store';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import TreeNameFilter from './TreeNameFilter.svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { t } from '../lib/i18n';

  let {
    onToast,
    onNameFilterOpen,
  }: { onToast: ToastHandler; onNameFilterOpen?: (open: boolean) => void } = $props();

  /** Дерево только файлов, где были маркеры при скане. Счётчики живые. */
  const tree = $derived(buildCompareTree($conflictFiles));
  let filterOpen = $state(false);
  let filterQuery = $state('');
  let filterInputEl = $state<HTMLInputElement | null>(null);
  const filtering = $derived(filterQuery.trim().length > 0);
  const visibleTree = $derived(filterCompareTreeByName(tree, filterQuery));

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

  function treeHasPath(nodes: CompareTreeNode[], path: string): boolean {
    for (const node of nodes) {
      if (node.path === path) return true;
      if (node.kind === 'directory' && treeHasPath(node.children, path)) return true;
    }
    return false;
  }

  /** Показать файл в дереве. false, если его нет среди конфликтов. */
  export function revealPath(path: string): boolean {
    if (!treeHasPath(tree, path)) return false;
    const next = { ...collapsed };
    for (const dir of ancestorDirs(path)) delete next[dir];
    collapsed = next;
    highlighted = path;
    void tick().then(() => {
      root
        ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)
        ?.scrollIntoView({ block: 'center' });
    });
    return true;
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

  function openPath(path: string) {
    openFileTab(path).catch((error: unknown) => reportToastError(onToast, error));
  }

  function acceptSide(path: string, action: 'current' | 'incoming') {
    closeMenu();
    void acceptAllFileConflicts(path, action).catch((error: unknown) => reportToastError(onToast, error));
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const path = menuPath;
    if (!path) return [];
    const unresolved = ($conflictCounts[path] ?? 0) > 0;
    const items: MenuItem[] = [];
    if (unresolved) {
      items.push(
        {
          id: 'accept-current',
          label: $t('modules.git.acceptCurrent'),
          onclick: () => acceptSide(path, 'current'),
        },
        {
          id: 'accept-incoming',
          label: $t('modules.git.acceptIncoming'),
          onclick: () => acceptSide(path, 'incoming'),
        },
        { kind: 'sep', id: 'sep-open' },
      );
    }
    items.push({
      id: 'open-tab',
      label: $t('modules.common.openInTab'),
      onclick: () => {
        closeMenu();
        openPath(path);
      },
    });
    return items;
  });
</script>

<div class="wrap" role="tree" aria-label={$t('modules.git.conflictFiles')} bind:this={root}>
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
            {@const count = $conflictCounts[node.path] ?? 0}
            <button
              class="row"
              class:resolved={count === 0}
              class:highlighted={highlighted === node.path}
              type="button"
              style:--d={depth}
              data-path={node.path}
              title={node.path}
              onclick={() => openPath(node.path)}
              oncontextmenu={(e) => openMenu(e, node.path)}
            >
              <span class="chev"></span>
              <span class="icon" aria-hidden="true"><File size={15} strokeWidth={2} /></span>
              <span class="name">{node.name}</span>
              {#if count > 0}
                <span class="count" title={$t('modules.git.conflictCount', { count })}>{count}</span>
              {:else}
                <span class="done" title={$t('modules.git.conflictsResolved')} aria-label={$t('modules.git.conflictsResolved')}>✅</span>
              {/if}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/snippet}

  {#if $conflictScanning && tree.length === 0}
    <p class="empty">{$t('modules.git.scanningConflicts')}</p>
  {:else if tree.length === 0}
    <p class="empty">{$t('modules.git.noConflictsFound')}</p>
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

  .row.resolved .name {
    color: var(--fg-muted);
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

  .count {
    flex-shrink: 0;
    min-width: 1.3rem;
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--warning);
    color: var(--btn-fg, #fff);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
    line-height: 1.15rem;
    text-align: center;
  }

  .done {
    flex-shrink: 0;
    font-size: 0.8rem;
    line-height: 1;
  }
</style>
