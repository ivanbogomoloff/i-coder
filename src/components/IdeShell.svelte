<script lang="ts">
  import {
    Crosshair,
    FoldVertical,
    GitBranch,
    GitCommitHorizontal,
    GitCompare,
    User,
    PanelLeft,
    PanelLeftClose,
    Terminal,
    PanelRight,
    RefreshCw,
    Cloud,
    CloudUpload,
    Copy,
    ArrowLeft,
    ArrowRight,
    Folder,
    Filter,
    ChevronDown,
    Database,
    Server,
    Settings,
    Search,
    CircleHelp,
    X,
  } from 'lucide-svelte';
  import { createDropdownMenu, melt } from '@melt-ui/svelte';
  import { workspaceName, ui } from '../lib/stores/app';
  import { searchRules } from '../lib/search/rules';
  import { chatSessions, requestOpenChat } from '../lib/stores/chat-sessions';
  import { compareChatMention } from '../lib/git/chat-focus';
  import {
    treeStore,
    workspaceMode,
    cloudProjectId,
    syncProgress,
    cloudDirty,
    importLocalToCloud,
    displayProjectName,
    isAcceptableCloudProjectName,
    isDefaultProjectName,
    materializeMemoryProject,
    refreshTree,
    renameOpenMemoryProject,
    syncCloudProject,
    exportCloudArchiveToPc,
    exportOpenProjectArchive,
    downloadRemoteArchiveToPc,
    getWorkspace,
    isCloudDirty,
    openLocalFolder,
    reloadCurrentProject,
    type RecentProject,
  } from '../lib/fs/store';
  import { MAX_RECENT_PROJECTS } from '../lib/fs/idb';
  import { isDesktop } from '../lib/platform/detect';
  import { lspActiveLangs } from '../lib/lsp/prefs';
  import { LSP_LANGUAGES } from '../lib/lsp/registry';
  import { restartLanguage } from '../lib/lsp/session';
  import {
    closeFileTab,
    openFileTab,
    openSettingsTab,
    isSettingsTab,
    isPlanTab,
    planTabSessionId,
    getFocusedTab,
    getActiveFilePath,
    saveEditorFile,
    hasUnsavedEditorChanges,
    showTab,
    openCommitSearchTab,
    type SettingsSection,
  } from '../lib/fs/editor';
  import { browserTabSessionId, isBrowserTab } from '../lib/browser/tab';
  import { diffTabFilePath, isDiffTab } from '../lib/git/diff-id';
  import { folderTabPath, isFolderTab } from '../lib/fs/folder-tab';
  import { diffTabs } from '../lib/git/diff-tab';
  import {
    closeGitHistory,
    currentBranchStore,
    gitHistoryTarget,
    gitHistoryVisible,
    hasGitStore,
    refreshCurrentBranch,
    refreshStagedPaths,
  } from '../lib/git/repo';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { COMPARE_TAB, isCompareTab } from '../lib/git/compare-id';
  import { commitDiffs, revealCommitDiffInTree } from '../lib/git/commit-diff';
  import { commitDiffOid, isCommitDiffTab } from '../lib/git/commit-diff-id';
  import { isCommitSearchTab } from '../lib/git/commit-search-id';
  import { isReferencesTab } from '../lib/lsp/references-id';
  import { folderSearchTabPath, isFolderSearchTab } from '../lib/search/folder-search-tab';
  import {
    clearCompare,
    compareBranchList,
    compareMode,
    compareSnapshot,
    compareStats,
    openBranchCompare,
    refreshCommitDiff,
    refreshCompare,
    revealInCompareTree,
    setCompareBranches,
    setCompareScope,
  } from '../lib/git/compare';
  import {
    closeMergeResolver,
    conflictMode,
    openMergeResolver,
    scanConflicts,
  } from '../lib/git/merge/conflict-store';
  import FileTree from './FileTree.svelte';
  import CompareFileTree from './CompareFileTree.svelte';
  import MergeConflictFileTree from './MergeConflictFileTree.svelte';
  import DiffModeToggle from './DiffModeToggle.svelte';
  import BranchCombobox from './BranchCombobox.svelte';
  import CompareCountRing from './CompareCountRing.svelte';
  import type { DiffViewMode } from '../lib/types';
  import GitHistoryPanel from './GitHistoryPanel.svelte';
  import GitLineHistoryPanel from './GitLineHistoryPanel.svelte';
  import MainMenu from './MainMenu.svelte';
  import {
    openRecentFile,
    recentFiles,
    type RecentFile,
  } from '../lib/fs/recent-files';
  import EditorPane from './EditorPane.svelte';
  import ChatPanel from './ChatPanel.svelte';
  import TerminalPanel from './TerminalPanel.svelte';
  import { closeAllTerminals, initTerminalEvents, terminalTabs } from '../lib/terminal/sessions';
  import { dbConnections } from '../lib/db/connections';
  import { sshConnections } from '../lib/ssh/connections';
  import { sshSidebarOpen, refreshRemoteTree } from '../lib/ssh/tree';
  import { sshHostPrompt, settleSshHostTrust } from '../lib/ssh/host-trust';
  import { isRemoteTab, remoteTabRef } from '../lib/ssh/tab';
  import { ddlDocs } from '../lib/db/ddl-doc';
  import { dbSidebarOpen } from '../lib/db/schema-panel';
  import { dbTabConnectionId, ddlTabRef, isDbTab, isDdlTab } from '../lib/db/tab';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import DatabaseSidebar from './DatabaseSidebar.svelte';
  import RemoteFileTree from './RemoteFileTree.svelte';
  import { fsStore } from '../lib/fs/store';
  import Dialog from './Dialog.svelte';
  import LoginPanel from './LoginPanel.svelte';
  import CloudProjectsModal from './CloudProjectsModal.svelte';
  import ProjectSearch from './ProjectSearch.svelte';
  import SidebarSearch from './SidebarSearch.svelte';
  import EmbeddingIndexIndicator from './EmbeddingIndexIndicator.svelte';
  import SearchIndexIndicator from './SearchIndexIndicator.svelte';
  import ProductLoginButton from './ProductLoginButton.svelte';
  import ProductSupportChannels from './ProductSupportChannels.svelte';
  import ProductSiteFooter from './ProductSiteFooter.svelte';
  import { productChrome, productFeatures } from '../lib/product/features';
  import AutomationRunHost from './AutomationRunHost.svelte';
  import { automationPrefs, buttonScripts, requestAutomationRun } from '../lib/automation/prefs';
  import {
    makeTargetCommand,
    parseMakefileTargets,
    parseTaskfileTasks,
    rootMakefileName,
    rootTaskfileName,
    runRootCommand,
    taskCommand,
  } from '../lib/automation/project-tasks';
  import {
    attachJumpBrowserNavigation,
    attachTabHistory,
    clearJumpHistory,
    goBack,
    goForward,
    jumpHistory,
  } from '../lib/editor/jump-history';
  import { attachDesktopEditMenu } from '../lib/editor/native-edit';
  import { matchesPhysical } from '../lib/editor/physical-mod';
  import { authState, refreshAuth } from '../lib/stores/auth';
  import { buildLabel } from '../lib/build-info';
  import { intlLocale, locale, t } from '../lib/i18n';
  import { onMount } from 'svelte';
  import { createProjectShare, type CloudProject } from '../lib/cloud/api';
  import { reportToastError, type ToastHandler } from '../lib/toast';

  const buildMeta = $derived.by(() => {
    void $locale;
    return buildLabel();
  });

  const shownProjectName = $derived.by(() => {
    void $locale;
    if (!$workspaceName) return $t('shell.project.fallback');
    return displayProjectName($workspaceName) || $t('shell.project.fallback');
  });

  const LEFT_MIN = 180;
  const RIGHT_MIN = 320;

  function sideMax(ideWidth: number, min: number) {
    return Math.max(min, Math.floor(ideWidth / 2));
  }

  let changedOnly = $state(false);
  let historyHeight = $state(220);

  function startHistoryResize(e: PointerEvent) {
    e.preventDefault();
    const startY = e.clientY;
    const startH = historyHeight;
    const move = (ev: PointerEvent) => {
      historyHeight = Math.min(520, Math.max(120, startH + (startY - ev.clientY)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  let {
    recent = [],
    onChangeProject,
    onOpenRecent,
    onRefreshRecent,
    onCloseProject,
    onConfirm,
    onToast,
  }: {
    recent?: RecentProject[];
    onChangeProject: () => void;
    onOpenRecent: (project: RecentProject) => Promise<void>;
    onRefreshRecent: () => Promise<void>;
    onCloseProject: () => void;
    onConfirm: (msg: string) => Promise<boolean>;
    onToast: ToastHandler;
  } = $props();

  const SETTINGS_MENU_SECTIONS = $derived([
    { id: 'appearance' as SettingsSection, label: $t('shell.settings.appearance') },
    { id: 'code' as SettingsSection, label: $t('shell.settings.code') },
    { id: 'models' as SettingsSection, label: $t('shell.settings.models') },
    { id: 'project' as SettingsSection, label: $t('shell.settings.project') },
    { id: 'other' as SettingsSection, label: $t('shell.settings.other') },
  ]);

  const {
    elements: {
      trigger: settingsMenuTrigger,
      menu: settingsMenu,
      item: settingsMenuItem,
    },
    states: { open: settingsMenuOpen },
  } = createDropdownMenu({
    forceVisible: true,
    positioning: { placement: 'bottom-end' },
  });

  /** Connected globally and turned on for the open project. */
  const restartableLsp = $derived(
    LSP_LANGUAGES.filter((lang) => {
      const conn = $ui.lsp?.[lang.id];
      return conn != null && conn.enabled && conn.checked && $lspActiveLangs.includes(lang.id);
    }),
  );

  function lspRestartLabel(label: string): string {
    const slash = label.indexOf(' /');
    return slash === -1 ? label : label.slice(0, slash);
  }

  let compareTree = $state<{
    collapseAll: () => void;
    toggleNameFilter: () => void;
    closeNameFilter: () => void;
  } | null>(null);
  let mergeTree = $state<{
    collapseAll: () => void;
    revealPath: (path: string) => boolean;
    toggleNameFilter: () => void;
    closeNameFilter: () => void;
  } | null>(null);
  let fileTree = $state<{
    collapseAll: () => void;
    revealPath: (path: string) => void;
    promptNewFile: () => void;
    promptFileName: (opts: {
      title: string;
      defaultName: string;
      parentDir: string;
    }) => Promise<string | null>;
    toggleNameFilter: () => void;
    closeNameFilter: () => void;
  } | null>(null);
  let nameFilterOpen = $state(false);
  let sidebarSearchOpen = $state(false);
  let sidebarSearch = $state<{
    focus: () => void | Promise<void>;
    reset: () => void;
  } | null>(null);
  const sidebarDbOpen = $derived($dbSidebarOpen);
  const sidebarSshOpen = $derived($sshSidebarOpen);
  let ideEl = $state<HTMLDivElement | null>(null);
  let terminalSlotMounted = $state(false);
  let centerEl = $state<HTMLDivElement | null>(null);
  let resizing = $state<'left' | 'right' | 'split' | null>(null);
  let resizePointerId: number | null = null;
  let resizeHandleEl: HTMLElement | null = null;
  let resizeListening = false;

  // Панель терминала остаётся в DOM после первого показа: display:none и
  // размонтирование сбрасывают X11 PRIMARY у соседних терминалов.
  $effect(() => {
    if ($ui.terminalVisible || $terminalTabs.length > 0) terminalSlotMounted = true;
  });

  let aboutOpen = $state(false);
  let reportOpen = $state(false);
  let loginOpen = $state(false);
  let cloudModalOpen = $state(false);
  let shareOpen = $state(false);
  let shareUrl = $state('');
  let shareMinutes = $state(0);
  let shareBusy = $state(false);
  let savingCloud = $state(false);
  let refreshingTree = $state(false);
  let cloudNameOpen = $state(false);
  let cloudNameValue = $state('');
  let cloudNameError = $state('');
  let cloudNameResolver: ((name: string | null) => void) | null = null;
  let downloading = $state(false);

  const focusedTab = $derived(getFocusedTab($ui));
  const activeDbConnectionId = $derived.by(() => {
    const tab = focusedTab;
    if (isDbTab(tab)) return dbTabConnectionId(tab);
    if (isDdlTab(tab)) return ddlTabRef(tab)?.connectionId ?? null;
    return null;
  });
  const focusedCommitOid = $derived(commitDiffOid(focusedTab));
  const focusedCommit = $derived(focusedCommitOid ? ($commitDiffs[focusedCommitOid] ?? null) : null);
  /** Дерево сравнения на «Сравнении» и на вкладке коммита; иначе обычный FileTree. */
  const compareTreeVisible = $derived(
    !!focusedCommit || (!!$compareMode && isCompareTab(focusedTab)),
  );
  const compareTreeMounted = $derived(!!$compareMode || Object.keys($commitDiffs).length > 0);
  const searchRailLabel = $derived(
    sidebarSearchOpen ? $t('shell.nav.searchTree') : $t('shell.action.search'),
  );
  const refreshRailLabel = $derived(
    $conflictMode
      ? $t('shell.compare.refreshConflicts')
      : compareTreeVisible
        ? $t('shell.compare.refresh')
        : $t('shell.action.refresh'),
  );
  const terminalRailLabel = $derived(
    $ui.terminalVisible
      ? isDesktop()
        ? $t('shell.nav.hideTerminal')
        : $t('shell.nav.hideConsole')
      : isDesktop()
        ? $t('shell.nav.showTerminal')
        : $t('shell.nav.showConsole'),
  );
  let treeFilterMode = '';
  $effect(() => {
    const mode = $conflictMode ? 'merge' : compareTreeVisible ? 'compare' : 'files';
    if (treeFilterMode === mode) return;
    const prev = treeFilterMode;
    treeFilterMode = mode;
    if (!prev) return;
    fileTree?.closeNameFilter();
    compareTree?.closeNameFilter();
    mergeTree?.closeNameFilter();
    nameFilterOpen = false;
  });

  function toggleTreeNameFilter() {
    if (sidebarSearchOpen) sidebarSearchOpen = false;
    if (sidebarDbOpen) dbSidebarOpen.set(false);
    if (sidebarSshOpen) sshSidebarOpen.set(false);
    if ($conflictMode) mergeTree?.toggleNameFilter();
    else if (compareTreeVisible) compareTree?.toggleNameFilter();
    else fileTree?.toggleNameFilter();
  }

  function toggleSidebarSearch() {
    if (sidebarSearchOpen) {
      sidebarSearchOpen = false;
      return;
    }
    if (!$ui.leftVisible) ui.update((state) => ({ ...state, leftVisible: true }));
    dbSidebarOpen.set(false);
    sshSidebarOpen.set(false);
    sidebarSearchOpen = true;
    void sidebarSearch?.focus();
  }

  function toggleDbSidebar() {
    if (sidebarDbOpen) {
      dbSidebarOpen.set(false);
      return;
    }
    if (!$ui.leftVisible) ui.update((state) => ({ ...state, leftVisible: true }));
    sidebarSearchOpen = false;
    sshSidebarOpen.set(false);
    dbSidebarOpen.set(true);
  }

  function toggleSshSidebar() {
    if (sidebarSshOpen) {
      sshSidebarOpen.set(false);
      return;
    }
    if (!$ui.leftVisible) ui.update((state) => ({ ...state, leftVisible: true }));
    sidebarSearchOpen = false;
    dbSidebarOpen.set(false);
    sshSidebarOpen.set(true);
  }
  const canSaveFile = $derived(getActiveFilePath($ui) != null);
  const isSplit = $derived(!!$ui.split);
  const visibleGitHistory = $derived(
    gitHistoryVisible($gitHistoryTarget, {
      projectKey: currentProjectKey(),
      activePath: getActiveFilePath($ui),
    })
      ? $gitHistoryTarget
      : null,
  );
  const recentMenuLimit = MAX_RECENT_PROJECTS;
  const recentCloudProjects = $derived(
    recent
      .filter((p): p is Extract<RecentProject, { kind: 'cloud' }> => p.kind === 'cloud')
      .slice(0, recentMenuLimit),
  );
  const recentLocalProjects = $derived(
    recent
      .filter((p): p is Extract<RecentProject, { kind: 'local' }> => p.kind === 'local')
      .slice(0, recentMenuLimit),
  );

  function formatBalance(n: number): string {
    return new Intl.NumberFormat(intlLocale($locale)).format(n);
  }

  onMount(() => {
    if (isDesktop()) void initTerminalEvents();
    const detachEditMenu = isDesktop() ? attachDesktopEditMenu() : () => {};
    // PTY/console tabs belong to one project: close them when the workspace changes.
    let lastKey: string | null = null;
    const unsubscribe = fsStore.subscribe((fs) => {
      const key =
        fs && 'rootPath' in fs && typeof fs.rootPath === 'string'
          ? `native:${fs.rootPath}`
          : fs
            ? `ws:${fs.backend}:${fs.name}`
            : null;
      if (key === lastKey) return;
      const previous = lastKey;
      lastKey = key;
      void closeAllTerminals();
      if (previous) sidebarSearch?.reset();
    });
    return () => {
      detachEditMenu();
      unsubscribe();
    };
  });

  onMount(() => {
    void refreshAuth();
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && !e.repeat && e.code === 'KeyF') {
        e.preventDefault();
        e.stopPropagation();
        toggleSidebarSearch();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.metaKey && e.ctrlKey) || e.repeat) return;
      if (e.code === 'KeyA') {
        if (!allowsSelectAll(e.target)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.defaultPrevented) return;
      const save = matchesPhysical(e, 'KeyS');
      const create = matchesPhysical(e, 'KeyN');
      if (!save && !create) return;
      if (isForeignTypingTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (save) {
        void saveEditorFile().catch((err) => reportToastError(onToast, err));
        return;
      }
      if (compareTreeVisible || $conflictMode) return;
      fileTree?.promptNewFile();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if ($workspaceMode === 'cloud' && isCloudDirty()) {
        e.preventDefault();
        e.returnValue = $t('shell.unsavedBeforeUnload');
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.button === 3) void goBack();
      else void goForward();
    };
    const detachJumpBrowser = attachJumpBrowserNavigation();
    const detachTabHistory = attachTabHistory();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('auxclick', onAuxClick);
    const onFocus = () => {
      void refreshStagedPaths();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      detachTabHistory();
      detachJumpBrowser();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('focus', onFocus);
      stopResize();
    };
  });

  let windowChoiceOpen = $state(false);
  let windowChoiceResolve: ((choice: 'here' | 'new' | null) => void) | null = null;

  function askWindow(): Promise<'here' | 'new' | null> {
    windowChoiceOpen = true;
    return new Promise((resolve) => {
      windowChoiceResolve = resolve;
    });
  }

  function finishWindowChoice(choice: 'here' | 'new' | null) {
    windowChoiceOpen = false;
    const resolve = windowChoiceResolve;
    windowChoiceResolve = null;
    resolve?.(choice);
  }

  async function openInChosenWindow(
    target: { kind: 'folder' | 'cloud'; value: string },
    here: () => Promise<void> | void,
  ) {
    const choice = await askWindow();
    if (choice === 'here') await here();
    if (choice === 'new') {
      const { openProjectInNewWindow } = await import('../lib/fs/tauri-workspace');
      await openProjectInNewWindow(target);
    }
  }

  async function onBrandChangeProject() {
    if (!isDesktop()) {
      onChangeProject();
      return;
    }
    try {
      const { pickNativeDirectory } = await import('../lib/fs/tauri-workspace');
      const root = await pickNativeDirectory();
      if (!root) return;
      await openInChosenWindow({ kind: 'folder', value: root }, () => openLocalFolder(root));
      await onRefreshRecent();
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandOpenRecent(project: RecentProject) {
    if (!isDesktop()) {
      void onOpenRecent(project);
      return;
    }
    const target =
      project.kind === 'cloud'
        ? { kind: 'cloud' as const, value: project.projectId }
        : project.nativePath
          ? { kind: 'folder' as const, value: project.nativePath }
          : null;
    if (!target) {
      void onOpenRecent(project);
      return;
    }
    try {
      await openInChosenWindow(target, () => onOpenRecent(project));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandOpenRecentFile(file: RecentFile) {
    try {
      await openRecentFile(file);
      await onRefreshRecent();
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandCloseProject() {
    const memory = $workspaceMode === 'cloud' && !$cloudProjectId;
    const dirtyCloud = !!$cloudProjectId && isCloudDirty();
    if (memory || dirtyCloud) {
      const ok = await onConfirm(
        $t('shell.unsavedClose'),
      );
      if (!ok) return;
    }
    onCloseProject();
  }

  async function onBrandReloadProject() {
    const memory = $workspaceMode === 'cloud' && !$cloudProjectId;
    const dirtyCloud = !!$cloudProjectId && isCloudDirty();
    if (hasUnsavedEditorChanges()) {
      const ok = await onConfirm($t('shell.unsavedReload'));
      if (!ok) return;
    } else if (memory || dirtyCloud) {
      const ok = await onConfirm($t('shell.unsavedClose'));
      if (!ok) return;
    }
    try {
      await reloadCurrentProject();
      await onRefreshRecent();
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandQuit() {
    const memory = $workspaceMode === 'cloud' && !$cloudProjectId;
    const dirtyCloud = !!$cloudProjectId && isCloudDirty();
    if (memory || dirtyCloud) {
      const ok = await onConfirm($t('shell.unsavedClose'));
      if (!ok) return;
    }
    try {
      const { quitDesktopApp } = await import('../lib/fs/tauri-workspace');
      await quitDesktopApp();
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onBrandShare() {
    shareUrl = '';
    shareMinutes = 0;
    shareOpen = true;
  }

  async function copyShareLink() {
    const id = $cloudProjectId;
    if (!id || shareBusy) return;
    shareBusy = true;
    try {
      if (!shareUrl) {
        const linkPromise = createProjectShare(id);
        let copied = false;
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': linkPromise.then((link) => new Blob([link.url], { type: 'text/plain' })),
            }),
          ]);
          copied = true;
        } catch {
          copied = false;
        }
        const link = await linkPromise;
        shareUrl = link.url;
        shareMinutes = Math.max(1, Math.round(link.ttl_seconds / 60));
        if (!copied) await navigator.clipboard.writeText(link.url);
      } else {
        await navigator.clipboard.writeText(shareUrl);
      }
    } catch (e) {
      if (shareUrl) onToast($t('shell.toast.linkCopyFailed'));
      else reportToastError(onToast, e);
    } finally {
      shareBusy = false;
    }
  }

  async function onBrandSaveFile() {
    try {
      await saveEditorFile();
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandSaveProject() {
    try {
      const saved = await materializeMemoryProject();
      if (saved) onToast($t('shell.toast.projectSavedLocal'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function openLogin() {
    if (isDesktop()) {
      void import('../lib/auth/desktop-login')
        .then((m) => m.openDesktopLogin())
        .catch((e) => reportToastError(onToast, e));
      return;
    }
    loginOpen = true;
  }

  function openExternalProfile() {
    void import('../lib/auth/desktop-login')
      .then((m) => m.openDesktopProfile())
      .catch((e) => reportToastError(onToast, e));
  }

  function askLogin(message: string) {
    onToast(message);
    openLogin();
  }

  function finishCloudName(name: string | null) {
    cloudNameOpen = false;
    const resolve = cloudNameResolver;
    cloudNameResolver = null;
    resolve?.(name);
  }

  function submitCloudName() {
    const name = cloudNameValue.trim();
    if (!isAcceptableCloudProjectName(name)) {
      cloudNameError = $t('shell.cloud.nameRequired');
      return;
    }
    finishCloudName(name);
  }

  /** Ask for a name only on the first upload. Already linked projects keep theirs. */
  function askFirstCloudName(): Promise<string | null> {
    if ($cloudProjectId) return Promise.resolve($workspaceName);
    cloudNameValue = isDefaultProjectName($workspaceName) ? '' : ($workspaceName ?? '').trim();
    cloudNameError = '';
    cloudNameOpen = true;
    return new Promise((resolve) => {
      cloudNameResolver = resolve;
    });
  }

  async function onBrandImportCloud() {
    if ($authState.status !== 'authenticated') {
      askLogin($t('shell.login.leadCloudUpload'));
      return;
    }
    const wasLinked = Boolean($cloudProjectId);
    let uploadName: string | undefined;
    if (!wasLinked) {
      const name = await askFirstCloudName();
      if (!name) return;
      uploadName = name;
    }
    savingCloud = true;
    try {
      await importLocalToCloud(undefined, uploadName);
      await onRefreshRecent();
      onToast(wasLinked ? $t('shell.toast.cloudSynced') : $t('shell.toast.cloudUploaded'));
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      savingCloud = false;
    }
  }

  async function onBrandReloadCloud() {
    const id = $cloudProjectId;
    const name = $workspaceName;
    if (!id || !name) return;
    await onOpenRecent({
      kind: 'cloud',
      name,
      projectId: id,
      lastOpened: Date.now(),
    });
  }

  async function onBrandSyncCloud() {
    if ($authState.status !== 'authenticated') {
      askLogin($t('shell.login.leadCloudSync'));
      return;
    }
    if (!$cloudProjectId) {
      const name = await askFirstCloudName();
      if (!name) return;
      try {
        await renameOpenMemoryProject(name);
      } catch (e) {
        reportToastError(onToast, e);
        return;
      }
    }
    savingCloud = true;
    try {
      await syncCloudProject();
      await onRefreshRecent();
      onToast($t('shell.toast.cloudSynced'));
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      savingCloud = false;
    }
  }

  async function onBrandExportArchive() {
    try {
      await exportCloudArchiveToPc();
      onToast($t('shell.toast.archiveDownloaded'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onBrandExportProject() {
    try {
      const saved = await exportOpenProjectArchive();
      if (saved) onToast($t('shell.toast.archiveSaved'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function onBrandOpenCloud() {
    if ($authState.status !== 'authenticated') {
      askLogin($t('shell.login.leadCloudOpen'));
      return;
    }
    cloudModalOpen = true;
  }

  async function handleOpenCloud(p: CloudProject) {
    cloudModalOpen = false;
    const recent: RecentProject = {
      kind: 'cloud',
      name: p.name,
      projectId: p.id,
      lastOpened: Date.now(),
      updatedAt: p.updated_at,
    };
    if (!isDesktop()) {
      await onOpenRecent(recent);
      return;
    }
    try {
      await openInChosenWindow({ kind: 'cloud', value: p.id }, () => onOpenRecent(recent));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function handleDownloadCloud(p: CloudProject) {
    cloudModalOpen = false;
    downloading = true;
    try {
      await downloadRemoteArchiveToPc(p.id, p.name);
      onToast($t('shell.toast.archiveDownloaded'));
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      downloading = false;
    }
  }

  function onBrandToggleJumpNav() {
    ui.update((u) => ({ ...u, jumpNavHidden: !u.jumpNavHidden }));
  }

  function onBrandSettings() {
    openSettingsTab();
  }

  function onBrandAbout() {
    aboutOpen = true;
  }

  function onBrandReport() {
    reportOpen = true;
  }

  async function openPath(path: string) {
    try {
      await openFileTab(path);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onRefreshTree() {
    if (refreshingTree) return;
    refreshingTree = true;
    try {
      if ($conflictMode) await scanConflicts();
      else if (compareTreeVisible) {
        if (focusedCommitOid) refreshCommitDiff(focusedCommitOid);
        else refreshCompare();
      } else if (sidebarSshOpen) await refreshRemoteTree();
      else await refreshTree();
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      refreshingTree = false;
    }
  }

  function revealActive() {
    const path = getActiveFilePath();
    if (!path) {
      onToast($t('shell.toast.noActiveFile'));
      return;
    }
    if ($conflictMode) {
      if (!mergeTree?.revealPath(path)) onToast($t('shell.toast.notInConflicts'));
      return;
    }
    if (compareTreeVisible) {
      if (focusedCommitOid) revealCommitDiffInTree(focusedCommitOid, path);
      else revealInCompareTree(path);
      return;
    }
    fileTree?.revealPath(path);
  }

  function revealInTree(path: string) {
    if (isRemoteTab(path)) {
      sshSidebarOpen.set(true);
      return;
    }
    fileTree?.revealPath(path);
  }

  function collapseTree() {
    if (compareTreeVisible) compareTree?.collapseAll();
    else if ($conflictMode) mergeTree?.collapseAll();
    else fileTree?.collapseAll();
  }

  type Crumb = { label: string; last: boolean };

  function pathCrumbs(path: string): Crumb[] {
    const parts = path.split(/[/\\]/).filter(Boolean);
    if (!parts.length) return [{ label: path, last: true }];
    return parts.map((label, i) => ({ label, last: i === parts.length - 1 }));
  }

  const sessionList = $derived($chatSessions);
  const diffTabMap = $derived($diffTabs);
  const editorTabCount = $derived($ui.openTabs.length + ($ui.split?.tabs.length ?? 0));

  const breadcrumbs = $derived.by((): Crumb[] => {
    const path = focusedTab;
    if (!path) return [];
    if (isSettingsTab(path)) return [{ label: $t('shell.action.settings'), last: true }];
    if (isPlanTab(path)) {
      const id = planTabSessionId(path);
      const n = id ? sessionList.find((session) => session.id === id)?.n : undefined;
      return [{ label: n != null ? $t('shell.crumb.planN', { n }) : $t('shell.crumb.plan'), last: true }];
    }
    if (isBrowserTab(path)) {
      const id = browserTabSessionId(path);
      const n = id ? sessionList.find((session) => session.id === id)?.n : undefined;
      return [{ label: n != null ? $t('shell.crumb.browserN', { n }) : $t('shell.crumb.browser'), last: true }];
    }
    if (path === COMPARE_TAB) return [];
    if (isCommitDiffTab(path)) {
      const id = commitDiffOid(path);
      return [{ label: (id && $commitDiffs[id]?.label) || $t('shell.crumb.commit'), last: true }];
    }
    if (isCommitSearchTab(path)) return [{ label: $t('shell.project.commitSearch'), last: true }];
    if (isReferencesTab(path)) return [{ label: $t('shell.crumb.references'), last: true }];
    if (isFolderSearchTab(path)) {
      const parts = (folderSearchTabPath(path) ?? '').split('/').filter(Boolean);
      if (!parts.length) return [{ label: $t('shell.crumb.root'), last: true }];
      return parts.map((label, i) => ({ label, last: i === parts.length - 1 }));
    }
    if (isDbTab(path)) {
      const id = dbTabConnectionId(path);
      const name = $dbConnections.find((conn) => conn.id === id)?.name?.trim();
      return [{ label: name || $t('shell.crumb.database'), last: true }];
    }
    if (isDdlTab(path)) {
      const table = $ddlDocs[path]?.table?.trim() || ddlTabRef(path)?.table || 'DDL';
      return [{ label: table, last: true }];
    }
    if (isFolderTab(path)) {
      // Папочная вкладка: путь папки без служебного префикса __folder__; ведущий значок — иконка папки.
      const parts = (folderTabPath(path) ?? '').split('/').filter(Boolean);
      if (!parts.length) return [{ label: $t('shell.crumb.root'), last: true }];
      return parts.map((label, i) => ({ label, last: i === parts.length - 1 }));
    }
    if (isDiffTab(path)) {
      const message = diffTabMap[path]?.message?.trim();
      if (message) return [{ label: message, last: true }];
      const filePath = diffTabFilePath(path);
      return filePath ? pathCrumbs(filePath) : [{ label: 'Diff', last: true }];
    }
    if (isRemoteTab(path)) {
      const ref = remoteTabRef(path);
      const conn = $sshConnections.find((item) => item.id === ref?.connectionId)?.name?.trim();
      const parts = (ref?.relPath ?? path).split('/').filter(Boolean);
      const labels = [conn || ref?.connectionId || path, ...parts];
      return labels.map((label, i) => ({ label, last: i === labels.length - 1 }));
    }
    return pathCrumbs(path);
  });

  $effect(() => {
    const open = $ui.openTabs.includes(COMPARE_TAB);
    if (!open && $compareMode) clearCompare();
  });

  // Сравнение и разрешение конфликтов занимают левую панель по очереди.
  $effect(() => {
    if (($compareMode || focusedCommitOid) && $conflictMode) closeMergeResolver();
  });

  $effect(() => {
    if (!$hasGitStore) return;
    refreshCurrentBranch();
  });

  const compareStatMap = $derived(focusedCommit ? focusedCommit.stats : $compareStats);

  function setDiffViewMode(mode: DiffViewMode) {
    ui.update((cur) => ({ ...cur, diffViewMode: mode }));
  }

  let explainConfirm = $state(false);
  let explainBtn = $state<HTMLButtonElement | null>(null);
  let explainPop = $state<HTMLDivElement | null>(null);
  let explainTop = $state(0);
  let explainLeft = $state(0);
  const explainSnapshot = $derived(focusedCommit ? focusedCommit.snapshot : $compareSnapshot);
  const explainDisabled = $derived(
    !explainSnapshot || explainSnapshot.loading || !!explainSnapshot.error || explainSnapshot.files.length === 0,
  );

  function placeExplainConfirm() {
    const rect = explainBtn?.getBoundingClientRect();
    if (!rect) return;
    explainTop = rect.bottom + 6;
    explainLeft = Math.max(8, Math.min(rect.left, window.innerWidth - 240));
  }

  function toggleExplainConfirm() {
    if (explainDisabled) return;
    explainConfirm = !explainConfirm;
    if (explainConfirm) placeExplainConfirm();
  }

  function confirmExplainDiff() {
    explainConfirm = false;
    requestOpenChat('Explain this diff.', $t('shell.compare.explainTitle'), {
      send: true,
      explainDiff: true,
      mentions: [compareChatMention()],
    });
  }

  $effect(() => {
    if (!explainConfirm) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (explainBtn?.contains(target) || explainPop?.contains(target)) return;
      explainConfirm = false;
    };
    window.addEventListener('pointerdown', onPointer);
    return () => window.removeEventListener('pointerdown', onPointer);
  });

  const compareLineTotals = $derived.by(() => {
    let added = 0;
    let deleted = 0;
    for (const stat of Object.values(compareStatMap)) {
      added += stat.added;
      deleted += stat.deleted;
    }
    return { added, deleted };
  });

  function onGitCompare() {
    void openBranchCompare().catch((error: unknown) => reportToastError(onToast, error));
  }

  function onMergeResolve() {
    if ($conflictMode) {
      closeMergeResolver();
      return;
    }
    clearCompare();
    if ($ui.openTabs.includes(COMPARE_TAB)) closeFileTab(COMPARE_TAB);
    void openMergeResolver().catch((error: unknown) => reportToastError(onToast, error));
  }

  function clamp(n: number, min: number, max: number) {
    return Math.min(Math.max(n, min), max);
  }

  function detachResizeListeners() {
    if (!resizeListening) return;
    window.removeEventListener('pointermove', onResizeMove, true);
    window.removeEventListener('pointerup', onResizeEnd, true);
    window.removeEventListener('pointercancel', onResizeEnd, true);
    window.removeEventListener('blur', stopResize);
    resizeListening = false;
  }

  function stopResize() {
    const handle = resizeHandleEl;
    const pointerId = resizePointerId;
    resizing = null;
    resizePointerId = null;
    resizeHandleEl = null;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    detachResizeListeners();
    if (handle && pointerId != null) {
      try {
        if (handle.hasPointerCapture(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
      } catch {
        /* capture may already be gone */
      }
    }
  }

  function startResize(side: 'left' | 'right' | 'split', e: PointerEvent) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    stopResize();
    const target = e.currentTarget as HTMLElement;
    resizing = side;
    resizePointerId = e.pointerId;
    resizeHandleEl = target;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', onResizeMove, true);
    window.addEventListener('pointerup', onResizeEnd, true);
    window.addEventListener('pointercancel', onResizeEnd, true);
    window.addEventListener('blur', stopResize);
    resizeListening = true;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* window listeners still drive the session */
    }
  }

  function onResizeMove(e: PointerEvent) {
    if (!resizing || e.pointerId !== resizePointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      stopResize();
      return;
    }
    if (resizing === 'split') {
      if (!centerEl) return;
      const rect = centerEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = clamp((e.clientX - rect.left) / rect.width, 0.2, 0.8);
      ui.update((u) => ({ ...u, splitRatio: ratio }));
      return;
    }
    if (!ideEl) return;
    const rect = ideEl.getBoundingClientRect();
    if (resizing === 'left') {
      const leftWidth = clamp(e.clientX - rect.left, LEFT_MIN, sideMax(rect.width, LEFT_MIN));
      ui.update((u) => ({ ...u, leftWidth }));
    } else {
      const rightWidth = clamp(rect.right - e.clientX, RIGHT_MIN, sideMax(rect.width, RIGHT_MIN));
      ui.update((u) => ({ ...u, rightWidth }));
    }
  }

  function onResizeEnd(e: PointerEvent) {
    if (e.pointerId !== resizePointerId) return;
    stopResize();
  }

  function allowsSelectAll(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return !!target.closest('.cm-editor, .xterm, input, textarea, [contenteditable="true"]');
  }

  function isForeignTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.closest('.cm-editor')) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return target.isContentEditable;
  }

  function toggleLeftPanel() {
    ui.update((u) => ({ ...u, leftVisible: !u.leftVisible }));
  }

  function toggleRightPanel() {
    ui.update((u) => ({ ...u, rightVisible: !u.rightVisible }));
  }

  function toggleEditorPanel() {
    ui.update((u) => ({ ...u, editorVisible: !u.editorVisible }));
  }

  function toggleTerminalPanel() {
    ui.update((u) => ({ ...u, terminalVisible: !u.terminalVisible }));
  }

  let buttonMenuOpen = $state(false);
  let buttonMenuX = $state(0);
  let buttonMenuY = $state(0);
  let wsNameBtn = $state<HTMLButtonElement | null>(null);

  const headerButtons = $derived(buttonScripts($automationPrefs));
  let makefileTargets = $state<string[]>([]);
  let taskfileTasks = $state<string[]>([]);

  const rootFileNames = $derived($treeStore.filter((node) => node.kind === 'file').map((node) => node.name));
  let projectTasksGen = 0;

  async function refreshProjectTasks() {
    const gen = ++projectTasksGen;
    const prefs = $automationPrefs;
    const fs = getWorkspace();
    const makeName = prefs.enabled && prefs.useMakefile ? rootMakefileName(rootFileNames) : null;
    const taskName = prefs.enabled && prefs.useTaskfile ? rootTaskfileName(rootFileNames) : null;
    let nextMake: string[] = [];
    let nextTask: string[] = [];
    if (makeName && fs) {
      try {
        nextMake = parseMakefileTargets(await fs.readFile(makeName));
      } catch {
        nextMake = [];
      }
    }
    if (gen !== projectTasksGen) return;
    if (taskName && fs) {
      try {
        nextTask = parseTaskfileTasks(await fs.readFile(taskName));
      } catch {
        nextTask = [];
      }
    }
    if (gen !== projectTasksGen) return;
    makefileTargets = nextMake;
    taskfileTasks = nextTask;
  }

  $effect(() => {
    void $automationPrefs.enabled;
    void $automationPrefs.useMakefile;
    void $automationPrefs.useTaskfile;
    void rootFileNames;
    void refreshProjectTasks();
  });

  const buttonMenuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [];
    if (headerButtons.length) {
      items.push({ kind: 'info', id: 'automation-label', label: $t('shell.project.automation') });
      items.push(
        ...headerButtons.map((script) => ({
          id: script.id,
          label: script.name,
          onclick: () => requestAutomationRun({ script, path: script.target }),
        })),
      );
    }
    const groups: MenuItem[] = [];
    if (makefileTargets.length) {
      groups.push({
        kind: 'submenu',
        id: 'makefile',
        label: 'Makefile',
        items: makefileTargets.map((target, index) => ({
          id: `make-${index}`,
          label: target,
          onclick: () => void runProjectTask(makeTargetCommand(target), `make ${target}`),
        })),
      });
    }
    if (taskfileTasks.length) {
      groups.push({
        kind: 'submenu',
        id: 'taskfile',
        label: 'Taskfile',
        items: taskfileTasks.map((name, index) => ({
          id: `task-${index}`,
          label: name,
          onclick: () => void runProjectTask(taskCommand(name), `task ${name}`),
        })),
      });
    }
    if (items.length && groups.length) items.push({ kind: 'sep', id: 'project-tasks-sep' });
    items.push(...groups);
    if ($hasGitStore) {
      if (items.length) items.push({ kind: 'sep', id: 'git-sep' });
      items.push(
        { kind: 'info', id: 'git-label', label: 'Git' },
        { id: 'git-compare', label: $t('shell.project.compare'), onclick: onGitCompare },
        {
          id: 'git-conflicts',
          label: $t('shell.project.resolveConflicts'),
          icon: $conflictMode ? X : undefined,
          onclick: onMergeResolve,
        },
        {
          id: 'git-search',
          label: $t('shell.project.commitSearch'),
          onclick: () => openCommitSearchTab(),
        },
      );
    }
    return items;
  });

  const projectMenuOpen = $derived(
    headerButtons.length > 0 || makefileTargets.length > 0 || taskfileTasks.length > 0 || $hasGitStore,
  );

  async function runProjectTask(command: string, title: string) {
    const message = await runRootCommand(command, title);
    if (message) onToast(message);
  }

  async function toggleButtonMenu() {
    if (buttonMenuOpen) {
      buttonMenuOpen = false;
      return;
    }
    await refreshProjectTasks();
    const rect = wsNameBtn?.getBoundingClientRect();
    if (!rect) return;
    buttonMenuX = rect.left;
    buttonMenuY = rect.bottom + 4;
    buttonMenuOpen = true;
  }
</script>

<div
  class="ide"
  class:left-collapsed={!$ui.leftVisible}
  class:right-collapsed={!$ui.rightVisible}
  class:editor-collapsed={!$ui.editorVisible}
  bind:this={ideEl}
  style:--ide-left="{$ui.leftWidth}px"
  style:--ide-right="{$ui.rightWidth}px"
  style:--ide-left-col={$ui.leftVisible ? `${$ui.leftWidth}px` : '28px'}
  style:--ide-right-col={$ui.rightVisible ? `${$ui.rightWidth}px` : '28px'}
  style:--ide-files-row={$ui.leftVisible ? '180px' : '28px'}
  style:--ide-chat-row={$ui.rightVisible ? '280px' : '28px'}
  style:--ide-term-row={$ui.terminalVisible ? `${$ui.terminalHeight}px` : '0px'}
>
  <header class="top">
    <MainMenu
      recentCloud={recentCloudProjects}
      recentLocal={recentLocalProjects}
      recentFiles={$recentFiles}
      workspaceMode={$workspaceMode}
      cloudProjectId={$cloudProjectId}
      {savingCloud}
      {canSaveFile}
      onOpenFolder={onBrandChangeProject}
      onOpenCloud={onBrandOpenCloud}
      onOpenRecent={onBrandOpenRecent}
      onOpenRecentFile={(file) => void onBrandOpenRecentFile(file)}
      onSaveFile={() => void onBrandSaveFile()}
      onSaveProject={() => void onBrandSaveProject()}
      onImportCloud={() => void onBrandImportCloud()}
      onSyncCloud={() => void onBrandSyncCloud()}
      onReloadCloud={() => void onBrandReloadCloud()}
      onExportArchive={() => void onBrandExportArchive()}
      onExportProject={() => void onBrandExportProject()}
      onShare={onBrandShare}
      onCloseProject={onBrandCloseProject}
      onReloadProject={() => void onBrandReloadProject()}
      onQuit={() => void onBrandQuit()}
      onSettings={onBrandSettings}
      onAbout={onBrandAbout}
      onReport={onBrandReport}
      onToggleTerminal={toggleTerminalPanel}
    />
    <div class="ws">
      {#if projectMenuOpen}
        <button
          class="ws-name ws-name-menu"
          type="button"
          title={$t('shell.project.actions')}
          aria-label={$t('shell.project.actions')}
          aria-expanded={buttonMenuOpen}
          aria-haspopup="menu"
          bind:this={wsNameBtn}
          onclick={toggleButtonMenu}
        >
          <span>{shownProjectName}</span>
          <ChevronDown size={14} />
        </button>
      {:else}
        <span class="ws-name">{shownProjectName}</span>
      {/if}
      {#if focusedCommit}
        <span class="compare-commit" title={focusedCommit.label}>{focusedCommit.label}</span>
        <CompareCountRing snapshot={focusedCommit.snapshot} stats={focusedCommit.stats} />
        <button
          class="btn btn-ghost btn-sm icon"
          type="button"
          title={$t('shell.compare.refresh')}
          aria-label={$t('shell.compare.refresh')}
          disabled={focusedCommit.snapshot?.loading}
          onclick={() => refreshCommitDiff(focusedCommit.oid)}
        >
          <RefreshCw size={14} />
        </button>
      {:else if $compareMode?.kind === 'branches' || $compareMode?.kind === 'worktree'}
        {@const mode = $compareMode}
        {@const names = $compareBranchList?.names ?? []}
        <div class="compare-refs">
          <div class="compare-modes" role="group" aria-label={$t('shell.compare.mode')}>
            <button
              type="button"
              class:on={mode.kind === 'branches'}
              aria-pressed={mode.kind === 'branches'}
              onclick={() => setCompareScope('committed')}
            >
              {$t('shell.compare.commits')}
            </button>
            <button
              type="button"
              class:on={mode.kind === 'worktree' && mode.scope === 'modified'}
              aria-pressed={mode.kind === 'worktree' && mode.scope === 'modified'}
              onclick={() => setCompareScope('modified')}
            >
              {$t('shell.compare.changed')}
            </button>
            <button
              type="button"
              class:on={mode.kind === 'worktree' && mode.scope === 'staged'}
              aria-pressed={mode.kind === 'worktree' && mode.scope === 'staged'}
              onclick={() => setCompareScope('staged')}
            >
              {$t('shell.compare.index')}
            </button>
          </div>
          {#if mode.kind === 'branches'}
            <BranchCombobox
              label={$t('shell.compare.sourceBranch')}
              value={mode.source}
              {names}
              onChange={(name) => setCompareBranches(name, mode.target)}
            />
            <span aria-hidden="true">→</span>
            <BranchCombobox
              label={$t('shell.compare.targetBranch')}
              value={mode.target}
              {names}
              onChange={(name) => setCompareBranches(mode.source, name)}
            />
          {/if}
          <CompareCountRing />
          <span class="compare-totals">
            <span class="compare-add">+{compareLineTotals.added}</span>
            <span class="compare-del">−{compareLineTotals.deleted}</span>
          </span>
          <button
            class="btn btn-ghost btn-sm icon"
            type="button"
            title={$t('shell.compare.refresh')}
            aria-label={$t('shell.compare.refresh')}
            disabled={$compareSnapshot?.loading}
            onclick={() => refreshCompare()}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      {:else if $hasGitStore && $currentBranchStore}
        <span class="git-branch" title={$currentBranchStore}>
          <GitBranch size={14} />
          <span>{$currentBranchStore}</span>
        </span>
      {/if}
      {#if $compareMode || focusedCommit}
        <DiffModeToggle mode={$ui.diffViewMode} onChange={setDiffViewMode} />
        <button
          class="btn btn-ghost btn-sm icon"
          class:active={explainConfirm}
          type="button"
          title={$t('shell.compare.explain')}
          aria-label={$t('shell.compare.explain')}
          aria-expanded={explainConfirm}
          disabled={explainDisabled}
          bind:this={explainBtn}
          onclick={toggleExplainConfirm}
        >
          <CircleHelp size={14} />
        </button>
      {/if}
      {#if breadcrumbs.length}
        <nav class="breadcrumb" aria-label={$t('shell.nav.currentFile')}>
          {#if isFolderTab(focusedTab) || isFolderSearchTab(focusedTab)}
            <span class="bc-icon" aria-hidden="true"><Folder size={13} /></span>
          {:else if isCommitDiffTab(focusedTab)}
            <span class="bc-icon" aria-hidden="true"><GitCommitHorizontal size={13} /></span>
          {:else if isCommitSearchTab(focusedTab) || isReferencesTab(focusedTab)}
            <span class="bc-icon" aria-hidden="true"><Search size={13} /></span>
          {:else if isDbTab(focusedTab) || isDdlTab(focusedTab)}
            <span class="bc-icon" aria-hidden="true"><Database size={13} /></span>
          {:else}
            <span class="bc-sep" aria-hidden="true">/</span>
          {/if}
          {#each breadcrumbs as crumb, i (i)}
            {#if i > 0}
              <span class="bc-sep" aria-hidden="true">/</span>
            {/if}
            <span class="bc-item" class:last={crumb.last} title={crumb.label}>{crumb.label}</span>
          {/each}
        </nav>
      {/if}
    </div>
    {#if explainConfirm}
      <div
        class="explain-confirm"
        role="dialog"
        aria-label={$t('shell.compare.explainConfirm')}
        style:top="{explainTop}px"
        style:left="{explainLeft}px"
        bind:this={explainPop}
      >
        <p>{$t('shell.compare.explainConfirm')}</p>
        <div class="explain-confirm-actions">
          <button class="btn btn-ghost btn-sm" type="button" onclick={() => (explainConfirm = false)}>
            {$t('shell.action.cancel')}
          </button>
          <button class="btn btn-sm" type="button" onclick={confirmExplainDiff}>
            {$t('shell.action.confirm')}
          </button>
        </div>
      </div>
    {/if}
    {#if $jumpHistory.length > 0 && !$ui.jumpNavHidden}
      <div class="jump-nav" aria-label={$t('shell.nav.jumpHistory')}>
        <button
          class="jump-nav-btn"
          type="button"
          title={$t('shell.nav.back')}
          aria-label={$t('shell.nav.back')}
          disabled={$jumpHistory.index <= 0}
          onclick={() => void goBack()}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          class="jump-nav-btn"
          type="button"
          title={$t('shell.nav.forward')}
          aria-label={$t('shell.nav.forward')}
          disabled={$jumpHistory.index < 0 || $jumpHistory.index >= $jumpHistory.length - 1}
          onclick={() => void goForward()}
        >
          <ArrowRight size={14} />
        </button>
        <button
          class="jump-nav-btn"
          type="button"
          title={$t('shell.nav.clearHistory')}
          aria-label={$t('shell.nav.clearHistory')}
          onclick={clearJumpHistory}
        >
          <X size={14} />
        </button>
      </div>
    {/if}
    <div class="search-group">
      <SearchIndexIndicator />
      <EmbeddingIndexIndicator />
      {#if $searchRules.enabled}
        <ProjectSearch onOpen={openPath} />
      {:else}
        <div class="auth-spacer" aria-hidden="true"></div>
      {/if}
    </div>
    <div class="auth-slot">
      {#if $authState.status === 'authenticated' && $authState.user && $productFeatures.profile}
        {#if isDesktop()}
          <button class="btn btn-ghost btn-sm login-btn" type="button" onclick={() => void openExternalProfile()}>
            <User size={14} />
            <span class="login-label">{$t('shell.action.profile')}</span>
          </button>
        {:else}
          <a class="btn btn-ghost btn-sm login-btn" href="/profile/" target="_blank" rel="noopener noreferrer">
            <User size={14} />
            <span class="login-label">{$t('shell.action.profile')}</span>
          </a>
        {/if}
      {:else if $authState.status !== 'loading'}
        <ProductLoginButton variant="toolbar" onLogin={openLogin} />
      {/if}
      <button
        class="btn btn-ghost btn-sm settings-btn"
        class:active={$settingsMenuOpen}
        type="button"
        title={$t('shell.action.settings')}
        aria-label={$t('shell.action.settings')}
        use:melt={$settingsMenuTrigger}
      >
        <Settings size={14} />
      </button>
      {#if $settingsMenuOpen}
        <div class="panel-actions-menu settings-menu" use:melt={$settingsMenu}>
          {#each SETTINGS_MENU_SECTIONS as section (section.id)}
            <div
              class="panel-actions-menu-item"
              use:melt={$settingsMenuItem}
              onclick={() => openSettingsTab(section.id)}
            >
              <span>{section.label}</span>
            </div>
          {/each}
          {#if restartableLsp.length > 0}
            <div class="settings-menu-sep" role="separator"></div>
            <div class="settings-menu-label">{$t('shell.settings.lsp')}</div>
            {#each restartableLsp as lang (lang.id)}
              <div
                class="panel-actions-menu-item"
                use:melt={$settingsMenuItem}
                onclick={() => void restartLanguage(lang.id).catch(() => undefined)}
              >
                <span>{$t('shell.settings.restart', { name: lspRestartLabel(lang.label) })}</span>
              </div>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  </header>

  <aside class="left" class:collapsed={!$ui.leftVisible}>
    <button
      class="panel-rail"
      type="button"
      title={$t('shell.nav.showFiles')}
      aria-label={$t('shell.nav.showFiles')}
      tabindex={$ui.leftVisible ? -1 : 0}
      onclick={toggleLeftPanel}
    >
      <PanelLeft size={14} />
    </button>
    <div class="panel-body">
      <div class="file-panel">
        <nav class="file-rail" aria-label={$t('shell.nav.files')}>
          <button
            class="file-rail-btn panel-hide"
            type="button"
            title={$t('shell.nav.hideFiles')}
            aria-label={$t('shell.nav.hideFiles')}
            onclick={toggleLeftPanel}
          >
            <PanelLeftClose size={14} />
          </button>
          <button
            class="file-rail-btn"
            class:active={sidebarSearchOpen}
            type="button"
            title={searchRailLabel}
            aria-label={searchRailLabel}
            aria-keyshortcuts="Control+Shift+F"
            aria-pressed={sidebarSearchOpen}
            onclick={toggleSidebarSearch}
          >
            <Search size={14} />
          </button>
          <button
            class="file-rail-btn"
            type="button"
            title={refreshRailLabel}
            aria-label={refreshRailLabel}
            disabled={refreshingTree}
            onclick={() => void onRefreshTree()}
          >
            <RefreshCw size={14} />
          </button>
          <button
            class="file-rail-btn"
            class:active={changedOnly}
            type="button"
            title={$t('shell.nav.changedOnly')}
            aria-label={$t('shell.nav.changedOnly')}
            aria-pressed={changedOnly}
            onclick={() => (changedOnly = !changedOnly)}
          >
            <GitCompare size={14} />
          </button>
          <button
            class="file-rail-btn"
            type="button"
            title={$t('shell.nav.collapseAll')}
            aria-label={$t('shell.nav.collapseAll')}
            onclick={collapseTree}
          >
            <FoldVertical size={14} />
          </button>
          <button
            class="file-rail-btn"
            type="button"
            title={$t('shell.nav.revealActive')}
            aria-label={$t('shell.nav.revealActive')}
            onclick={revealActive}
          >
            <Crosshair size={14} />
          </button>
          <button
            class="file-rail-btn"
            class:active={nameFilterOpen}
            type="button"
            title={nameFilterOpen ? $t('shell.nav.hideFilter') : $t('shell.nav.nameFilter')}
            aria-label={nameFilterOpen ? $t('shell.nav.hideFilter') : $t('shell.nav.nameFilter')}
            aria-pressed={nameFilterOpen}
            onclick={toggleTreeNameFilter}
          >
            <Filter size={14} />
          </button>
          <button
            class="file-rail-btn"
            class:active={$ui.terminalVisible}
            type="button"
            title={terminalRailLabel}
            aria-label={terminalRailLabel}
            aria-pressed={$ui.terminalVisible}
            onclick={toggleTerminalPanel}
          >
            <Terminal size={14} />
          </button>
          {#if isDesktop() && $dbConnections.length}
            <button
              class="file-rail-btn"
              class:active={sidebarDbOpen}
              type="button"
              title={$t('shell.nav.databases')}
              aria-label={$t('shell.nav.databases')}
              aria-pressed={sidebarDbOpen}
              onclick={toggleDbSidebar}
            >
              <Database size={14} />
            </button>
          {/if}
          {#if isDesktop() && $sshConnections.length}
            <button
              class="file-rail-btn"
              class:active={sidebarSshOpen}
              type="button"
              title={$t('shell.nav.connections')}
              aria-label={$t('shell.nav.connections')}
              aria-pressed={sidebarSshOpen}
              onclick={toggleSshSidebar}
            >
              <Server size={14} />
            </button>
          {/if}
        </nav>
        <div class="file-main">
          {#if sidebarSearchOpen || ($productChrome && $workspaceMode === 'cloud' && $cloudProjectId)}
            <div class="panel-title">
              <span class="panel-title-label">
                {#if sidebarSearchOpen}
                  <span class="search-heading">{$t('shell.action.search')}</span>
                {:else}
                  <span class="cloud-badge" title={$t('shell.cloud.badgeTitle')}>
                    <Cloud size={14} /> {$t('shell.cloud.badge')}{$cloudDirty ? ' •' : ''}
                  </span>
                {/if}
              </span>
            </div>
          {/if}
          <div class="scroll tree-stack">
            {#if $conflictMode}
              <div class="tree-layer stacked" class:off={sidebarSearchOpen || sidebarDbOpen || sidebarSshOpen}>
                <MergeConflictFileTree
                  bind:this={mergeTree}
                  {onToast}
                  onNameFilterOpen={(open) => (nameFilterOpen = open)}
                />
              </div>
            {:else}
              {#if compareTreeMounted}
                <div class="tree-layer stacked" class:off={!compareTreeVisible || sidebarSearchOpen || sidebarDbOpen || sidebarSshOpen}>
                  <CompareFileTree
                    bind:this={compareTree}
                    oid={focusedCommitOid}
                    {onToast}
                    onNameFilterOpen={(open) => (nameFilterOpen = open)}
                  />
                </div>
              {/if}
              <div class="tree-layer stacked" class:off={compareTreeVisible || sidebarSearchOpen || sidebarDbOpen || sidebarSshOpen}>
                <FileTree
                  bind:this={fileTree}
                  nodes={$treeStore}
                  {changedOnly}
                  onOpen={openPath}
                  {onConfirm}
                  {onToast}
                  onNameFilterOpen={(open) => (nameFilterOpen = open)}
                />
              </div>
            {/if}
            <div class="tree-layer stacked search-layer" class:off={!sidebarSearchOpen}>
              <SidebarSearch bind:this={sidebarSearch} onOpen={openPath} />
            </div>
            {#if isDesktop() && $dbConnections.length}
              <div class="tree-layer stacked db-layer" class:off={!sidebarDbOpen || sidebarSearchOpen || sidebarSshOpen}>
                <DatabaseSidebar activeConnectionId={activeDbConnectionId} />
              </div>
            {/if}
            {#if isDesktop() && $sshConnections.length}
              <div class="tree-layer stacked db-layer" class:off={!sidebarSshOpen || sidebarSearchOpen}>
                <RemoteFileTree {onToast} />
              </div>
            {/if}
          </div>
        </div>
      </div>
    </div>
    <div
      class="resize-handle"
      class:active={resizing === 'left'}
      role="separator"
      aria-orientation="vertical"
      aria-label={$t('shell.nav.resizeFiles')}
      aria-valuenow={$ui.leftWidth}
      aria-valuemin={LEFT_MIN}
      aria-valuemax={sideMax(ideEl?.clientWidth ?? $ui.leftWidth * 2, LEFT_MIN)}
      onpointerdown={(e) => startResize('left', e)}
    ></div>
  </aside>

  <ContextMenu
    open={buttonMenuOpen}
    x={buttonMenuX}
    y={buttonMenuY}
    items={buttonMenuItems}
    anchor={wsNameBtn}
    onClose={() => (buttonMenuOpen = false)}
  />

  <main class="center" class:collapsed={!$ui.editorVisible}>
    <button
      class="panel-rail"
      type="button"
      title={$t('shell.nav.showEditor')}
      aria-label={$t('shell.nav.showEditor')}
      tabindex={$ui.editorVisible ? -1 : 0}
      onclick={toggleEditorPanel}
    >
      <PanelLeft size={14} />
    </button>
    <div class="panel-body">
    <div
      class="editor-stack"
      class:split={isSplit}
      bind:this={centerEl}
      style:--split-ratio={$ui.splitRatio}
    >
    <EditorPane
      pane="main"
      tabs={$ui.openTabs}
      activeTab={$ui.activeTab}
      focused={$ui.focusedPane === 'main'}
      onOpenFile={openPath}
      {onConfirm}
      {onToast}
      onRevealInTree={revealInTree}
    />
    {#if $ui.split}
      <div
        class="split-handle"
        class:active={resizing === 'split'}
        role="separator"
        aria-orientation="vertical"
        aria-label={$t('shell.nav.resizeEditor')}
        onpointerdown={(e) => startResize('split', e)}
      ></div>
      <EditorPane
        pane="split"
        tabs={$ui.split.tabs}
        activeTab={$ui.split.active}
        focused={$ui.focusedPane === 'split'}
        onOpenFile={openPath}
        {onConfirm}
        {onToast}
        onRevealInTree={revealInTree}
      />
    {/if}
    </div>
    {#if visibleGitHistory}
      {@const target = visibleGitHistory}
      <div
        class="history-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label={$t('shell.nav.resizeHistory')}
        onpointerdown={startHistoryResize}
      ></div>
      <div class="history-dock" style:height="{historyHeight}px">
        {#if target.kind === 'file'}
          <GitHistoryPanel path={target.path} onClose={closeGitHistory} {onToast} />
        {:else}
          <GitLineHistoryPanel path={target.path} line={target.line} onClose={closeGitHistory} {onToast} />
        {/if}
      </div>
    {/if}
    </div>
  </main>

  <aside class="right" class:collapsed={!$ui.rightVisible}>
    <div
      class="resize-handle left-edge"
      class:active={resizing === 'right'}
      role="separator"
      aria-orientation="vertical"
      aria-label={$t('shell.nav.resizeChat')}
      aria-valuenow={$ui.rightWidth}
      aria-valuemin={RIGHT_MIN}
      aria-valuemax={sideMax(ideEl?.clientWidth ?? $ui.rightWidth * 2, RIGHT_MIN)}
      onpointerdown={(e) => startResize('right', e)}
    ></div>
    <button
      class="panel-rail"
      type="button"
      title={$t('shell.nav.showChat')}
      aria-label={$t('shell.nav.showChat')}
      tabindex={$ui.rightVisible ? -1 : 0}
      onclick={toggleRightPanel}
    >
      <PanelRight size={14} />
    </button>
    <div class="panel-body">
      <ChatPanel {onConfirm} onOpenFile={openPath} {onToast} onTogglePanel={toggleRightPanel} />
    </div>
  </aside>

  {#if terminalSlotMounted}
    <div
      class="term-slot"
      class:hidden={!$ui.terminalVisible}
      aria-hidden={!$ui.terminalVisible || undefined}
      inert={!$ui.terminalVisible}
    >
      <TerminalPanel />
    </div>
  {/if}

  <nav class="mobile-tabs" aria-label={$t('shell.nav.panels')}>
    <label>
      <input id="mobile-pane-files" type="radio" name="mobile-pane" />
      {$t('shell.nav.filesTab')}
    </label>
    <label>
      <input id="mobile-pane-editor" type="radio" name="mobile-pane" />
      {$t('shell.nav.editorTab')}
      {#if editorTabCount}
        <span class="mobile-tab-count">{editorTabCount}</span>
      {/if}
    </label>
    <label>
      <input id="mobile-pane-chat" type="radio" name="mobile-pane" />
      {$t('shell.nav.agentsTab')}
    </label>
  </nav>
</div>

<Dialog
  open={$sshHostPrompt != null}
  title={$sshHostPrompt?.changed ? $t('modules.ssh.hostKeyChangedTitle') : $t('modules.ssh.hostKeyTitle')}
  onClose={() => settleSshHostTrust(false)}
>
  {#if $sshHostPrompt}
    <p>
      {$sshHostPrompt.changed
        ? $t('modules.ssh.hostKeyChangedBody', {
            host: $sshHostPrompt.host,
            port: $sshHostPrompt.port,
            fingerprint: $sshHostPrompt.fingerprint,
          })
        : $t('modules.ssh.hostKeyBody', {
            host: $sshHostPrompt.host,
            port: $sshHostPrompt.port,
            fingerprint: $sshHostPrompt.fingerprint,
          })}
    </p>
    <div class="dialog-actions">
      <button class="btn btn-ghost" type="button" onclick={() => settleSshHostTrust(false)}>{$t('shell.action.cancel')}</button>
      {#if !$sshHostPrompt.changed}
        <button class="btn" type="button" onclick={() => settleSshHostTrust(true)}>{$t('modules.ssh.hostKeyAccept')}</button>
      {/if}
    </div>
  {/if}
</Dialog>

<Dialog
  open={cloudNameOpen}
  title={$t('shell.cloud.nameTitle')}
  openFocus="#cloud-project-name"
  onClose={() => finishCloudName(null)}
>
  <div class="field">
    <label for="cloud-project-name">{$t('shell.cloud.nameLabel')}</label>
    <input
      id="cloud-project-name"
      bind:value={cloudNameValue}
      maxlength="200"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      autocomplete="off"
      writingsuggestions="false"
      oninput={() => (cloudNameError = '')}
      onkeydown={(e) => {
        if (e.key === 'Enter') submitCloudName();
      }}
    />
  </div>
  {#if cloudNameError}
    <p class="cloud-name-error">{cloudNameError}</p>
  {/if}
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => finishCloudName(null)}>{$t('shell.action.cancel')}</button>
    <button class="btn" type="button" onclick={submitCloudName}>{$t('shell.action.save')}</button>
  </div>
</Dialog>

<Dialog open={windowChoiceOpen} title={$t('shell.window.title')} onClose={() => finishWindowChoice(null)}>
  <p>{$t('shell.window.body')}</p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => finishWindowChoice(null)}>{$t('shell.action.cancel')}</button>
    <button class="btn btn-ghost" type="button" onclick={() => finishWindowChoice('new')}>{$t('shell.window.new')}</button>
    <button class="btn" type="button" onclick={() => finishWindowChoice('here')}>{$t('shell.window.here')}</button>
  </div>
</Dialog>

<Dialog open={aboutOpen} title={$t('shell.menu.about')} onClose={() => (aboutOpen = false)}>
  <p class="about-lead">{$t('shell.about.lead')}</p>
  <p class="about-version">{buildMeta}</p>
  <div class="about-legal">
    <ProductSiteFooter />
  </div>
  <div class="about-actions">
    <button class="btn" type="button" onclick={() => (aboutOpen = false)}>{$t('shell.action.close')}</button>
  </div>
</Dialog>

{#if $productChrome}
  <Dialog open={reportOpen} title={$t('shell.report.title')} onClose={() => (reportOpen = false)}>
    <p class="report-lead">
      {$t('shell.report.leadBefore')} <b>({buildMeta})</b>.
      <br>{$t('shell.report.channels')}
    </p>
    <div class="report-channels">
      <ProductSupportChannels />
    </div>
    <div class="about-actions">
      <button class="btn" type="button" onclick={() => (reportOpen = false)}>{$t('shell.action.close')}</button>
    </div>
  </Dialog>
{/if}

{#if !isDesktop()}
  <Dialog open={loginOpen} title={$t('shell.login.title')} onClose={() => (loginOpen = false)}>
    <LoginPanel next="/" onSuccess={() => (loginOpen = false)} />
  </Dialog>
{/if}

{#if $productChrome}
  <Dialog open={shareOpen} title={$t('shell.action.share')} onClose={() => (shareOpen = false)}>
    <p class="share-warn">{$t('shell.share.warn')}</p>
    {#if shareUrl}
      <div class="share-row">
        <input
          class="share-url"
          readonly
          value={shareUrl}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
        />
        <button
          class="btn btn-ghost share-copy"
          type="button"
          aria-label={$t('shell.action.copy')}
          title={$t('shell.action.copy')}
          disabled={shareBusy}
          onclick={() => void copyShareLink()}
        >
          <Copy size={16} />
        </button>
      </div>
      <p class="share-ttl">{$t('shell.share.ttl', { minutes: shareMinutes })}</p>
    {:else}
      <div class="about-actions share-actions">
        <button class="btn" type="button" disabled={shareBusy} onclick={() => void copyShareLink()}>
          {$t('shell.action.share')}
        </button>
      </div>
    {/if}
  </Dialog>

  <CloudProjectsModal
    open={cloudModalOpen}
    onClose={() => (cloudModalOpen = false)}
    onOpen={(p) => void handleOpenCloud(p)}
    onDownload={(p) => void handleDownloadCloud(p)}
    onToast={onToast}
  />
{/if}

<AutomationRunHost {onToast} />

{#if $syncProgress || downloading}
  <div class="sync-overlay" role="status" aria-live="polite">
    <div class="sync-card">
      <CloudUpload size={20} />
      <div class="sync-text">
        {#if downloading}
          {$t('shell.sync.downloading')}
        {:else}
          {$syncProgress?.message ?? $t('shell.sync.syncing')}
        {/if}
      </div>
      {#if $syncProgress && $syncProgress.totalBytes > 0}
        <div class="sync-bar">
          <div
            class="sync-bar-fill"
            style:width="{Math.min(100, Math.round(($syncProgress.doneBytes / $syncProgress.totalBytes) * 100))}%"
          ></div>
        </div>
        <div class="sync-pct">
          {Math.min(100, Math.round(($syncProgress.doneBytes / $syncProgress.totalBytes) * 100))}%
        </div>
      {:else}
        <div class="sync-bar indeterminate"><div class="sync-bar-fill"></div></div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .ide {
    height: 100%;
    display: grid;
    grid-template-columns: minmax(0, var(--ide-left-col)) minmax(0, 1fr) minmax(0, var(--ide-right-col));
    grid-template-rows: 48px minmax(0, 1fr) var(--ide-term-row, 0px);
    grid-template-areas:
      'top top top'
      'files editor chat'
      'term term term';
    overflow: hidden;
  }

  .ide.editor-collapsed {
    grid-template-columns: minmax(0, var(--ide-left-col)) 28px minmax(0, 1fr);
  }

  .ide.editor-collapsed.right-collapsed {
    grid-template-columns: minmax(0, var(--ide-left-col)) 28px 28px;
  }

  .top {
    grid-area: top;
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0 0.85rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .ws {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex: 1;
    color: var(--fg-muted);
    font-size: 0.85rem;
    min-width: 0;
    overflow: hidden;
  }

  .explain-confirm {
    position: fixed;
    z-index: 80;
    width: max-content;
    max-width: min(18rem, calc(100vw - 1rem));
    padding: 0.55rem 0.7rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.75rem;
    line-height: 1.45;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .explain-confirm p {
    margin: 0;
  }

  .explain-confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.35rem;
  }

  .jump-nav {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    flex-shrink: 0;
  }

  .jump-nav-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .jump-nav-btn:hover:not(:disabled) {
    background: var(--bg-hover, rgba(255, 255, 255, 0.06));
    color: var(--fg);
  }

  .jump-nav-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .auth-slot {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
    position: relative;
  }

  .settings-btn {
    padding: 0.3rem;
    border-radius: 8px;
  }

  .settings-btn.active {
    background: var(--bg-hover, rgba(255, 255, 255, 0.06));
    color: var(--fg);
  }

  .settings-menu {
    min-width: 14rem;
  }

  .settings-menu-sep {
    height: 1px;
    margin: 0.35rem 0.25rem;
    background: var(--border);
  }

  .settings-menu-label {
    padding: 0.25rem 0.55rem 0.1rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .search-group {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
    margin-left: auto;
  }

  .auth-spacer {
    flex-shrink: 0;
    margin-left: auto;
  }

  .login-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    text-decoration: none;
  }

  .ws-name {
    flex-shrink: 0;
    font-weight: 500;
    color: var(--fg);
  }

  .ws-name-menu {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    max-width: 16rem;
    min-width: 0;
    margin: 0 -0.3rem;
    padding: 0.15rem 0.3rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }

  .ws-name-menu span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ws-name-menu:hover,
  .ws-name-menu[aria-expanded='true'] {
    background: var(--bg-hover);
  }

  .ws-name-menu :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .git-branch {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 1;
    min-width: 0;
    max-width: 14rem;
    overflow: hidden;
    color: var(--fg);
    font-weight: 500;
  }

  .git-branch :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .git-branch span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .compare-refs {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .compare-modes {
    display: inline-flex;
    flex-shrink: 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }

  .compare-modes button {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 0.75rem;
    line-height: 1.2;
    padding: 0.28rem 0.5rem;
    cursor: pointer;
  }

  .compare-modes button + button {
    border-left: 1px solid var(--border);
  }

  .compare-modes button.on {
    background: var(--accent-muted);
    color: var(--fg);
  }

  .compare-totals {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin-left: 0.25rem;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.78rem;
    font-weight: 600;
  }

  .compare-add {
    color: var(--success);
  }

  .compare-del {
    color: var(--danger);
  }

  .compare-commit {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-weight: 500;
  }

  .breadcrumb {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .bc-sep {
    flex-shrink: 0;
    opacity: 0.45;
  }

  .bc-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .bc-item {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--fg-muted);
  }

  .bc-item.last {
    color: var(--fg);
    font-weight: 500;
  }

  .left {
    grid-area: files;
    position: relative;
    border-right: 1px solid var(--border);
    background: var(--bg-panel);
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .right {
    grid-area: chat;
    position: relative;
    z-index: 4;
    border-left: 1px solid var(--border);
    background: var(--bg-panel);
    min-width: 0;
    min-height: 0;
    overflow: visible;
    width: 100%;
    display: flex;
    flex-direction: column;
  }

  .right .panel-body {
    overflow: visible;
  }

  .panel-body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
  }

  .panel-rail {
    display: none;
    flex: 1;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 0;
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .panel-rail:hover {
    color: var(--fg);
    background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  }

  .left.collapsed .panel-body,
  .right.collapsed .panel-body,
  .center.collapsed .panel-body {
    display: none;
  }

  .left.collapsed .panel-rail,
  .right.collapsed .panel-rail,
  .center.collapsed .panel-rail {
    display: flex;
  }

  .center.collapsed {
    border-right: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .ide.editor-collapsed .right .resize-handle {
    display: none;
  }

  .left.collapsed .resize-handle,
  .right.collapsed .resize-handle {
    display: none;
  }

  .resize-handle {
    position: absolute;
    top: 0;
    right: -3px;
    width: 5px;
    height: 100%;
    z-index: 5;
    cursor: col-resize;
    touch-action: none;
  }

  .resize-handle.left-edge {
    right: auto;
    left: -3px;
  }

  .resize-handle:hover,
  .resize-handle.active {
    background: var(--accent);
    opacity: 0.45;
  }

  .center {
    grid-area: editor;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .editor-stack {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    overflow: hidden;
  }

  .editor-stack.split {
    grid-template-columns: minmax(0, calc(var(--split-ratio, 0.5) * 100%)) 6px minmax(0, 1fr);
  }

  .history-resize {
    height: 6px;
    cursor: row-resize;
    background: transparent;
    flex: 0 0 auto;
  }

  .history-resize:hover {
    background: var(--accent);
    opacity: 0.45;
  }

  .history-dock {
    flex: 0 0 auto;
    min-height: 0;
    border-top: 1px solid var(--border);
    overflow: hidden;
  }

  .split-handle {
    position: relative;
    width: 6px;
    margin: 0 -1px;
    cursor: col-resize;
    touch-action: none;
    background: transparent;
    z-index: 2;
  }

  .split-handle::after {
    content: '';
    position: absolute;
    inset: 0 2px;
    background: var(--border);
  }

  .split-handle:hover::after,
  .split-handle.active::after {
    background: var(--accent);
    opacity: 0.45;
  }

  .panel-title {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 0.15rem;
    padding: 0.35rem 0.45rem;
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-muted);
    border-bottom: 1px solid var(--border);
    min-width: 0;
  }

  .panel-title-label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    flex-shrink: 0;
  }

  .search-heading {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: normal;
    text-transform: none;
    color: var(--fg);
  }

  .cloud-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.7rem;
    font-weight: 500;
    color: var(--accent, #3b82f6);
    text-transform: none;
  }

  .local-badge {
    font-size: 0.7rem;
    font-weight: 500;
    color: var(--muted, #888);
    text-transform: none;
  }

  .sync-overlay {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: grid;
    place-items: center;
    background: rgba(0, 0, 0, 0.35);
  }

  .sync-card {
    min-width: min(360px, 90vw);
    padding: 1.25rem 1.5rem;
    border-radius: 12px;
    background: var(--bg-elevated, var(--bg));
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.65rem;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
  }

  .sync-text {
    font-size: 0.95rem;
  }

  .sync-bar {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: var(--border);
    overflow: hidden;
  }

  .sync-bar-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.2s ease;
  }

  .sync-bar.indeterminate .sync-bar-fill {
    width: 40%;
    animation: sync-indeterminate 1.1s ease-in-out infinite;
  }

  .sync-pct {
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  @keyframes sync-indeterminate {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(280%);
    }
  }

  .file-panel {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  .file-rail {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.15rem;
    flex-shrink: 0;
    width: 32px;
    padding: 0.25rem 0;
    border-right: 1px solid var(--border);
  }

  .file-rail-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .file-rail-btn:hover,
  .file-rail-btn:focus-visible,
  .file-rail-btn.active {
    color: var(--fg);
  }

  .file-rail-btn.active {
    background: var(--bg-elevated);
  }

  .file-rail-btn:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .file-rail-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .file-main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  .panel-actions-menu {
    z-index: 50;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 11rem;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
    text-transform: none;
    letter-spacing: normal;
  }

  .panel-actions-menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .panel-actions-menu-item[data-highlighted] {
    background: var(--accent-muted);
  }

  .cloud-name-error {
    margin: -0.35rem 0 0;
    font-size: 0.8rem;
    color: var(--danger);
  }

  .scroll {
    overflow: auto;
    flex: 1;
    padding: 0.35rem 0;
  }

  /* Два дерева сразу: скрытое не display:none, иначе сбрасывается scrollTop. */
  .scroll.tree-stack {
    position: relative;
    overflow: hidden;
    padding: 0;
  }

  .tree-layer.stacked {
    position: absolute;
    inset: 0;
    overflow: auto;
    padding: 0.35rem 0;
  }

  .tree-layer.off {
    visibility: hidden;
    pointer-events: none;
  }

  .tree-layer.search-layer,
  .tree-layer.db-layer {
    overflow: hidden;
    padding: 0;
  }

  .about-lead {
    margin: 0 0 0.75rem;
    color: var(--fg-muted);
    line-height: 1.5;
  }

  .share-warn {
    margin: 0;
    line-height: 1.5;
  }

  .share-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.85rem;
  }

  .share-url {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 0.85rem;
    padding: 0.4rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    color: inherit;
  }

  .share-copy {
    flex-shrink: 0;
    padding: 0.4rem 0.55rem;
  }

  .share-ttl {
    margin: 0.4rem 0 0;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .share-actions {
    margin-top: 1rem;
  }

  .about-version {
    margin: 0 0 0.75rem;
    font-size: 0.9rem;
    font-variant-numeric: tabular-nums;
    color: var(--fg);
  }

  .about-legal {
    margin: 0 0 1.25rem;
  }

  .about-actions {
    display: flex;
    justify-content: flex-end;
  }

  .report-lead {
    margin: 0 0 1.1rem;
    color: var(--fg-muted);
    line-height: 1.55;
    font-size: 0.9rem;
  }

  .report-channels {
    margin-bottom: 1.25rem;
  }

  .term-slot {
    grid-area: term;
    display: flex;
    min-width: 0;
    min-height: 0;
  }

  .term-slot.hidden {
    visibility: hidden;
    pointer-events: none;
    overflow: hidden;
  }

  .mobile-tabs {
    display: none;
  }

  @media (max-width: 960px) {
    .ide,
    .ide.editor-collapsed,
    .ide.editor-collapsed.right-collapsed {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 48px minmax(0, 1fr) var(--ide-term-row, 0px) auto;
      grid-template-areas:
        'top'
        'stage'
        'term'
        'tabs';
    }

    .term-slot {
      display: flex;
      min-height: 0;
    }

    .top {
      position: relative;
      z-index: 5;
      min-width: 0;
    }

    .left,
    .center,
    .right {
      grid-area: stage;
      visibility: hidden;
      pointer-events: none;
      z-index: 0;
      min-width: 0;
      min-height: 0;
      max-width: 100%;
    }

    .left,
    .center {
      overflow: hidden;
    }

    .ide:has(#mobile-pane-files:checked) .left,
    .ide:has(#mobile-pane-editor:checked) .center,
    .ide:has(#mobile-pane-chat:checked) .right,
    .ide:not(:has(input[name='mobile-pane']:checked)) .center {
      visibility: visible;
      pointer-events: auto;
      z-index: 1;
    }

    .resize-handle,
    .panel-rail,
    .left.collapsed .panel-rail,
    .right.collapsed .panel-rail,
    .center.collapsed .panel-rail,
    .ide.editor-collapsed .right .resize-handle,
    .panel-hide,
    .breadcrumb,
    :global(.login-label) {
      display: none;
    }

    .left.collapsed .panel-body,
    .right.collapsed .panel-body,
    .center.collapsed .panel-body {
      display: flex;
    }

    .center.collapsed {
      border-right: 0;
      background: transparent;
    }

    .login-btn {
      padding: 0.3rem;
      gap: 0;
      border-radius: 8px;
    }

    .mobile-tabs {
      display: grid;
      grid-area: tabs;
      grid-template-columns: 1fr 1fr 1fr;
      min-width: 0;
      border-top: 1px solid var(--border);
      background: var(--bg-elevated);
      padding-bottom: env(safe-area-inset-bottom);
    }

    .mobile-tabs label {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.35rem;
      padding: 0.7rem 0.4rem;
      border-top: 2px solid transparent;
      color: var(--fg-muted);
      font-size: 0.85rem;
      font-weight: 550;
      cursor: pointer;
    }

    .mobile-tab-count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 1.15rem;
      height: 1.15rem;
      padding: 0 0.28rem;
      border-radius: 999px;
      background: var(--accent-muted);
      color: var(--accent);
      font-size: 0.68rem;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      line-height: 1;
    }

    .mobile-tabs input {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: 0;
      padding: 0;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .mobile-tabs label:has(input:focus-visible) {
      outline: 1px solid var(--accent);
      outline-offset: -2px;
    }

    .ide:has(#mobile-pane-files:checked) .mobile-tabs label:has(#mobile-pane-files),
    .ide:has(#mobile-pane-editor:checked) .mobile-tabs label:has(#mobile-pane-editor),
    .ide:has(#mobile-pane-chat:checked) .mobile-tabs label:has(#mobile-pane-chat),
    .ide:not(:has(input[name='mobile-pane']:checked)) .mobile-tabs label:has(#mobile-pane-editor) {
      color: var(--accent);
      border-top-color: var(--accent);
    }
  }
</style>
