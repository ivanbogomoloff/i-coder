<script lang="ts">
  import { tick } from 'svelte';
  import { Crosshair, ExternalLink, Eye, FileDown, Folder, Database, GitCommitHorizontal, Globe, LayoutGrid, List, Minus, MoreHorizontal, PanelLeftClose, Plus, Search, Send, Workflow } from 'lucide-svelte';
  import { folderTabName, folderTabPath, isFolderTab } from '../lib/fs/folder-tab';
  import { folderSearchTabName } from '../lib/search/folder-search-tab';
  import type { FolderViewMode } from '../lib/types';
  import FolderView from './FolderView.svelte';
  import { appendMention } from '../lib/stores/composer';
  import { t } from '../lib/i18n';
  import { ui } from '../lib/stores/app';
  import { activeSessionId, chatSessions } from '../lib/stores/chat-sessions';
  import { cancelPlan } from '../lib/stores/plan';
  import { stopSession } from '../lib/agent/loop';
  import {
    openFiles,
    mediaPreviewEpoch,
    svgPreviewPaths,
    closeFileTab,
    closeOtherFileTabs,
    closeAllFileTabs,
    saveEditorFile,
    setFileEncoding,
    updateFileContent,
    isSettingsTab,
    isPlanTab,
    isVirtualTab,
    isCompareTab,
    isCommitDiffTab,
    isCommitSearchTab,
    isReferencesTab,
    isFolderSearchTab,
    closeWouldLoseDirty,
    closeManyWouldLoseDirty,
    openMdPreviewTab,
    openHtmlPreviewTab,
    openVizTab,
    PLAN_TAB,
    planTabSessionId,
    removeLegacyPlanTab,
    splitEditor,
    unsplitEditor,
    setPaneActiveTab,
    focusPane,
    tabReveal,
  } from '../lib/fs/editor';
  import { commitDiffs } from '../lib/git/commit-diff';
  import { gitPathStatusStore, hasGitStore } from '../lib/git/repo';
  import { commitDiffOid } from '../lib/git/commit-diff-id';
  import { isPasteMediaPath, isPasteTab, pasteMediaStore } from '../lib/fs/paste-tab';
  import { encodingLabel, FILE_ENCODINGS, lineEndingLabel } from '../lib/fs/text-encoding';
  import { imageEditStore } from '../lib/fs/image-edit';
  import type { EditorPaneId } from '../lib/types';
  import type { CaretPlace } from '../lib/editor/caret-memory';
  import { previewKind } from '../lib/editor/languages';
  import {
    MD_ZOOM_MAX,
    MD_ZOOM_MIN,
    MD_ZOOM_STEP,
    markdownZoom,
    markdownZooms,
    zoomMarkdown,
  } from '../lib/editor/markdown-zoom';
  import { pdfDocumentTitle } from '../lib/editor/pdf-title';
  import { renderMermaidIn } from '../lib/plan/mermaid';
  import { isHttpClientPath } from '../lib/http-client';
  import SwaggerImportDialog from './SwaggerImportDialog.svelte';
  import { convertSwaggerToHttp } from '../lib/http-client/swagger-import';
  import { convertPostmanToHttp } from '../lib/http-client/postman-import';
  import { fsStore, getWorkspace } from '../lib/fs/store';
  import { isDesktop } from '../lib/platform/detect';
  import { isRemoteTab, remoteTabBaseName, remoteTabRef } from '../lib/ssh/tab';
  import { connectionNameOf, connectionUploadLeaves } from '../lib/ssh/menu';
  import {
    externalPreviewKind,
    isBinaryMediaPath,
    isSvgPath,
    mediaViewerKind,
    openHtmlPreview,
    toAbsolutePath,
    workspaceRootOf,
  } from '../lib/fs/preview';
  import { openFileAtLine } from '../lib/editor/reveal';
  import { diffTabFilePath, isDiffTab } from '../lib/git/diff-id';
  import { diffTabs, diffTabTitle } from '../lib/git/diff-tab';
  import { compareChatMention, diffChatMention } from '../lib/git/chat-focus';
  import CodeEditor from './CodeEditor.svelte';
  import DiffEditor from './DiffEditor.svelte';
  import CompareView from './CompareView.svelte';
  import CommitSearchView from './CommitSearchView.svelte';
  import LspReferencesView from './LspReferencesView.svelte';
  import FolderSearchView from './FolderSearchView.svelte';
  import FilePreview from './FilePreview.svelte';
  import HtmlPreview from './HtmlPreview.svelte';
  import MediaPreview from './MediaPreview.svelte';
  import SettingsPanel from './SettingsPanel.svelte';
  import PlanPanel from './PlanPanel.svelte';
  import { get } from 'svelte/store';
  import HttpClientView from './HttpClientView.svelte';
  import DatabaseView from './DatabaseView.svelte';
  import DdlView from './DdlView.svelte';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { ddlDocs } from '../lib/db/ddl-doc';
  import { dbTabConnectionId, ddlTabRef, isDbTab, isDdlTab } from '../lib/db/tab';
  import { isBrowserTab, browserTabSessionId } from '../lib/browser/tab';
  import BrowserView from './BrowserView.svelte';
  import { dbConnections, dbTabDirty } from '../lib/db/connections';
  import {
    auxFileTabPath,
    htmlPreviewTabPath,
    isHtmlPreviewTab,
    isMdPreviewTab,
    isVizSelTab,
    isVizTab,
    mdPreviewTabPath,
    vizSelTabRange,
    vizTabPath,
  } from '../lib/fs/preview-tab';

  import { supportsTreeSitter } from '../lib/treesitter/service';
  import CodeVizView from './CodeVizView.svelte';

  let {
    pane,
    tabs,
    activeTab,
    focused = false,
    onOpenFile,
    onConfirm,
    onToast,
    onRevealInTree,
  }: {
    pane: EditorPaneId;
    tabs: string[];
    activeTab: string | null;
    focused?: boolean;
    onOpenFile: (path: string) => void;
    onConfirm: (msg: string) => Promise<boolean>;
    onToast: ToastHandler;
    onRevealInTree: (path: string) => void;
  } = $props();

  /** Веб показывает HTML во вкладке IDE. Десктоп открывает системный браузер. */
  const embedHtmlPreview = !isDesktop();

  const caretPlaces = new Map<string, CaretPlace>();

  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTabPath = $state<string | null>(null);
  let toolsMenuOpen = $state(false);
  let swaggerImportOpen = $state(false);
  let postmanImportOpen = $state(false);
  let httpImportPath = $state<string | null>(null);
  let toolsMenuX = $state(0);
  let toolsMenuY = $state(0);
  let toolsBtn = $state<HTMLButtonElement | null>(null);
  let tabsEl = $state<HTMLDivElement | null>(null);

  // Отдельный флаг, а не весь ui. Клик по вкладке на pointerdown фокусирует панель
  // и пишет новый ui. Если эффект читает стор целиком, полоса прыгает к активной
  // вкладке до click, кнопка уезжает из-под курсора и выбор не срабатывает.
  const editorTabsNoScroll = $derived($ui.editorTabsNoScroll === true);

  function scrollTabIntoView(path: string) {
    const el = tabsEl;
    if (!el) return;
    const btn = el.querySelector<HTMLElement>(`[data-tab="${CSS.escape(path)}"]`);
    if (!btn) return;
    const elRect = el.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    if (btnRect.left < elRect.left) {
      el.scrollLeft -= elRect.left - btnRect.left;
    } else if (btnRect.right > elRect.right) {
      el.scrollLeft += btnRect.right - elRect.right;
    }
  }

  $effect(() => {
    const path = activeTab;
    if (!path || !tabsEl || editorTabsNoScroll) return;
    queueMicrotask(() => scrollTabIntoView(path));
  });

  $effect(() => {
    const nudge = $tabReveal;
    if (!nudge || nudge.pane !== pane || !tabsEl || editorTabsNoScroll) return;
    const path = nudge.path;
    queueMicrotask(() => scrollTabIntoView(path));
  });

  $effect(() => {
    const el = tabsEl;
    const noScroll = editorTabsNoScroll;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (noScroll) return;
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (e.deltaY === 0) return;
      e.preventDefault();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  /** Папка открыта как вкладка-обозреватель: у неё есть путь, но нет тела файла. */
  const menuIsVirtual = $derived(
    isVirtualTab(menuTabPath) && !isFolderTab(menuTabPath) && !auxFileTabPath(menuTabPath),
  );
  const menuIsPlan = $derived(isPlanTab(menuTabPath));
  const menuIsCompare = $derived(isCompareTab(menuTabPath));
  const menuDiff = $derived(
    menuTabPath && isDiffTab(menuTabPath) ? ($diffTabs[menuTabPath] ?? null) : null,
  );
  const canAddChat = $derived(
    !!menuTabPath &&
      !menuIsPlan &&
      !isSettingsTab(menuTabPath) &&
      (menuIsCompare || !menuIsVirtual) &&
      (!menuDiff || !menuDiff.loading),
  );
  const settingsActive = $derived(isSettingsTab(activeTab));
  const virtualActive = $derived(isVirtualTab(activeTab));
  const folderActive = $derived(isFolderTab(activeTab));
  const diffActive = $derived(isDiffTab(activeTab));
  const compareActive = $derived(isCompareTab(activeTab));
  /** Вкладка «Сравнение» открыта в этой панели. Тогда держим её смонтированной. */
  const compareMounted = $derived(tabs.some((tab) => isCompareTab(tab)));
  const commitSearchActive = $derived(isCommitSearchTab(activeTab));
  const commitSearchMounted = $derived(tabs.some((tab) => isCommitSearchTab(tab)));
  const referencesActive = $derived(isReferencesTab(activeTab));
  const referencesMounted = $derived(tabs.some((tab) => isReferencesTab(tab)));
  const folderSearchTabs = $derived(tabs.filter((tab) => isFolderSearchTab(tab)));
  const commitDiffTabs = $derived(tabs.filter((tab) => isCommitDiffTab(tab)));
  /** Настройки остаются смонтированными, пока вкладка открыта, а не только пока она активна. */
  const settingsMounted = $derived(tabs.some((tab) => isSettingsTab(tab)));
  const browserTabs = $derived(tabs.filter((tab) => isBrowserTab(tab) && !!browserTabSessionId(tab)));
  const previewable = $derived(!virtualActive ? previewKind(activeTab) : null);
  const htmlPreviewPath = $derived(
    activeTab && !virtualActive && externalPreviewKind(activeTab) === 'html' ? activeTab : null,
  );
  const mdPreviewSource = $derived(mdPreviewTabPath(activeTab));
  const htmlPreviewSource = $derived(htmlPreviewTabPath(activeTab));
  const auxSource = $derived(auxFileTabPath(activeTab));
  const visualizable = $derived(!!activeTab && !virtualActive && supportsTreeSitter(activeTab));
  const canSaveAll = $derived(
    $openFiles.some((f) => f.dirty) ||
      [...$pasteMediaStore.keys()].some((path) => tabs.includes(path)) ||
      [...$imageEditStore.keys()].some((path) => tabs.includes(path)),
  );
  const showingMedia = $derived(
    !!activeTab &&
      !virtualActive &&
      (isBinaryMediaPath(activeTab) || (isSvgPath(activeTab) && $svgPreviewPaths.has(activeTab))),
  );
  const httpActive = $derived(
    !!activeTab && !virtualActive && !diffActive && !showingMedia && isHttpClientPath(activeTab),
  );
  const dbActive = $derived(isDbTab(activeTab));
  /** Открытые вкладки баз остаются смонтированными, пока их не закроют. */
  const openDbIds = $derived(
    tabs.flatMap((tab) => {
      const id = dbTabConnectionId(tab);
      return id ? [id] : [];
    }),
  );
  const dbNames = $derived(new Map($dbConnections.map((conn) => [conn.id, conn.name])));
  const activeTextFile = $derived.by(() => {
    const path = auxSource ?? (activeTab && !virtualActive && !diffActive && !showingMedia ? activeTab : null);
    return path ? ($openFiles.find((file) => file.path === path) ?? null) : null;
  });
  const canSaveActive = $derived(
    !!activeTab &&
      !diffActive &&
      (!!activeTextFile || isPasteTab(activeTab) || $imageEditStore.has(activeTab)),
  );
  const editorPath = $derived(
    !virtualActive &&
      !diffActive &&
      !httpActive &&
      activeTab &&
      !showingMedia
      ? activeTab
      : null,
  );
  /** Исходник остаётся смонтированным, пока вкладка открыта. */
  const sourceTabs = $derived(
    tabs.filter(
      (tab) => !isVirtualTab(tab) && !isDiffTab(tab) && !isHttpClientPath(tab) && !isBinaryMediaPath(tab),
    ),
  );
  const previewTabs = $derived(tabs.filter((tab) => isMdPreviewTab(tab)));
  const htmlPreviewTabs = $derived(embedHtmlPreview ? tabs.filter((tab) => isHtmlPreviewTab(tab)) : []);
  const vizTabs = $derived(tabs.filter((tab) => isVizTab(tab) || isVizSelTab(tab)));
  const httpTabs = $derived(
    tabs.filter((tab) => !isVirtualTab(tab) && !isDiffTab(tab) && isHttpClientPath(tab)),
  );
  const diffTabIds = $derived(tabs.filter((tab) => isDiffTab(tab)));
  const folderTabs = $derived(tabs.filter((tab) => isFolderTab(tab)));
  const ddlTabs = $derived(tabs.filter((tab) => isDdlTab(tab)));
  const planTabs = $derived(tabs.filter((tab) => isPlanTab(tab)));
  const mediaTabs = $derived(
    tabs.filter((tab) => !isVirtualTab(tab) && (isBinaryMediaPath(tab) || isSvgPath(tab))),
  );
  /**
   * Голый `__plan__` не несёт id сессии. Запоминаем его, пока вкладка открыта,
   * иначе панель размонтируется при уходе и потеряет прокрутку.
   */
  let legacyPlanSession = $state('');
  $effect(() => {
    const open = tabs.includes(PLAN_TAB);
    const id = open && activeTab === PLAN_TAB ? activeSessionId() : '';
    if (!open) {
      legacyPlanSession = '';
      return;
    }
    if (id) legacyPlanSession = id;
  });

  const canSplit = $derived(
    !!menuTabPath && !isVirtualTab(menuTabPath) && !isDiffTab(menuTabPath) && !$ui.split,
  );
  const canUnsplit = $derived(!!$ui.split);
  const canCloseOthers = $derived(tabs.length > 1 && !!menuTabPath);
  const desktopRoot = $derived(isDesktop() ? workspaceRootOf($fsStore) : null);

  function openPreviewLocation(file: string, line: number) {
    openFileAtLine(file, onOpenFile, line > 0 ? line : undefined);
  }

  function openMarkdownPreview() {
    if (!activeTab || !previewable) return;
    void openMdPreviewTab(activeTab);
  }

  function openEmbeddedHtmlPreview() {
    if (!htmlPreviewPath) return;
    void openHtmlPreviewTab(htmlPreviewPath);
  }

  function openCodeViz() {
    if (!activeTab || !visualizable) return;
    void openVizTab(activeTab);
  }

  let paneEl = $state<HTMLDivElement | null>(null);
  let printHost = $state<string | null>(null);

  function isPrintPromise(value: unknown): value is Promise<unknown> {
    return (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as Promise<unknown>).then === 'function'
    );
  }

  function markdownForExport(tab: string): string {
    if (isPlanTab(tab)) {
      const sessionId =
        planTabSessionId(tab) ||
        (tab === PLAN_TAB ? legacyPlanSession || activeSessionId() : '');
      if (!sessionId) return '';
      return get(chatSessions).find((item) => item.id === sessionId)?.plan?.markdown ?? '';
    }
    const source = auxFileTabPath(tab) ?? tab;
    return get(openFiles).find((file) => file.path === source)?.content ?? '';
  }

  async function exportPdf(tab: string) {
    printHost = tab;
    await tick();
    const host = paneEl?.querySelector('.md-print-host');
    if (!(host instanceof HTMLElement)) {
      printHost = null;
      return;
    }
    const mount = document.createElement('div');
    mount.className = 'md-print-mount';
    const clone = host.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.prose-invert').forEach((node) => node.classList.remove('prose-invert'));
    mount.appendChild(clone);
    document.body.append(mount);
    document.body.classList.add('md-printing');
    const previousTitle = document.title;
    const title = pdfDocumentTitle(markdownForExport(tab));
    if (title) document.title = title;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = previousTitle;
      mount.remove();
      document.body.classList.remove('md-printing');
      printHost = null;
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    const mermaidDone = renderMermaidIn(mount, false).done.catch(() => undefined);
    await Promise.race([
      mermaidDone,
      new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
    ]);
    try {
      const pending = window.print() as unknown;
      if (isPrintPromise(pending)) {
        // Успех на macOS значит только «печать поставлена в очередь», диалог ещё открыт.
        void pending.catch(() => cleanup());
      }
    } catch {
      cleanup();
    }
  }

  function setFolderViewMode(mode: FolderViewMode) {
    ui.update((u) => ({ ...u, folderViewMode: mode }));
  }

  function filePathOfTab(path: string | null): string | null {
    if (!path) return null;
    if (isFolderTab(path)) return folderTabPath(path);
    const aux = auxFileTabPath(path);
    if (aux) return aux;
    if (isVirtualTab(path)) return null;
    if (isDiffTab(path)) return diffTabFilePath(path);
    return path;
  }

  function tabLabel(path: string): string {
    if (isSettingsTab(path)) return $t('editor.tab.settings');
    if (isBrowserTab(path)) {
      const id = browserTabSessionId(path);
      const n = id ? $chatSessions.find((session) => session.id === id)?.n : undefined;
      return n != null ? $t('editor.tab.browserN', { n }) : $t('editor.tab.browser');
    }
    if (isDbTab(path)) return dbNames.get(dbTabConnectionId(path) ?? '') || $t('editor.tab.database');
    if (isDdlTab(path)) return $ddlDocs[path]?.table?.trim() || ddlTabRef(path)?.table || $t('editor.ddl');
    if (isPlanTab(path)) {
      const id = planTabSessionId(path);
      const n = id ? $chatSessions.find((session) => session.id === id)?.n : undefined;
      return n != null ? $t('editor.tab.planN', { n }) : $t('editor.tab.plan');
    }
    if (isDiffTab(path)) return diffTabTitle(path);
    if (isCompareTab(path)) return $t('editor.tab.compare');
    if (isCommitDiffTab(path)) {
      const id = commitDiffOid(path);
      return (id && $commitDiffs[id]?.label) || $t('editor.tab.commit');
    }
    if (isCommitSearchTab(path)) return $t('editor.tab.commitSearch');
    if (isReferencesTab(path)) return $t('editor.tab.references');
    if (isFolderSearchTab(path)) return $t('editor.tab.folderSearch', { name: folderSearchTabName(path) });
    if (isFolderTab(path)) return folderTabName(path);
    const md = mdPreviewTabPath(path);
    if (md) return $t('editor.tab.preview', { name: md.split('/').pop() ?? md });
    const html = htmlPreviewTabPath(path);
    if (html) return $t('editor.tab.preview', { name: html.split('/').pop() ?? html });
    const viz = vizTabPath(path);
    if (viz) return $t('editor.tab.viz', { name: viz.split('/').pop() ?? viz });
    const sel = vizSelTabRange(path);
    if (sel) return $t('editor.tab.vizSel', { name: sel.path.split('/').pop() ?? sel.path });
    if (isRemoteTab(path)) return remoteTabBaseName(path);
    return path.split('/').pop() ?? path;
  }

  function closeMenu() {
    menuOpen = false;
  }

  function closeToolsMenu() {
    toolsMenuOpen = false;
  }

  function openHttpImport(kind: 'swagger' | 'postman') {
    if (!activeTab || !httpActive) return;
    httpImportPath = activeTab;
    toolsMenuOpen = false;
    swaggerImportOpen = kind === 'swagger';
    postmanImportOpen = kind === 'postman';
  }

  function applyHttpImport(httpText: string) {
    const path = httpImportPath;
    swaggerImportOpen = false;
    postmanImportOpen = false;
    if (!path || !get(openFiles).some((file) => file.path === path)) return;
    updateFileContent(path, httpText);
  }

  function toggleEditorPanel() {
    ui.update((u) => ({ ...u, editorVisible: !u.editorVisible }));
  }

  function toggleToolsMenu(e: MouseEvent) {
    if (toolsMenuOpen) {
      toolsMenuOpen = false;
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    toolsMenuX = rect.left;
    toolsMenuY = rect.bottom;
    toolsMenuOpen = true;
    menuOpen = false;
    focusPane(pane);
  }

  async function onSaveActive() {
    const path = auxSource ?? activeTab;
    if (!path || !canSaveActive) return;
    try {
      await saveEditorFile(path);
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onSaveAll() {
    const paths = [
      ...$openFiles.filter((f) => f.dirty).map((f) => f.path),
      ...[...$pasteMediaStore.keys()].filter((path) => tabs.includes(path)),
      ...[...$imageEditStore.keys()].filter((path) => tabs.includes(path)),
    ];
    const unique = [...new Set(paths)];
    if (!unique.length) return;
    try {
      for (const path of unique) {
        const ok = await saveEditorFile(path);
        if (!ok) return;
      }
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function openHtmlPreviewPath(path: string) {
    const fs = getWorkspace();
    if (!fs) return;
    void openHtmlPreview(fs, path).catch((e) => reportToastError(onToast, e));
  }

  function onHtmlPreview() {
    const path = htmlPreviewPath;
    if (!path) return;
    openHtmlPreviewPath(path);
  }

  function openTabMenu(e: MouseEvent, path: string) {
    e.preventDefault();
    e.stopPropagation();
    menuTabPath = path;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
    toolsMenuOpen = false;
    focusPane(pane);
  }

  function onSelectTab(path: string) {
    setPaneActiveTab(pane, path);
  }

  function onTabPointerDown(e: PointerEvent, path: string) {
    if (e.button !== 0) return;
    const target = e.target;
    if (target instanceof Element && target.closest('.x')) return;
    onSelectTab(path);
  }

  async function confirmCloseIfDirty(path: string): Promise<boolean> {
    const dbId = dbTabConnectionId(path);
    if (dbId && get(dbTabDirty)[dbId]) {
      return onConfirm($t('editor.close.tableDirty'));
    }
    if (!closeWouldLoseDirty(path, pane)) return true;
    return onConfirm($t('editor.close.fileDirty'));
  }

  async function confirmCloseAnyDirty(paths: string[]): Promise<boolean> {
    if (paths.some((p) => {
      const dbId = dbTabConnectionId(p);
      return !!dbId && !!get(dbTabDirty)[dbId];
    })) {
      return onConfirm($t('editor.close.tablesDirty'));
    }
    if (!closeManyWouldLoseDirty(paths, pane)) return true;
    return onConfirm($t('editor.close.filesDirty'));
  }

  async function closePlanTab(path: string) {
    const sessionId =
      planTabSessionId(path) ||
      (path === PLAN_TAB ? legacyPlanSession || activeSessionId() : '');
    if (!sessionId) {
      if (path === PLAN_TAB) removeLegacyPlanTab();
      return;
    }
    const plan = get(chatSessions).find((item) => item.id === sessionId)?.plan ?? null;
    if (plan?.status === 'executing') {
      const ok = await onConfirm($t('editor.close.cancelPlan'));
      if (!ok) return;
      stopSession(sessionId);
    }
    cancelPlan(sessionId);
  }

  async function requestCloseTab(path: string) {
    if (isPlanTab(path)) {
      await closePlanTab(path);
      return;
    }
    if (!(await confirmCloseIfDirty(path))) return;
    closeFileTab(path, pane);
  }

  async function onCloseTab() {
    if (!menuTabPath) return;
    const path = menuTabPath;
    closeMenu();
    await requestCloseTab(path);
  }

  async function onCloseOtherTabs() {
    if (!menuTabPath) return;
    const keep = menuTabPath;
    const others = tabs.filter((p) => p !== keep && !isPlanTab(p));
    closeMenu();
    if (!(await confirmCloseAnyDirty(others))) return;
    closeOtherFileTabs(keep, pane);
  }

  async function onCloseAllTabs() {
    const all = [...$ui.openTabs, ...($ui.split?.tabs ?? [])].filter((p) => !isPlanTab(p));
    closeMenu();
    if (!(await confirmCloseAnyDirty(all))) return;
    closeAllFileTabs();
  }

  function onSplit() {
    if (!menuTabPath || isVirtualTab(menuTabPath) || $ui.split) return;
    splitEditor(menuTabPath);
    closeMenu();
  }

  function onUnsplit() {
    if (!$ui.split) return;
    unsplitEditor();
    closeMenu();
  }

  async function onCopyTabPath() {
    const filePath = filePathOfTab(menuTabPath);
    if (!filePath) return;
    try {
      await navigator.clipboard.writeText(filePath);
      onToast($t('editor.pathCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  async function onCopyTabFullPath() {
    const filePath = filePathOfTab(menuTabPath);
    const root = desktopRoot;
    if (!filePath || !root) return;
    try {
      await navigator.clipboard.writeText(toAbsolutePath(root, filePath));
      onToast($t('editor.fullPathCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  async function onCopyTabFileName() {
    const filePath = filePathOfTab(menuTabPath);
    if (!filePath) return;
    const name = filePath.split('/').pop() || filePath;
    try {
      await navigator.clipboard.writeText(name);
      onToast($t('editor.fileNameCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
    closeMenu();
  }

  function onReveal() {
    const filePath = filePathOfTab(menuTabPath);
    if (!filePath) return;
    onRevealInTree(filePath);
    closeMenu();
  }

  const menuItems = $derived.by((): MenuItem[] => [
    {
      id: 'add-chat',
      label: $t('editor.addToChat'),
      icon: Send,
      disabled: !canAddChat,
      onclick: () => {
        if (menuIsCompare) {
          appendMention(compareChatMention());
        } else if (menuDiff && !menuDiff.loading) {
          appendMention(diffChatMention(menuDiff));
        } else {
          const filePath = filePathOfTab(menuTabPath);
          if (!filePath) return;
          appendMention(filePath);
        }
        closeMenu();
      },
    },
    { kind: 'sep', id: 'sep-split' },
    {
      id: 'split',
      label: $t('editor.split'),
      disabled: !canSplit,
      onclick: onSplit,
    },
    {
      id: 'unsplit',
      label: $t('editor.unsplit'),
      disabled: !canUnsplit,
      onclick: onUnsplit,
    },
    { kind: 'sep', id: 'sep-close' },
    {
      id: 'close',
      label: $t('editor.close'),
      disabled: !menuTabPath,
      onclick: () => void onCloseTab(),
    },
    {
      id: 'close-others',
      label: $t('editor.closeOthers'),
      disabled: !canCloseOthers,
      onclick: () => void onCloseOtherTabs(),
    },
    {
      id: 'close-all',
      label: $t('editor.closeAll'),
      disabled: !$ui.openTabs.length && !$ui.split?.tabs.length,
      onclick: () => void onCloseAllTabs(),
    },
    { kind: 'sep', id: 'sep-path' },
    {
      id: 'copy-path',
      label: $t('editor.copyPath'),
      disabled: !menuTabPath || menuIsVirtual,
      onclick: () => void onCopyTabPath(),
    },
    ...(desktopRoot
      ? [
          {
            id: 'copy-full-path',
            label: $t('editor.copyFullPath'),
            disabled: !menuTabPath || menuIsVirtual,
            onclick: () => void onCopyTabFullPath(),
          } satisfies MenuItem,
        ]
      : []),
    {
      id: 'copy-filename',
      label: $t('editor.copyFileName'),
      disabled: !menuTabPath || menuIsVirtual,
      onclick: () => void onCopyTabFileName(),
    },
    {
      id: 'reveal',
      label: $t('editor.reveal'),
      icon: Crosshair,
      disabled: !menuTabPath || menuIsVirtual,
      onclick: onReveal,
    },
    ...(() => {
      const filePath = filePathOfTab(menuTabPath);
      if (!isDesktop() || !filePath || isRemoteTab(filePath)) return [];
      const uploadItems = connectionUploadLeaves(
        filePath,
        (message) => onToast(message),
        (err) => reportToastError(onToast, err),
      );
      if (!uploadItems.length) return [];
      return [
        {
          kind: 'submenu' as const,
          id: 'connections',
          label: $t('editor.connections'),
          items: uploadItems,
        },
      ];
    })(),
  ]);

  const toolsMenuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [
      {
        id: 'save',
        label: $t('editor.save'),
        disabled: !canSaveActive,
        onclick: () => void onSaveActive(),
      },
      {
        id: 'save-all',
        label: $t('editor.saveAll'),
        disabled: !canSaveAll,
        onclick: () => void onSaveAll(),
      },
    ];
    if (httpActive) {
      items.push(
        { kind: 'sep', id: 'sep-http' },
        {
          id: 'swagger-import',
          label: $t('editor.importSwagger'),
          onclick: () => openHttpImport('swagger'),
        },
        {
          id: 'postman-import',
          label: $t('editor.importPostman'),
          onclick: () => openHttpImport('postman'),
        },
      );
    }
    if (previewable) {
      items.push(
        { kind: 'sep', id: 'sep-view' },
        {
          id: 'view-mode',
          label: $t('editor.preview'),
          icon: Eye,
          onclick: openMarkdownPreview,
        },
      );
    } else if (mdPreviewSource) {
      const path = mdPreviewSource;
      const zoom = markdownZoom(path, $markdownZooms);
      items.push(
        { kind: 'sep', id: 'sep-view' },
        {
          id: 'md-zoom-in',
          label: $t('editor.zoomIn'),
          icon: Plus,
          disabled: zoom >= MD_ZOOM_MAX,
          onclick: () => zoomMarkdown(path, MD_ZOOM_STEP),
        },
        {
          id: 'md-zoom-out',
          label: $t('editor.zoomOut'),
          icon: Minus,
          disabled: zoom <= MD_ZOOM_MIN,
          onclick: () => zoomMarkdown(path, -MD_ZOOM_STEP),
        },
      );
    } else if (htmlPreviewPath) {
      if (embedHtmlPreview) {
        items.push(
          { kind: 'sep', id: 'sep-html' },
          {
            id: 'html-preview',
            label: $t('editor.preview'),
            icon: Eye,
            onclick: openEmbeddedHtmlPreview,
          },
          {
            id: 'html-preview-new-tab',
            label: $t('editor.openNewTab'),
            icon: ExternalLink,
            onclick: onHtmlPreview,
          },
        );
      } else {
        items.push(
          { kind: 'sep', id: 'sep-html' },
          {
            id: 'html-preview',
            label: $t('editor.preview'),
            onclick: onHtmlPreview,
          },
        );
      }
    } else if (htmlPreviewSource) {
      items.push(
        { kind: 'sep', id: 'sep-html' },
        {
          id: 'html-preview-new-tab',
          label: $t('editor.openNewTab'),
          icon: ExternalLink,
          onclick: () => openHtmlPreviewPath(htmlPreviewSource),
        },
      );
    }
    if (visualizable) {
      items.push(
        { kind: 'sep', id: 'sep-viz' },
        {
          id: 'visualize',
          label: $t('editor.visualize'),
          icon: Workflow,
          onclick: openCodeViz,
        },
      );
    }
    if (activeTab && (mdPreviewSource || isPlanTab(activeTab))) {
      const tab = activeTab;
      items.push({
        id: 'export-pdf',
        label: $t('editor.exportPdf'),
        icon: FileDown,
        onclick: () => void exportPdf(tab),
      });
    }
    const textFile = activeTextFile;
    if (textFile) {
      const encoding = textFile.encoding ?? 'utf-8';
      const eol = textFile.eol ?? 'lf';
      items.push(
        { kind: 'sep', id: 'sep-encoding' },
        {
          kind: 'submenu',
          id: 'convert-encoding',
          label: $t('editor.convertEncoding'),
          items: FILE_ENCODINGS.map((item) => ({
            id: `encoding-${item.id}`,
            label: item.label,
            hint: encoding === item.id ? '✓' : undefined,
            onclick: () => setFileEncoding(textFile.path, item.id),
          })),
        },
        { kind: 'sep', id: 'sep-file-meta' },
        { kind: 'info', id: 'encoding-info', label: encodingLabel(encoding) },
        { kind: 'info', id: 'eol-info', label: lineEndingLabel(eol) },
      );
    }
    return items;
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="pane"
  class:focused
  bind:this={paneEl}
  onpointerdown={() => focusPane(pane)}
>
  <div class="tabbar" oncontextmenu={(e) => e.preventDefault()}>
    <div class="tabs" class:no-scroll={$ui.editorTabsNoScroll} bind:this={tabsEl}>
      {#each tabs as path (path)}
        {@const sourcePath = auxFileTabPath(path) ?? path}
        {@const file = $openFiles.find((f) => f.path === sourcePath)}
        {@const dirty =
          file?.dirty || isPasteMediaPath(path) || $imageEditStore.has(path)}
        {@const gitKind =
          $hasGitStore && !isVirtualTab(path) && !isPasteTab(path)
            ? $gitPathStatusStore.get(path)
            : undefined}
        <button
          class="tab"
          data-tab={path}
          title={isRemoteTab(path) ? $t('editor.tab.remote', { name: remoteTabBaseName(path), connection: connectionNameOf(remoteTabRef(path)?.connectionId ?? '') }) : undefined}
          class:git-added={gitKind === 'added'}
          class:git-modified={gitKind === 'modified'}
          class:git-deleted={gitKind === 'deleted'}
          class:active={activeTab === path}
          type="button"
          onpointerdown={(e) => onTabPointerDown(e, path)}
          onclick={(e) => {
            if (e.detail !== 0) return;
            onSelectTab(path);
          }}
          oncontextmenu={(e) => openTabMenu(e, path)}
        >
          {#if isFolderTab(path)}
            <span class="tab-icon" aria-hidden="true"><Folder size={13} /></span>
          {:else if isDbTab(path) || isDdlTab(path)}
            <span class="tab-icon" aria-hidden="true"><Database size={13} /></span>
          {:else if isBrowserTab(path)}
            <span class="tab-icon" aria-hidden="true"><Globe size={13} /></span>
          {:else if isCommitDiffTab(path)}
            <span class="tab-icon" aria-hidden="true"><GitCommitHorizontal size={13} /></span>
          {:else if isCommitSearchTab(path) || isReferencesTab(path) || isFolderSearchTab(path)}
            <span class="tab-icon" aria-hidden="true"><Search size={13} /></span>
          {/if}
          <span class="title">
            <span class="label">{tabLabel(path)}</span>{#if dirty}<span class="dirty"> •</span>{/if}
          </span>
          <span
            class="x"
            role="button"
            tabindex="0"
            onclick={(e) => {
              e.stopPropagation();
              void requestCloseTab(path);
            }}
            onkeydown={(e) => e.key === 'Enter' && void requestCloseTab(path)}
          >×</span>
        </button>
      {/each}
    </div>
    <div class="tab-tools">
      {#if folderActive}
        <div class="view-mode" role="group" aria-label={$t('editor.folder.viewMode')}>
          <button
            class="icon"
            class:on={$ui.folderViewMode === 'list'}
            type="button"
            title={$t('editor.folder.list')}
            aria-label={$t('editor.folder.list')}
            aria-pressed={$ui.folderViewMode === 'list'}
            onclick={() => setFolderViewMode('list')}
          >
            <List size={14} />
          </button>
          <button
            class="icon"
            class:on={$ui.folderViewMode === 'tiles'}
            type="button"
            title={$t('editor.folder.tiles')}
            aria-label={$t('editor.folder.tiles')}
            aria-pressed={$ui.folderViewMode === 'tiles'}
            onclick={() => setFolderViewMode('tiles')}
          >
            <LayoutGrid size={14} />
          </button>
        </div>
      {/if}
      <button
        class="icon panel-hide"
        type="button"
        title={$t('editor.collapseEditor')}
        aria-label={$t('editor.collapseEditor')}
        onclick={toggleEditorPanel}
      >
        <PanelLeftClose size={14} />
      </button>
      <button
        bind:this={toolsBtn}
        class="icon"
        type="button"
        title={$t('editor.actions')}
        aria-label={$t('editor.actions')}
        aria-expanded={toolsMenuOpen}
        onclick={toggleToolsMenu}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  </div>
  <ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={closeMenu} />
  <ContextMenu
    open={toolsMenuOpen}
    x={toolsMenuX}
    y={toolsMenuY}
    items={toolsMenuItems}
    anchor={toolsBtn}
    onClose={closeToolsMenu}
  />
  <SwaggerImportDialog
    open={swaggerImportOpen}
    title={$t('editor.importSwagger')}
    convert={convertSwaggerToHttp}
    placeholder={'{"openapi":"3.0.0","paths":{}}'}
    onClose={() => (swaggerImportOpen = false)}
    onImport={applyHttpImport}
  />
  <SwaggerImportDialog
    open={postmanImportOpen}
    title={$t('editor.importPostman')}
    convert={convertPostmanToHttp}
    placeholder={'{"info":{"name":"Demo"},"item":[]}'}
    onClose={() => (postmanImportOpen = false)}
    onImport={applyHttpImport}
  />
  <div class="editor">
    {#each planTabs as tab (tab)}
      {@const sessionId =
        planTabSessionId(tab) ||
        (tab === PLAN_TAB ? (activeTab === tab ? activeSessionId() : legacyPlanSession) : '')}
      {@const shown = activeTab === tab}
      <div
        class="keep-alive"
        class:off={!shown}
        class:md-print-host={printHost === tab}
        aria-hidden={!shown}
        inert={!shown}
      >
        {#if sessionId}
          <PlanPanel sessionId={sessionId} {onConfirm} {onOpenFile} {onToast} />
        {:else}
          <div class="empty-plan">{$t('editor.tab.planClosed')}</div>
        {/if}
      </div>
    {/each}
    {#each mediaTabs as path (path)}
      {@const kind = mediaViewerKind(path)}
      {@const shown =
        activeTab === path && (isBinaryMediaPath(path) || $svgPreviewPaths.has(path))}
      {#if kind}
        <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
          <MediaPreview {path} epoch={$mediaPreviewEpoch[path] ?? 0} {kind} />
        </div>
      {/if}
    {/each}
    {#each previewTabs as tab (tab)}
      {@const path = mdPreviewTabPath(tab)}
      {@const shown = activeTab === tab}
      {#if path}
        <div
          class="keep-alive"
          class:off={!shown}
          class:md-print-host={printHost === tab}
          aria-hidden={!shown}
          inert={!shown}
        >
          <FilePreview
            content={$openFiles.find((file) => file.path === path)?.content ?? ''}
            kind="markdown"
            scale={markdownZoom(path, $markdownZooms)}
          />
        </div>
      {/if}
    {/each}
    {#each htmlPreviewTabs as tab (tab)}
      {@const path = htmlPreviewTabPath(tab)}
      {@const shown = activeTab === tab}
      {#if path}
        <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
          <HtmlPreview
            {path}
            onOpenLocation={openPreviewLocation}
            onOpenNewTab={() => openHtmlPreviewPath(path)}
          />
        </div>
      {/if}
    {/each}
    {#each vizTabs as tab (tab)}
      {@const shown = activeTab === tab}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <CodeVizView {tab} {onOpenFile} />
      </div>
    {/each}
    {#each diffTabIds as id (id)}
      {@const shown = activeTab === id}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <DiffEditor {id} />
      </div>
    {/each}
    {#each folderTabs as tab (tab)}
      {@const shown = activeTab === tab}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <FolderView path={folderTabPath(tab) ?? ''} {onToast} />
      </div>
    {/each}
    {#each httpTabs as path (path)}
      {@const shown = activeTab === path}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <HttpClientView {path} {pane} {onToast} {onConfirm} />
      </div>
    {/each}
    {#each ddlTabs as tabId (tabId)}
      {@const shown = activeTab === tabId}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <DdlView {tabId} />
      </div>
    {/each}
    {#each sourceTabs as path (path)}
      {@const shown = editorPath === path}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <CodeEditor
          {pane}
          {path}
          places={caretPlaces}
          {onToast}
          {onConfirm}
          {onRevealInTree}
        />
      </div>
    {/each}
    {#if compareMounted}
      <div class="keep-alive" class:off={!compareActive} aria-hidden={!compareActive} inert={!compareActive}>
        <CompareView />
      </div>
    {/if}
    {#each commitDiffTabs as tabId (tabId)}
      {@const shown = activeTab === tabId}
      {@const commitOid = commitDiffOid(tabId)}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        {#if commitOid}
          <CompareView oid={commitOid} />
        {/if}
      </div>
    {/each}
    {#if commitSearchMounted}
      <div
        class="keep-alive"
        class:off={!commitSearchActive}
        aria-hidden={!commitSearchActive}
        inert={!commitSearchActive}
      >
        <CommitSearchView active={commitSearchActive} {onToast} />
      </div>
    {/if}
    {#if referencesMounted}
      <div
        class="keep-alive"
        class:off={!referencesActive}
        aria-hidden={!referencesActive}
        inert={!referencesActive}
      >
        <LspReferencesView />
      </div>
    {/if}
    {#each folderSearchTabs as tab (tab)}
      {@const shown = activeTab === tab}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <FolderSearchView tabId={tab} active={shown} {onOpenFile} {onToast} />
      </div>
    {/each}
    {#each openDbIds as id (id)}
      {@const shown = dbActive && dbTabConnectionId(activeTab) === id}
      <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
        <DatabaseView connectionId={id} {onConfirm} {onToast} />
      </div>
    {/each}
    {#each browserTabs as tab (tab)}
      {@const id = browserTabSessionId(tab)}
      {@const shown = activeTab === tab}
      {#if id}
        <div class="keep-alive" class:off={!shown} aria-hidden={!shown} inert={!shown}>
          <BrowserView sessionId={id} active={shown} />
        </div>
      {/if}
    {/each}
    {#if settingsMounted}
      <div
        class="keep-alive scroll"
        class:off={!settingsActive}
        aria-hidden={!settingsActive}
        inert={!settingsActive}
      >
        <SettingsPanel />
      </div>
    {/if}
  </div>
</div>

<style>
  .pane {
    min-width: 0;
    min-height: 0;
    height: 100%;
    display: grid;
    grid-template-rows: auto 1fr;
    overflow: hidden;
  }

  .pane.focused .tabbar {
    box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--accent) 55%, transparent);
  }

  .tabbar {
    display: flex;
    align-items: stretch;
    min-width: 0;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  .tabs {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    overflow-anchor: none;
    scrollbar-width: none;
    background: var(--bg);
  }

  .tab-tools {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    gap: 0.1rem;
    padding: 0 0.15rem;
    border-left: 1px solid var(--border);
  }

  .tab-tools .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.35rem;
    cursor: pointer;
  }

  .tab-tools .icon:hover,
  .tab-tools .icon[aria-expanded='true'] {
    color: var(--fg);
  }

  .view-mode {
    display: inline-flex;
    align-items: center;
    gap: 0.05rem;
    margin-right: 0.1rem;
    padding-right: 0.15rem;
    border-right: 1px solid var(--border);
  }

  .tab-tools .view-mode .icon.on {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
    border-radius: 4px;
  }

  .tabs::-webkit-scrollbar {
    display: none;
  }

  .tabs.no-scroll {
    flex-wrap: wrap;
    overflow-x: hidden;
  }

  .tab {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex: 0 0 auto;
    border: 0;
    border-top: 2px solid transparent;
    border-right: 1px solid var(--border);
    background: transparent;
    color: var(--fg-muted);
    padding: 0.45rem 0.55rem 0.35rem;
    font: inherit;
    font-size: 0.8rem;
    white-space: nowrap;
    cursor: pointer;
  }

  /* Row separator when tabs wrap; -1px merges last row with .tabbar border-bottom. */
  .tab-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .tab.active .tab-icon {
    color: var(--accent);
  }

  .tabs.no-scroll .tab {
    border-bottom: 1px solid var(--border);
    margin-bottom: -1px;
  }

  .tab.active {
    position: relative;
    z-index: 1;
    border-top-color: var(--accent);
    color: var(--fg);
    background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  }

  .title {
    display: inline-flex;
    align-items: baseline;
    min-width: 0;
  }

  .tab.git-added .label {
    color: var(--success);
  }

  .tab.git-modified .label {
    color: var(--warning);
  }

  .tab.git-deleted .label {
    color: var(--danger);
    text-decoration: line-through;
  }

  .x {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    min-width: 1.2rem;
    min-height: 1.2rem;
    margin: -0.1rem -0.15rem -0.1rem 0;
    padding: 0.05rem;
    border-radius: 4px;
    font-size: 1.05rem;
    line-height: 1;
    opacity: 0.6;
  }

  .x:hover {
    opacity: 1;
  }

  @media (max-width: 960px) {
    .tab-tools .panel-hide {
      display: none;
    }
  }

  .editor {
    position: relative;
    min-width: 0;
    min-height: 0;
    height: 100%;
    overflow: auto;
  }

  /* Не display:none: иначе сбрасывается прокрутка скрытой вкладки. */
  .keep-alive {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }

  .keep-alive:not(.off) {
    z-index: 1;
  }

  .keep-alive.off {
    visibility: hidden;
    pointer-events: none;
  }

  .keep-alive.scroll {
    overflow: auto;
  }

  .empty-plan {
    display: grid;
    place-items: center;
    height: 100%;
    color: var(--fg-muted);
  }
</style>
