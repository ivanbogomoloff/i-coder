<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { Copy, File, Folder, ChevronRight, ChevronDown, Filter, GitBranch, Pencil, Play, Search, Send, X } from 'lucide-svelte';
  import type { FsNode } from '../lib/fs/workspace';
  import { isDesktop } from '../lib/platform/detect';
  import {
    createFsDirectory,
    createFsFile,
    deleteFsEntry,
    fsClipboard,
    pasteClipboard,
    renameFsEntry,
    setClipboard,
    targetDirForNode,
  } from '../lib/fs/clipboard';
  import {
    changedPathsStore,
    ensureTreeBranch,
    findTreeNode,
    fsStore,
    getWorkspace,
    refreshTreeSubtree,
    treeExpandedStore,
    treeRevealStore,
    treeStore,
  } from '../lib/fs/store';
  import { filterTreeByName, filterTreeByPaths } from '../lib/fs/tree-filter';
  import {
    getActiveFilePath,
    openFileTab,
    openFiles,
    openFolderTab,
    openFolderSearchTab,
    openFromSystemClipboard,
    openHtmlPreviewTab,
    openMediaTab,
    saveEditorFile,
    setSaveNamePrompt,
  } from '../lib/fs/editor';
  import { hasGitStore, openGitHistory, revertFile, stagedPathsStore } from '../lib/git/repo';
  import { openWorktreeDiff } from '../lib/git/diff-tab';
  import { pickNewFileExtension } from '../lib/fs/new-file-name';
  import { importLocalFiles } from '../lib/fs/import-file';
  import { resolveSaveAsPath } from '../lib/fs/paste-tab';
  import {
    externalPreviewKind,
    openHtmlPreview,
    toAbsolutePath,
    workspaceRootOf,
  } from '../lib/fs/preview';
  import { t } from '../lib/i18n';
  import { ui } from '../lib/stores/app';
  import { appendMention } from '../lib/stores/composer';
  import { revealEditorLine } from '../lib/editor/reveal';
  import {
    coveringSearchExclude,
    isSearchExcluded,
    searchExcludePaths,
    setSearchExcluded,
  } from '../lib/search/exclude-prefs';
  import { removeProjectSearchPath, reindexProjectSearch } from '../lib/search/project-search';
  import { pathHasSearchNoise } from '../lib/llm/gitignore';
  import { currentProjectKey } from '../lib/stores/project-history';
  import {
    automationPrefs,
    requestAutomationRun,
    scriptsForPath,
    type AutomationScript,
  } from '../lib/automation/prefs';
  import Dialog from './Dialog.svelte';
  import ContextMenu, { type MenuItem, type MenuLeaf } from './ContextMenu.svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { connectionUploadLeaves } from '../lib/ssh/menu';

  let {
    nodes,
    changedOnly = false,
    onOpen,
    onConfirm,
    onToast,
    onNameFilterOpen,
  }: {
    nodes: FsNode[];
    changedOnly?: boolean;
    onOpen: (path: string) => void;
    onConfirm: (msg: string) => Promise<boolean>;
    onToast: ToastHandler;
    onNameFilterOpen?: (open: boolean) => void;
  } = $props();

  const changedSet = $derived.by(() => {
    const paths = new Set($changedPathsStore);
    for (const file of $openFiles) {
      if (file.dirty) paths.add(file.path);
    }
    return paths;
  });
  let filterOpen = $state(false);
  let filterQuery = $state('');
  let filterInputEl = $state<HTMLInputElement | null>(null);

  const visibleNodes = $derived.by(() => {
    const base = changedOnly ? filterTreeByPaths(nodes, changedSet) : nodes;
    return filterTreeByName(base, filterQuery);
  });

  export async function toggleNameFilter() {
    if (filterOpen) {
      filterQuery = '';
      filterOpen = false;
      onNameFilterOpen?.(false);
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

  function clearNameFilter() {
    filterQuery = '';
    filterInputEl?.focus();
  }

  onDestroy(() => onNameFilterOpen?.(false));

  function changeSource(path: string): 'human' | 'ai' | null {
    if ($openFiles.some((f) => f.path === path && f.dirty)) return 'human';
    if ($changedPathsStore.has(path)) return 'ai';
    return null;
  }

  let highlighted = $state<string | null>(null);
  const activePath = $derived(getActiveFilePath($ui));
  let selectedPath = $state<string | null>(null);
  let wrapEl = $state<HTMLDivElement | null>(null);
  let menuTarget = $state<FsNode | null>(null);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let deleting = $state(false);

  type PromptKind = 'new-file' | 'new-folder' | 'rename' | 'save-as';
  let promptOpen = $state(false);
  let promptKind = $state<PromptKind>('new-file');
  let promptValue = $state('');
  let promptParent = $state('');
  let promptFrom = $state('');
  let promptEntryKind = $state<'file' | 'directory' | null>(null);
  let promptInputEl = $state<HTMLInputElement | null>(null);
  let promptUserInteracted = $state(false);
  let promptResolver: ((path: string | null) => void) | null = null;
  let promptTitleOverride = $state<string | null>(null);

  let importParent = $state('');
  let fileInputEl = $state<HTMLInputElement | null>(null);

  /** Открыта, если развернута и её дети загружены: иначе стрелка расходится с содержимым. */
  function isDirOpen(node: FsNode): boolean {
    return !!$treeExpandedStore[node.path] && node.children !== undefined;
  }

  function toggle(node: FsNode) {
    const willExpand = !isDirOpen(node);
    treeExpandedStore.update((cur) => ({ ...cur, [node.path]: willExpand }));
    if (willExpand) void ensureTreeBranch(node.path);
  }

  function selectNode(node: FsNode) {
    selectedPath = node.path;
  }

  function selectedNode(): FsNode | null {
    if (!selectedPath) return null;
    return findListedNode(visibleNodes, selectedPath);
  }

  function restoreSelectedRowFocus() {
    if (!selectedPath || promptOpen) return;
    const path = selectedPath;
    queueMicrotask(() => {
      const el = wrapEl?.querySelector(`[data-path="${CSS.escape(path)}"]`);
      if (el instanceof HTMLElement) el.focus();
    });
  }

  function closeMenu() {
    const wasOpen = menuOpen;
    menuOpen = false;
    if (wasOpen && !promptOpen) restoreSelectedRowFocus();
  }

  function openMenu(e: MouseEvent, node: FsNode | null) {
    e.preventDefault();
    e.stopPropagation();
    if (node) selectNode(node);
    menuTarget = node;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
  }

  function isMacPlatform(): boolean {
    return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  }

  function isTreeDeleteKey(e: KeyboardEvent): boolean {
    if (e.repeat || e.isComposing || e.altKey || e.shiftKey) return false;
    if (e.key === 'Delete' && !e.metaKey && !e.ctrlKey) return true;
    if (!isMacPlatform() || e.key !== 'Backspace' || e.ctrlKey) return false;
    return true;
  }

  function isTreeVisible(): boolean {
    let el: HTMLElement | null = wrapEl;
    while (el) {
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      el = el.parentElement;
    }
    return true;
  }

  function onTreeKeydown(e: KeyboardEvent) {
    if (!isTreeDeleteKey(e)) return;
    if (promptOpen || menuOpen || deleting) return;
    if (!isTreeVisible()) return;
    const target = e.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) {
      return;
    }
    const node = selectedNode();
    if (!node) return;
    e.preventDefault();
    e.stopPropagation();
    void onDelete(node);
  }

  /** Конец выделения при переименовании/создании файла: имя без последнего расширения. */
  function promptSelectionEnd(name: string): number {
    const isFile =
      promptKind === 'rename'
        ? promptEntryKind === 'file'
        : promptKind === 'new-file' || promptKind === 'save-as';
    if (!isFile) return name.length;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? dot : name.length;
  }

  function applyPromptSelection(force = false) {
    if (!promptInputEl) return;
    if (promptUserInteracted && !force) return;
    const name = promptInputEl.value;
    if (promptKind === 'new-file' && name.startsWith('.') && name.indexOf('.', 1) === -1) {
      promptInputEl.setSelectionRange(0, 0);
      return;
    }
    const end = promptSelectionEnd(name);
    if (end > 0 && end < name.length) {
      promptInputEl.setSelectionRange(0, end);
    } else {
      promptInputEl.select();
    }
  }

  function settlePrompt(path: string | null) {
    const resolve = promptResolver;
    promptResolver = null;
    resolve?.(path);
  }

  function closePrompt() {
    promptOpen = false;
    settlePrompt(null);
  }

  $effect(() => {
    if (!promptOpen || !promptInputEl) return;

    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      applyPromptSelection();
    };

    // focus-trap и handleFocus из Melt-UI вызывают node.select() асинхронно при активации диалога.
    // Переопределяем выделение пачкой таймеров.
    // Чтение promptUserInteracted нельзя подписывать на эффект: иначе keydown/click
    // сбрасывают флаг и заново выделяют имя, и каждый символ затирает предыдущий.
    untrack(() => {
      promptUserInteracted = false;
      run();
    });
    queueMicrotask(run);
    const r1 = requestAnimationFrame(run);
    const r2 = requestAnimationFrame(() => requestAnimationFrame(run));
    const t1 = setTimeout(run, 15);
    const t2 = setTimeout(run, 60);
    const t3 = setTimeout(run, 150);

    return () => {
      cancelled = true;
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  });

  function findListedNode(list: FsNode[], path: string): FsNode | null {
    for (const n of list) {
      if (n.path === path) return n;
      if (n.children) {
        const found = findListedNode(n.children, path);
        if (found) return found;
      }
    }
    return null;
  }

  async function directoryEntries(dir: string): Promise<FsNode[]> {
    if (!dir) return nodes;
    const node = findListedNode(nodes, dir);
    if (node?.children !== undefined) return node.children;
    const fs = getWorkspace();
    if (!fs) return [];
    try {
      return await fs.listDir(dir);
    } catch {
      return [];
    }
  }

  async function defaultNewFileValue(dir: string): Promise<string> {
    const entries = await directoryEntries(dir);
    const names = entries.filter((n) => n.kind === 'file').map((n) => n.name);
    const state = get(ui);
    const tabs = [...state.openTabs, ...(state.split?.tabs ?? [])];
    const active =
      state.focusedPane === 'split' && state.split ? state.split.active : state.activeTab;
    const ext = pickNewFileExtension(names, tabs, active);
    return `.${ext}`;
  }

  async function openPrompt(kind: PromptKind, parent?: string) {
    settlePrompt(null);
    promptTitleOverride = null;
    promptKind = kind;
    promptUserInteracted = false;
    if (kind === 'rename' && menuTarget) {
      promptFrom = menuTarget.path;
      promptValue = menuTarget.name;
      promptParent = '';
      promptEntryKind = menuTarget.kind;
    } else {
      promptParent = parent ?? targetDirForNode(menuTarget);
      promptFrom = '';
      promptEntryKind = kind === 'new-file' ? 'file' : null;
      promptValue = kind === 'new-folder' ? $t('editor.tree.newFolder') : await defaultNewFileValue(promptParent);
    }
    promptOpen = true;
    closeMenu();
  }

  /** New-file dialog. Folder is the tree selection, otherwise the active file's directory, otherwise the project root. */
  export function promptNewFile() {
    const active = getActiveFilePath();
    const parent = menuTarget
      ? targetDirForNode(menuTarget)
      : active && active.includes('/')
        ? active.slice(0, active.lastIndexOf('/'))
        : '';
    void openPrompt('new-file', parent);
  }

  /** Save-as name dialog. Resolves to a project-relative path or null when cancelled. */
  export function promptFileName(opts: {
    title: string;
    defaultName: string;
    parentDir: string;
  }): Promise<string | null> {
    settlePrompt(null);
    return new Promise((resolve) => {
      promptResolver = resolve;
      promptKind = 'save-as';
      promptTitleOverride = opts.title;
      promptUserInteracted = false;
      promptParent = opts.parentDir;
      promptFrom = '';
      promptEntryKind = 'file';
      promptValue = opts.defaultName;
      promptOpen = true;
      closeMenu();
    });
  }

  async function submitPrompt() {
    const name = promptValue.trim();
    if (!name) {
      onToast($t('editor.tree.enterName'));
      return;
    }
    if (promptKind === 'new-file' || promptKind === 'save-as') {
      try {
        resolveSaveAsPath(promptParent, name);
      } catch (e) {
        onToast(e instanceof Error ? e.message : $t('editor.tree.enterName'));
        return;
      }
    }
    try {
      if (promptKind === 'save-as') {
        promptOpen = false;
        settlePrompt(resolveSaveAsPath(promptParent, name));
        return;
      }
      promptOpen = false;
      if (promptKind === 'new-file') {
        const path = await createFsFile(promptParent, name);
        revealEditorLine(path, 1, 1, 0);
        onOpen(path);
      } else if (promptKind === 'new-folder') {
        const path = await createFsDirectory(promptParent, name);
        treeExpandedStore.update((cur) => ({ ...cur, [path]: true }));
      } else {
        await renameFsEntry(promptFrom, name);
      }
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onOpenFolderTab() {
    const node = menuTarget;
    closeMenu();
    if (node?.kind !== 'directory') return;
    openFolderTab(node.path);
  }

  function openFolderSearch() {
    const node = menuTarget;
    closeMenu();
    if (node?.kind !== 'directory') return;
    openFolderSearchTab(node.path);
  }

  function canToggleSearchExclude(path: string): boolean {
    if (coveringSearchExclude(path, $searchExcludePaths)) return true;
    return !pathHasSearchNoise(path);
  }

  async function onToggleSearchExclude() {
    const node = menuTarget;
    if (!node) return;
    const projectKey = currentProjectKey();
    if (!projectKey) return;
    const cover = coveringSearchExclude(node.path, $searchExcludePaths);
    closeMenu();
    try {
      if (cover) {
        await setSearchExcluded(projectKey, node.path, false);
        void reindexProjectSearch();
      } else {
        await setSearchExcluded(projectKey, node.path, true);
        removeProjectSearchPath(node.path);
      }
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onPreview() {
    const target = menuTarget;
    closeMenu();
    if (!target || target.kind !== 'file') return;
    const kind = externalPreviewKind(target.path);
    if (!kind) return;
    const fs = getWorkspace();
    if (!fs) return;
    if (kind === 'html') {
      if (!isDesktop()) {
        void openHtmlPreviewTab(target.path).catch((e) => reportToastError(onToast, e));
        return;
      }
      openHtmlPreview(fs, target.path).catch((e) => reportToastError(onToast, e));
      return;
    }
    void openMediaTab(target.path).catch((e) => reportToastError(onToast, e));
  }

  function onPreviewNewTab() {
    const target = menuTarget;
    closeMenu();
    if (!target || target.kind !== 'file' || isDesktop()) return;
    if (externalPreviewKind(target.path) !== 'html') return;
    const fs = getWorkspace();
    if (!fs) return;
    void openHtmlPreview(fs, target.path).catch((e) => reportToastError(onToast, e));
  }

  function onAddToChat() {
    if (!menuTarget) return;
    appendMention(menuTarget.path);
    closeMenu();
  }

  async function onReloadFolder() {
    const node = menuTarget;
    closeMenu();
    if (node?.kind !== 'directory') return;
    treeExpandedStore.update((cur) => ({ ...cur, [node.path]: true }));
    try {
      await refreshTreeSubtree(node.path);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onSave() {
    if (!menuTarget || menuTarget.kind !== 'file') return;
    void saveEditorFile(menuTarget.path);
    closeMenu();
  }

  function onCopy() {
    if (!menuTarget) return;
    setClipboard('copy', menuTarget);
    closeMenu();
  }

  async function onCopyPath() {
    if (!menuTarget) return;
    try {
      await navigator.clipboard.writeText(menuTarget.path);
      onToast($t('editor.pathCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  async function onCopyFullPath() {
    if (!menuTarget) return;
    const root = workspaceRootOf(get(fsStore));
    if (!root) return;
    try {
      await navigator.clipboard.writeText(toAbsolutePath(root, menuTarget.path));
      onToast($t('editor.fullPathCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  async function onCopyFileName() {
    if (!menuTarget) return;
    const name = menuTarget.path.split('/').pop() || menuTarget.path;
    try {
      await navigator.clipboard.writeText(name);
      onToast($t('editor.fileNameCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  function onCut() {
    if (!menuTarget) return;
    setClipboard('cut', menuTarget);
    closeMenu();
  }

  async function onPaste() {
    const dir = targetDirForNode(menuTarget);
    closeMenu();
    try {
      await pasteClipboard(dir);
      if (dir) treeExpandedStore.update((cur) => ({ ...cur, [dir]: true }));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onPasteFromClipboard() {
    const dir = targetDirForNode(menuTarget);
    closeMenu();
    try {
      const opened = await openFromSystemClipboard(dir);
      if (!opened) onToast($t('editor.tree.clipboardEmpty'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onAddFile() {
    importParent = targetDirForNode(menuTarget);
    closeMenu();
    fileInputEl?.click();
  }

  async function onFilesPicked(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files ? [...input.files] : [];
    input.value = '';
    if (!files.length) return;
    const dir = importParent;
    try {
      const paths = await importLocalFiles(dir, files);
      for (const path of paths) onOpen(path);
    } catch (err) {
      reportToastError(onToast, err);
    }
  }

  async function onDelete(target?: FsNode | null) {
    const node = target ?? menuTarget ?? selectedNode();
    if (!node || deleting) return;
    closeMenu();
    deleting = true;
    try {
      const ok = await onConfirm(
        node.kind === 'directory'
          ? $t('editor.tree.deleteFolder', { name: node.name })
          : $t('editor.tree.deleteFile', { name: node.name }),
      );
      if (!ok) return;
      await deleteFsEntry(node.path);
      if (selectedPath && (selectedPath === node.path || selectedPath.startsWith(`${node.path}/`))) {
        selectedPath = null;
      }
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      deleting = false;
    }
  }

  export function collapseAll() {
    treeExpandedStore.set({});
  }

  export function revealPath(path: string) {
    const parts = path.split('/').filter(Boolean);
    void (async () => {
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        await ensureTreeBranch(acc);
      }
      const node = findTreeNode(get(treeStore), path);
      treeExpandedStore.update((cur) => {
        const next: Record<string, boolean> = { ...cur };
        acc = '';
        for (let i = 0; i < parts.length - 1; i++) {
          acc = acc ? `${acc}/${parts[i]}` : parts[i];
          next[acc] = true;
        }
        if (node?.kind === 'directory') next[path] = true;
        return next;
      });
      if (node?.kind === 'directory') await ensureTreeBranch(path);
      highlighted = path;
      queueMicrotask(() => {
        const el = document.querySelector(`[data-path="${CSS.escape(path)}"]`);
        el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      window.setTimeout(() => {
        if (highlighted === path) highlighted = null;
      }, 1600);
    })();
  }

  // The agent asks the tree to show a file it created: expand to it, then reset the request.
  $effect(() => {
    const path = $treeRevealStore;
    if (!path) return;
    untrack(() => {
      treeRevealStore.set(null);
      revealPath(path);
    });
  });

  const promptTitle = $derived(
    promptTitleOverride ??
      (promptKind === 'new-file'
        ? $t('editor.tree.newFile')
        : promptKind === 'new-folder'
          ? $t('editor.tree.newFolder')
          : promptKind === 'save-as'
            ? $t('editor.tree.saveFile')
            : $t('editor.rename')),
  );

  $effect(() => {
    setSaveNamePrompt((opts) => promptFileName(opts));
    return () => setSaveNamePrompt(null);
  });

  const canPaste = $derived(!!$fsClipboard);
  const canMutateTarget = $derived(!!menuTarget);
  const canCopyFullPath = $derived(isDesktop() && workspaceRootOf($fsStore) != null);
  const canSaveTarget = $derived(menuTarget?.kind === 'file');
  const canPreviewTarget = $derived(
    menuTarget?.kind === 'file' && externalPreviewKind(menuTarget.path) != null,
  );
  const canOpenHtmlInNewTab = $derived(
    !isDesktop() && menuTarget?.kind === 'file' && externalPreviewKind(menuTarget.path) === 'html',
  );

  const automationMenuItems = $derived.by((): MenuLeaf[] => {
    if (!$automationPrefs.enabled || !menuTarget) return [];
    const path = menuTarget.path;
    const scripts = scriptsForPath($automationPrefs, path, menuTarget.kind);
    return scripts.map(
      (s): MenuLeaf => ({
        id: `auto-run-${s.id}`,
        label: $t('editor.runScript', { name: s.name }),
        onclick: () => onAutomationRun(s, path),
      }),
    );
  });

  const menuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [
      {
        id: 'add-chat',
        label: $t('editor.addToChat'),
        icon: Send,
        disabled: !canMutateTarget,
        onclick: onAddToChat,
      },
    ];
    if (automationMenuItems.length) {
      items.push({
        kind: 'submenu',
        id: 'automation',
        label: $t('editor.automation'),
        icon: Play,
        items: automationMenuItems,
      });
    }
    const searchItems: MenuLeaf[] = [];
    if (menuTarget?.kind === 'directory') {
      searchItems.push({ id: 'search', label: $t('editor.search'), onclick: openFolderSearch });
    }
    if (menuTarget && canToggleSearchExclude(menuTarget.path)) {
      searchItems.push({
        id: 'search-exclude',
        label: coveringSearchExclude(menuTarget.path, $searchExcludePaths)
          ? $t('editor.tree.includeSearch')
          : $t('editor.tree.excludeSearch'),
        onclick: () => void onToggleSearchExclude(),
      });
    }
    if (searchItems.length) {
      items.push({ kind: 'submenu', id: 'search-menu', label: $t('editor.search'), icon: Search, items: searchItems });
    }
    const actionItems: MenuLeaf[] = [
      { id: 'new-file', label: $t('editor.tree.newFile'), onclick: () => openPrompt('new-file') },
      { id: 'new-folder', label: $t('editor.tree.newFolder'), onclick: () => openPrompt('new-folder') },
      { id: 'add-file', label: $t('editor.tree.addFile'), onclick: onAddFile },
    ];
    if (canPreviewTarget) {
      actionItems.push({ id: 'preview', label: $t('editor.preview'), onclick: onPreview });
    }
    if (canOpenHtmlInNewTab) {
      actionItems.push({
        id: 'preview-new-tab',
        label: $t('editor.openNewTab'),
        onclick: onPreviewNewTab,
      });
    }
    if (menuTarget?.kind === 'directory') {
      actionItems.push(
        { id: 'reload', label: $t('editor.tree.reload'), onclick: () => void onReloadFolder() },
        { id: 'open-folder-tab', label: $t('editor.tree.openTab'), onclick: onOpenFolderTab },
      );
    }
    actionItems.push(
      {
        id: 'rename',
        label: $t('editor.rename'),
        disabled: !canMutateTarget,
        onclick: () => openPrompt('rename'),
      },
      {
        id: 'cut',
        label: $t('editor.cut'),
        disabled: !canMutateTarget,
        onclick: onCut,
      },
      {
        id: 'paste',
        label: $t('editor.paste'),
        disabled: !canPaste,
        onclick: () => void onPaste(),
      },
      {
        id: 'paste-buffer',
        label: $t('editor.tree.pasteClipboard'),
        onclick: () => void onPasteFromClipboard(),
      },
      {
        id: 'save',
        label: $t('editor.save'),
        disabled: !canSaveTarget,
        onclick: onSave,
      },
      {
        id: 'delete',
        label: $t('editor.delete'),
        disabled: !canMutateTarget,
        danger: true,
        onclick: () => void onDelete(menuTarget),
      },
    );
    items.push({ kind: 'submenu', id: 'actions', label: $t('editor.actions'), icon: Pencil, items: actionItems });
    const copyItems: MenuLeaf[] = [
      {
        id: 'copy',
        label: $t('editor.copy'),
        disabled: !canMutateTarget,
        onclick: onCopy,
      },
      {
        id: 'copy-path',
        label: $t('editor.copyPath'),
        disabled: !canMutateTarget,
        onclick: () => void onCopyPath(),
      },
    ];
    if (canCopyFullPath) {
      copyItems.push({
        id: 'copy-full-path',
        label: $t('editor.copyFullPath'),
        disabled: !canMutateTarget,
        onclick: () => void onCopyFullPath(),
      });
    }
    copyItems.push({
      id: 'copy-filename',
      label: $t('editor.copyName'),
      disabled: !canMutateTarget,
      onclick: () => void onCopyFileName(),
    });
    items.push({ kind: 'submenu', id: 'copy-menu', label: $t('editor.copyMenu'), icon: Copy, items: copyItems });
    if (isDesktop() && menuTarget) {
      const uploadItems = connectionUploadLeaves(
        menuTarget.path,
        (message) => onToast(message),
        (err) => reportToastError(onToast, err),
      );
      if (uploadItems.length) {
        items.push({
          kind: 'submenu',
          id: 'connections',
          label: $t('editor.connections'),
          items: uploadItems,
        });
      }
    }
    if ($hasGitStore && menuTarget?.kind === 'file') {
      items.push(
        { kind: 'sep', id: 'sep-git' },
        {
          kind: 'submenu',
          id: 'git',
          label: $t('editor.git'),
          icon: GitBranch,
          items: [
            { id: 'git-history', label: $t('editor.git.history'), onclick: onGitHistory },
            { id: 'git-revert', label: $t('editor.git.revert'), onclick: () => void onGitRevert() },
            { id: 'git-diff', label: $t('editor.diff'), onclick: () => void onGitDiff() },
          ],
        },
      );
    }
    return items;
  });

  function onAutomationRun(script: AutomationScript, path: string) {
    const kind =
      menuTarget?.kind === 'file' || menuTarget?.kind === 'directory'
        ? menuTarget.kind
        : 'file';
    requestAutomationRun({ script, path, kind });
  }

  function onGitHistory() {
    if (menuTarget?.kind !== 'file') return;
    const path = menuTarget.path;
    void openFileTab(path)
      .then(() => openGitHistory(path))
      .catch((e) => reportToastError(onToast, e));
  }

  async function onGitRevert() {
    const node = menuTarget;
    if (node?.kind !== 'file') return;
    const ok = await onConfirm($t('editor.git.revertConfirm', { name: node.name }));
    if (!ok) return;
    try {
      await revertFile(node.path);
      onToast($t('editor.git.reverted'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onGitDiff() {
    const node = menuTarget;
    if (node?.kind !== 'file') return;
    try {
      await openWorktreeDiff(node.path);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }
</script>

<div class="wrap" bind:this={wrapEl} oncontextmenu={(e) => openMenu(e, null)}>
  {#if filterOpen}
    <div class="tree-filter" oncontextmenu={(e) => e.stopPropagation()}>
      <Filter size={14} aria-hidden="true" />
      <input
        bind:this={filterInputEl}
        type="search"
        placeholder={$t('editor.tree.filter')}
        aria-label={$t('editor.tree.filter')}
        autocomplete="off"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        writingsuggestions="false"
        bind:value={filterQuery}
      />
      {#if filterQuery}
        <button
          class="tree-filter-clear"
          type="button"
          title={$t('editor.tree.clear')}
          aria-label={$t('editor.tree.clearFilter')}
          onclick={clearNameFilter}
        >
          <X size={14} />
        </button>
      {/if}
    </div>
  {/if}
  <div class="tree-body" role="tree" tabindex="-1" aria-label={$t('editor.tree.files')} onkeydown={onTreeKeydown}>
  {#snippet tree(items: FsNode[], depth = 0)}
    <ul class="tree" style:--d={depth}>
      {#each items as node (node.path)}
        <li>
          {#if node.kind === 'directory'}
            <button
              class="row"
              class:highlighted={highlighted === node.path}
              class:selected={selectedPath === node.path}
              class:cut={$fsClipboard?.mode === 'cut' && $fsClipboard.path === node.path}
              class:git-ignored={$hasGitStore && node.ignored}
              class:search-excluded={isSearchExcluded(node.path, $searchExcludePaths)}
              type="button"
              role="treeitem"
              aria-selected={selectedPath === node.path}
              aria-expanded={isDirOpen(node)}
              data-path={node.path}
              onclick={() => {
                selectNode(node);
                toggle(node);
              }}
              oncontextmenu={(e) => openMenu(e, node)}
            >
              <span class="chev">
                {#if isDirOpen(node)}
                  <ChevronDown size={14} />
                {:else}
                  <ChevronRight size={14} />
                {/if}
              </span>
              <span class="node-icon" aria-hidden="true">
                <Folder size={15} strokeWidth={2} />
              </span>
              <span class="name">{node.name}</span>
            </button>
            {#if $treeExpandedStore[node.path] && node.children}
              {@render tree(node.children, depth + 1)}
            {/if}
          {:else}
            {@const src = changeSource(node.path)}
            <button
              class="row file"
              class:highlighted={highlighted === node.path || activePath === node.path}
              class:selected={selectedPath === node.path}
              class:changed-human={src === 'human'}
              class:changed-ai={src === 'ai'}
              class:cut={$fsClipboard?.mode === 'cut' && $fsClipboard.path === node.path}
              class:git-ignored={$hasGitStore && node.ignored}
              class:git-staged={$hasGitStore && $stagedPathsStore.has(node.path)}
              class:search-excluded={isSearchExcluded(node.path, $searchExcludePaths)}
              type="button"
              role="treeitem"
              aria-selected={selectedPath === node.path}
              data-path={node.path}
              title={src === 'human' ? $t('editor.you') : src === 'ai' ? $t('editor.aiCoder') : undefined}
              onclick={() => {
                selectNode(node);
                onOpen(node.path);
              }}
              oncontextmenu={(e) => openMenu(e, node)}
            >
              <span class="chev"></span>
              <span class="node-icon" aria-hidden="true">
                <File size={15} strokeWidth={2} />
              </span>
              <span class="name">{node.name}</span>
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/snippet}

  {@render tree(visibleNodes)}
  </div>
</div>

<ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={closeMenu} />

<input
  bind:this={fileInputEl}
  class="file-picker"
  type="file"
  multiple
  tabindex="-1"
  onchange={(e) => void onFilesPicked(e)}
/>

<Dialog
  open={promptOpen}
  title={promptTitle}
  openFocus="#fs-name"
  onClose={closePrompt}
>
  <div class="field">
    <label for="fs-name">{$t('editor.name')}</label>
    <input
      id="fs-name"
      bind:this={promptInputEl}
      bind:value={promptValue}
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      autocomplete="off"
      writingsuggestions="false"
      onfocus={() => applyPromptSelection()}
      onpointerdown={() => {
        promptUserInteracted = true;
      }}
      onkeydown={(e) => {
        promptUserInteracted = true;
        if (e.key === 'Enter') void submitPrompt();
      }}
    />
  </div>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={closePrompt}>{$t('editor.cancel')}</button>
    <button class="btn" type="button" onclick={() => void submitPrompt()}>{$t('editor.ok')}</button>
  </div>
</Dialog>


<style>
  .file-picker {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .wrap {
    min-height: 100%;
  }

  .tree-filter {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin: 0 0.35rem 0.25rem;
    padding: 0 0.4rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }

  .tree-filter:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .tree-filter > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .tree-filter input {
    flex: 1;
    min-width: 0;
    padding: 0.35rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
  }

  .tree-filter input::-webkit-search-cancel-button {
    display: none;
  }

  .tree-filter-clear {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 1.35rem;
    height: 1.35rem;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .tree-filter-clear:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .tree,
  .tree li {
    min-width: 0;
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
  }

  .row:hover {
    background: var(--bg-hover);
  }

  .row.highlighted,
  .row.selected {
    background: var(--accent-muted);
  }

  .row.selected {
    outline: 1px solid var(--accent-hover, var(--accent));
    outline-offset: -1px;
  }

  .row.cut {
    opacity: 0.5;
  }

  .row.changed-human .name {
    color: var(--warning);
  }

  .row.changed-ai .name {
    color: var(--warning-ai);
  }

  .row.git-ignored {
    opacity: 0.45;
  }

  .row.search-excluded {
    opacity: 0.5;
  }

  .row.git-staged .name {
    color: var(--success);
  }

  .chev {
    width: 14px;
    min-width: 14px;
    height: 14px;
    flex: 0 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .chev :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--tree-font, var(--font-sans));
    font-size: var(--tree-font-size, 0.85rem);
  }

  .node-icon {
    width: 15px;
    height: 15px;
    flex: 0 0 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg);
  }

  .node-icon :global(svg) {
    display: block;
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    stroke-width: 2;
  }

  .file .name {
    color: var(--fg-muted);
  }

</style>
