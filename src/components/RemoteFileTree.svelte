<script lang="ts">
  import { ChevronDown, ChevronRight, File, Folder } from 'lucide-svelte';
  import type { FsNode } from '../lib/fs/workspace';
  import { sshConnections } from '../lib/ssh/connections';
  import {
    ensureRemoteTreeBranch,
    openRemoteTree,
    refreshRemoteTree,
    refreshRemoteTreeDir,
    remoteTreeBusy,
    remoteTreeError,
    remoteTreeExpanded,
    remoteTreeStore,
    sshActiveConnectionId,
  } from '../lib/ssh/tree';
  import { remoteFsFor } from '../lib/ssh/remote-fs';
  import { remoteTabId } from '../lib/ssh/tab';
  import { joinRelPath, parentRelPath } from '../lib/ssh/paths';
  import { openFileTab, openFiles, saveEditorFile } from '../lib/fs/editor';
  import { t, tr } from '../lib/i18n';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import Dialog from './Dialog.svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';

  let {
    onToast,
  }: {
    onToast: ToastHandler;
  } = $props();

  let selected = $state<string | null>(null);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTarget = $state<FsNode | null>(null);
  let promptOpen = $state(false);
  let promptKind = $state<'new-file' | 'new-folder' | 'rename'>('new-file');
  let promptValue = $state('');
  let promptParent = $state('');
  let promptFrom = $state('');
  let deleteTarget = $state<FsNode | null>(null);

  const nodes = $derived($remoteTreeStore);

  function isDirOpen(node: FsNode): boolean {
    return $remoteTreeExpanded[node.path] === true;
  }

  async function toggle(node: FsNode) {
    const willExpand = !isDirOpen(node);
    remoteTreeExpanded.update((cur) => ({ ...cur, [node.path]: willExpand }));
    if (willExpand && node.children == null) {
      try {
        await ensureRemoteTreeBranch(node.path);
      } catch (e) {
        reportToastError(onToast, e);
      }
    }
  }

  async function onPick(id: string) {
    selected = null;
    if (!id) {
      sshActiveConnectionId.set(null);
      remoteTreeStore.set([]);
      return;
    }
    try {
      await openRemoteTree(id);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function openMenu(event: MouseEvent, node: FsNode | null) {
    event.preventDefault();
    event.stopPropagation();
    menuTarget = node;
    selected = node?.path ?? null;
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  function parentForCreate(): string {
    if (!menuTarget) return '';
    return menuTarget.kind === 'directory' ? menuTarget.path : parentRelPath(menuTarget.path);
  }

  function startPrompt(kind: 'new-file' | 'new-folder' | 'rename') {
    promptKind = kind;
    promptParent = kind === 'rename' ? parentRelPath(menuTarget?.path ?? '') : parentForCreate();
    promptFrom = menuTarget?.path ?? '';
    promptValue = kind === 'rename' ? (menuTarget?.name ?? '') : '';
    promptOpen = true;
    menuOpen = false;
  }

  async function submitPrompt() {
    const name = promptValue.trim();
    if (!name || !$sshActiveConnectionId) return;
    const fs = remoteFsFor($sshActiveConnectionId);
    try {
      if (promptKind === 'new-file') {
        const path = joinRelPath(promptParent, name);
        await fs.createFile(path, '');
        await refreshRemoteTreeDir(promptParent);
        await openFileTab(remoteTabId($sshActiveConnectionId, path));
      } else if (promptKind === 'new-folder') {
        const path = joinRelPath(promptParent, name);
        await fs.createDirectory(path);
        remoteTreeExpanded.update((cur) => ({ ...cur, [path]: true }));
        await refreshRemoteTreeDir(promptParent);
      } else if (promptFrom) {
        const dest = joinRelPath(promptParent, name);
        await fs.moveEntry(promptFrom, dest);
        await refreshRemoteTreeDir(promptParent);
      }
      promptOpen = false;
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function confirmDelete() {
    const target = deleteTarget;
    deleteTarget = null;
    if (!target || !$sshActiveConnectionId) return;
    try {
      await remoteFsFor($sshActiveConnectionId).deleteEntry(target.path, { recursive: true });
      await refreshRemoteTreeDir(parentRelPath(target.path));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [
      { id: 'new-file', label: $t('modules.ssh.newFile'), onclick: () => startPrompt('new-file') },
      { id: 'new-folder', label: $t('modules.ssh.newFolder'), onclick: () => startPrompt('new-folder') },
    ];
    if (menuTarget) {
      items.push(
        { id: 'rename', label: $t('editor.rename'), onclick: () => startPrompt('rename') },
        {
          id: 'save',
          label: $t('editor.save'),
          disabled: menuTarget.kind !== 'file' || !$sshActiveConnectionId,
          onclick: () => {
            if (menuTarget && $sshActiveConnectionId) {
              void saveEditorFile(remoteTabId($sshActiveConnectionId, menuTarget.path));
            }
            menuOpen = false;
          },
        },
        {
          id: 'delete',
          label: $t('editor.delete'),
          danger: true,
          onclick: () => {
            deleteTarget = menuTarget;
            menuOpen = false;
          },
        },
      );
    }
    items.push({
      id: 'reload',
      label: $t('editor.tree.reload'),
      onclick: () => {
        menuOpen = false;
        void refreshRemoteTree().catch((e) => reportToastError(onToast, e));
      },
    });
    return items;
  });
</script>

<div class="remote-tree">
  <label class="picker">
    <span>{$t('modules.ssh.pickConnection')}</span>
    <select
      value={$sshActiveConnectionId ?? ''}
      onchange={(e) => void onPick((e.currentTarget as HTMLSelectElement).value)}
    >
      <option value="">{$t('modules.ssh.pickConnection')}</option>
      {#each $sshConnections as conn (conn.id)}
        <option value={conn.id}>{conn.name}</option>
      {/each}
    </select>
  </label>

  {#if $remoteTreeBusy}
    <p class="hint">{$t('modules.ssh.loading')}</p>
  {:else if $remoteTreeError}
    <p class="error">{$remoteTreeError}</p>
  {:else if !$sshActiveConnectionId}
    <p class="hint">{$t('modules.ssh.emptyTree')}</p>
  {:else}
    <div class="tree-body" role="tree" tabindex="-1" oncontextmenu={(e) => openMenu(e, null)}>
      {#snippet tree(items: FsNode[], depth = 0)}
        <ul class="tree" style:--d={depth}>
          {#each items as node (node.path)}
            <li>
              {#if node.kind === 'directory'}
                <button
                  class="row"
                  class:selected={selected === node.path}
                  type="button"
                  onclick={() => {
                    selected = node.path;
                    void toggle(node);
                  }}
                  oncontextmenu={(e) => openMenu(e, node)}
                >
                  <span class="chev">
                    {#if isDirOpen(node)}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
                  </span>
                  <Folder size={14} />
                  <span class="name">{node.name}</span>
                </button>
                {#if isDirOpen(node) && node.children}
                  {@render tree(node.children, depth + 1)}
                {/if}
              {:else}
                <button
                  class="row"
                  class:selected={selected === node.path}
                  class:changed-human={$openFiles.some((f) => f.path === remoteTabId($sshActiveConnectionId ?? '', node.path) && f.dirty)}
                  type="button"
                  onclick={() => {
                    selected = node.path;
                    if ($sshActiveConnectionId) void openFileTab(remoteTabId($sshActiveConnectionId, node.path));
                  }}
                  oncontextmenu={(e) => openMenu(e, node)}
                >
                  <span class="chev"></span>
                  <File size={14} />
                  <span class="name">{node.name}</span>
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      {/snippet}
      {@render tree(nodes)}
    </div>
  {/if}
</div>

<ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />

<Dialog open={promptOpen} title={promptKind === 'rename' ? $t('editor.rename') : promptKind === 'new-folder' ? $t('modules.ssh.newFolder') : $t('modules.ssh.newFile')} onClose={() => (promptOpen = false)}>
  <label class="field">
    <span>{$t('editor.name')}</span>
    <input bind:value={promptValue} spellcheck="false" autocomplete="off" />
  </label>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (promptOpen = false)}>{$t('editor.cancel')}</button>
    <button class="btn" type="button" onclick={() => void submitPrompt()}>{$t('editor.ok')}</button>
  </div>
</Dialog>

<Dialog open={deleteTarget != null} title={$t('editor.delete')} onClose={() => (deleteTarget = null)}>
  <p>{$t('modules.ssh.deleteConfirm', { name: deleteTarget?.name ?? '' })}</p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (deleteTarget = null)}>{$t('editor.cancel')}</button>
    <button class="btn btn-danger" type="button" onclick={() => void confirmDelete()}>{$t('editor.delete')}</button>
  </div>
</Dialog>

<style>
  .remote-tree { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .picker { display: flex; flex-direction: column; gap: 0.25rem; padding: 0.45rem 0.55rem; font-size: 0.75rem; color: var(--fg-muted); }
  .picker select { width: 100%; }
  .hint, .error { padding: 0.4rem 0.7rem; font-size: 0.8rem; }
  .hint { color: var(--fg-muted); }
  .error { color: var(--danger); }
  .tree-body { flex: 1; overflow: auto; }
  .tree, .tree li { min-width: 0; }
  .tree { list-style: none; margin: 0; padding: 0; }
  .row { width: 100%; min-width: 0; display: flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--fg); padding: 0.28rem 8px 0.28rem calc(8px + var(--d, 0) * 18px); text-align: left; border-radius: 6px; }
  .row:hover { background: var(--bg-hover); }
  .row.selected { background: var(--accent-muted); outline: 1px solid var(--accent-hover, var(--accent)); outline-offset: -1px; }
  .row.changed-human .name { color: var(--warning); }
  .chev { width: 14px; min-width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dialog-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
</style>
