import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { ui } from '../stores/app';
import {
  adoptSplitMruIntoMain,
  clearPaneMru,
  clearTabMru,
  forgetTab,
  mergeSplitMruIntoMain,
  noteTabActivated,
  pickMruActive,
  remapTabMru,
} from './tab-mru';
import type { EditorPaneId, EditorSplit, UiState } from '../types';
import {
  clearIndex,
  remapFile,
  removeFile,
  scheduleIndexFile,
} from '../editor/word-index';
import { isBinaryMediaPath, isSvgPath } from './preview';
import {
  cloudProjectId,
  ensureTreeAncestors,
  getWorkspace,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  refreshTree,
  revealTreePath,
  unmarkChanged,
  type AnyWorkspaceFs,
} from './store';
import { isDesktop } from '../platform/detect';
import { stopDesktopOpenFileWatch } from './desktop-file-watch';
import { isCompareTab } from '../git/compare-id';
import { retainCommitDiffs } from '../git/commit-diff';
import { commitDiffTabId, isCommitDiffTab } from '../git/commit-diff-id';
import { COMMIT_SEARCH_TAB, isCommitSearchTab } from '../git/commit-search-id';
import { REFERENCES_TAB, isReferencesTab } from '../lsp/references-id';
import {
  folderSearchTabId,
  folderSearchTabPath,
  isFolderSearchTab,
  remapFolderSearchSessions,
  retainFolderSearchSessions,
  dropFolderSearchUnder,
} from '../search/folder-search-tab';
import { diffTabFilePath, isDiffTab } from '../git/diff-id';
import {
  folderTabId,
  folderTabPath,
  isFolderTab,
  remapFolderCursors,
  resetFolderCursorsUnder,
} from './folder-tab';
import {
  auxFileTabPath,
  auxFileTabUnder,
  htmlPreviewTabId,
  isAuxFileTab,
  mdPreviewTabId,
  remapAuxFileTabId,
  vizSelTabId,
  vizTabId,
} from './preview-tab';
import { isBrowserTab, browserTabId, browserTabSessionId, BROWSER_TAB } from '../browser/tab';
import { dbTabConnectionId, isDbTab, isDdlTab } from '../db/tab';
import { isRemoteTab, remoteTabRef } from '../ssh/tab';
import { clearAiCompleteTab, clearAllAiComplete, collapseAiCompleteTo } from '../editor/ai-complete-session';
import {
  clearAllPasteMedia,
  clearPasteMedia,
  getPasteMedia,
  isPasteMediaPath,
  isPasteTab,
  nextPasteImagePath,
  nextPasteTextPath,
  pasteSaveDefaultName,
  remapPasteMedia,
  setPasteMedia,
  setPasteSaveDir,
} from './paste-tab';
import {
  clearAllImageEdits,
  clearImageEdit,
  getImageEdit,
  isImageEditDirty,
  remapImageEdit,
  setImageEdit,
} from './image-edit';
import {
  applyLineEnding,
  detectLineEnding,
  detectTextFile,
  encodeTextFile,
  normalizeLineEndings,
  type FileEncoding,
  type LineEnding,
} from './text-encoding';

export type { FileEncoding, LineEnding };

export type OpenFile = {
  path: string;
  /** Unicode text. Line endings live in `eol`; the string itself uses `\n`. */
  content: string;
  dirty: boolean;
  encoding: FileEncoding;
  eol: LineEnding;
};

export const openFiles = writable<OpenFile[]>([]);

/** SVG paths currently shown as an image instead of source. */
export const svgPreviewPaths = writable<Set<string>>(new Set());

/** Bumped when a media tab should re-read the file from disk. */
export const mediaPreviewEpoch = writable<Record<string, number>>({});

/** Asks a pane to scroll its tab strip to `path`. Not persisted. */
export const tabReveal = writable<{ pane: EditorPaneId; path: string; n: number } | null>(null);

function markTabReveal(pane: EditorPaneId, path: string) {
  tabReveal.update((cur) => ({ pane, path, n: (cur?.n ?? 0) + 1 }));
}

/** Virtual tab id for the settings panel (not a filesystem path). */
export const SETTINGS_TAB = '__settings__';

/** Virtual tab prefix. A session plan tab is `__plan__:<sessionId>`. Bare `__plan__` is a legacy id. */
export const PLAN_TAB = '__plan__';

const lockedPlanSessions = new Set<string>();

export function planTabId(sessionId: string): string {
  return `${PLAN_TAB}:${sessionId}`;
}

export function planTabSessionId(path: string | null | undefined): string | null {
  if (!path?.startsWith(`${PLAN_TAB}:`)) return null;
  const id = path.slice(PLAN_TAB.length + 1);
  return id || null;
}

export type SettingsSection = 'appearance' | 'code' | 'models' | 'project' | 'other';

/** Active section inside the settings panel (Melt tabs value). */
export const settingsSection = writable<SettingsSection>('appearance');

/** Project subsection to open with the settings tab, e.g. connections. */
export const settingsProjectSection = writable<string | null>(null);

/** Bumped when settings open so the panel can take keyboard focus. */
export const settingsFocusEpoch = writable(0);

export function isSettingsTab(path: string | null | undefined): boolean {
  return path === SETTINGS_TAB;
}

export function isPlanTab(path: string | null | undefined): boolean {
  return path === PLAN_TAB || !!path?.startsWith(`${PLAN_TAB}:`);
}

/** Hide this session's plan tab until its drafting run stops. */
export function lockPlanSessionTab(sessionId: string) {
  if (!sessionId) return;
  lockedPlanSessions.add(sessionId);
  removePlanTab(sessionId);
}

export function unlockPlanSessionTab(sessionId: string) {
  lockedPlanSessions.delete(sessionId);
}

export function isPlanSessionTabLocked(sessionId: string): boolean {
  return lockedPlanSessions.has(sessionId);
}

export function isVirtualTab(path: string | null | undefined): boolean {
  return (
    isSettingsTab(path) ||
    isPlanTab(path) ||
    isCompareTab(path) ||
    isCommitDiffTab(path) ||
    isCommitSearchTab(path) ||
    isReferencesTab(path) ||
    isFolderTab(path) ||
    isFolderSearchTab(path) ||
    isDbTab(path) ||
    isDdlTab(path) ||
    isBrowserTab(path) ||
    isAuxFileTab(path)
  );
}

export {
  auxFileTabPath,
  htmlPreviewTabId,
  isAuxFileTab,
  isHtmlPreviewTab,
  isMdPreviewTab,
  isPreviewTab,
  isVizSelTab,
  isVizTab,
  mdPreviewTabId,
  vizSelTabId,
  vizSelTabRange,
  vizTabId,
} from './preview-tab';

export { isCompareTab, isCommitDiffTab, isCommitSearchTab, isReferencesTab, isFolderSearchTab };

export function openCommitDiffTab(oid: string) {
  openMainVirtual(commitDiffTabId(oid));
}

function openMainVirtual(path: string) {
  ui.update((u) => ({ ...addTabToPane(u, 'main', path), editorVisible: true }));
}

/** Focus the commit-search tab. The query stays while the tab is open. */
export function openCommitSearchTab() {
  openMainVirtual(COMMIT_SEARCH_TAB);
}

/** Focus the references tab. The list itself lives in `lspReferences`. */
export function openReferencesTab() {
  openMainVirtual(REFERENCES_TAB);
}

/** Focus the search tab for one project-relative folder. */
export function openFolderSearchTab(path: string) {
  openMainVirtual(folderSearchTabId(path));
}

/** Load a text file into `openFiles` without opening its source tab. */
export async function ensureOpenFile(path: string): Promise<boolean> {
  if (!path || isVirtualTab(path) || isDiffTab(path) || isBinaryMediaPath(path)) return false;
  if (get(openFiles).some((file) => file.path === path)) return true;
  try {
    const loaded = await readTabText(path);
    if (!get(openFiles).some((file) => file.path === path)) {
      openFiles.update((files) => [...files, { path, ...loaded, dirty: false }]);
      if (!isRemoteTab(path)) scheduleIndexFile(path, loaded.content);
    }
    return true;
  } catch {
    return false;
  }
}

async function openAuxFileTab(path: string, tabId: string): Promise<void> {
  if (!(await ensureOpenFile(path))) return;
  openMainVirtual(tabId);
  markTabReveal('main', tabId);
}

export async function openMdPreviewTab(path: string): Promise<void> {
  await openAuxFileTab(path, mdPreviewTabId(path));
}

export async function openHtmlPreviewTab(path: string): Promise<void> {
  await openAuxFileTab(path, htmlPreviewTabId(path));
}

export async function openVizTab(path: string): Promise<void> {
  await openAuxFileTab(path, vizTabId(path));
}

export async function openVizSelTab(path: string, from: number, to: number): Promise<void> {
  if (from === to) return;
  await openAuxFileTab(path, vizSelTabId(path, from, to));
}

function pruneFolderSearchSessions() {
  const state = get(ui);
  const open = new Set([...state.openTabs, ...(state.split?.tabs ?? [])]);
  retainFolderSearchSessions(open);
  retainCommitDiffs(open);
}

function syncGitHistoryWithTabs() {
  const state = get(ui);
  const open = [...state.openTabs, ...(state.split?.tabs ?? [])];
  const held = new Set(open);
  for (const tab of open) {
    const source = auxFileTabPath(tab);
    if (source) held.add(source);
  }
  void import('../git/repo').then((m) => m.dropGitHistoryIfMissing(held));
}

function clearSplitFields(u: UiState): UiState {
  return { ...u, split: null, focusedPane: 'main' };
}

/** Collapse empty split; if main is empty and split has tabs, move them left. */
function collapseIfEmpty(u: UiState): UiState {
  if (!u.split || !u.split.tabs.length) {
    clearPaneMru('split');
    return clearSplitFields(u);
  }
  if (!u.openTabs.length) {
    adoptSplitMruIntoMain();
    return {
      ...u,
      openTabs: u.split.tabs,
      activeTab: u.split.active,
      split: null,
      focusedPane: 'main',
    };
  }
  return u;
}

function pathInAnyPane(u: UiState, path: string): boolean {
  if (u.openTabs.includes(path)) return true;
  return !!u.split?.tabs.includes(path);
}

function allOpenTabs(u: UiState): string[] {
  return [...u.openTabs, ...(u.split?.tabs ?? [])];
}

/** Source file is still needed by a file tab or by a preview/visualization tab. */
function sourceHeldByTabs(u: UiState, path: string): boolean {
  if (pathInAnyPane(u, path)) return true;
  return allOpenTabs(u).some((tab) => auxFileTabPath(tab) === path);
}

function unloadSourceIfUnused(path: string, u: UiState) {
  if (!path || sourceHeldByTabs(u, path)) return;
  openFiles.update((files) => files.filter((f) => f.path !== path));
  removeFile(path);
  dropSvgPreview(path);
  clearPasteMedia(path);
  clearImageEdit(path);
  void import('../treesitter/service').then((m) => m.releaseDocument(path));
}

function dbConnectionIds(u: UiState): string[] {
  const ids: string[] = [];
  const add = (path: string) => {
    const id = dbTabConnectionId(path);
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const path of u.openTabs) add(path);
  for (const path of u.split?.tabs ?? []) add(path);
  return ids;
}

function releaseClosedDbTabs(before: UiState, after: UiState) {
  const still = new Set(dbConnectionIds(after));
  const gone = dbConnectionIds(before).filter((id) => !still.has(id));
  if (!gone.length) return;
  void import('../db/api').then((mod) => {
    for (const id of gone) void mod.dbClose(id);
  });
}

function dropSvgPreview(path: string) {
  svgPreviewPaths.update((cur) => {
    if (!cur.has(path)) return cur;
    const next = new Set(cur);
    next.delete(path);
    return next;
  });
}

function retainSvgPreview(keep: (path: string) => boolean) {
  svgPreviewPaths.update((cur) => {
    const next = new Set([...cur].filter(keep));
    return next.size === cur.size ? cur : next;
  });
}

function remapSvgPreview(from: string, to: string) {
  svgPreviewPaths.update((cur) => {
    let changed = false;
    const next = new Set<string>();
    for (const path of cur) {
      const mapped = mapPath(path, from, to);
      if (mapped && mapped !== path) changed = true;
      next.add(mapped ?? path);
    }
    return changed ? next : cur;
  });
}

function unloadIfUnused(path: string, u: UiState) {
  const source = auxFileTabPath(path);
  if (source) {
    unloadSourceIfUnused(source, u);
    return;
  }
  if (isVirtualTab(path)) return;
  if (sourceHeldByTabs(u, path)) return;
  if (isDiffTab(path)) {
    void import('../git/diff-tab').then((m) => m.dropDiffTab(path));
    return;
  }
  unloadSourceIfUnused(path, u);
}

export type SaveNamePrompt = (opts: {
  title: string;
  defaultName: string;
  parentDir: string;
}) => Promise<string | null>;

let saveNamePrompt: SaveNamePrompt | null = null;

/** FileTree registers the save-as name dialog used for paste tabs. */
export function setSaveNamePrompt(fn: SaveNamePrompt | null) {
  saveNamePrompt = fn;
}

/** Unsaved paste/image-edit tabs count as dirty until written to the workspace. */
export function isEditorPathDirty(path: string): boolean {
  const source = auxFileTabPath(path) ?? path;
  if (isPasteMediaPath(source) || isImageEditDirty(source)) return true;
  return get(openFiles).some((f) => f.path === source && f.dirty);
}

function uiAfterClosing(paths: Iterable<string>, pane?: EditorPaneId): UiState {
  const drop = new Set(paths);
  const u = get(ui);
  const closeMain = pane !== 'split';
  const closeSplit = pane !== 'main';
  const openTabs = closeMain ? u.openTabs.filter((p) => !drop.has(p)) : u.openTabs;
  const splitTabs = closeSplit ? (u.split?.tabs.filter((p) => !drop.has(p)) ?? []) : (u.split?.tabs ?? []);
  return { ...u, openTabs, split: u.split ? { ...u.split, tabs: splitTabs } : null };
}

function sourceOfCloseableTab(path: string): string | null {
  return auxFileTabPath(path) ?? (!isVirtualTab(path) && !isDiffTab(path) ? path : null);
}

/** True when closing this tab would drop the last holder of a dirty source buffer. */
export function closeWouldLoseDirty(path: string, pane?: EditorPaneId): boolean {
  const source = sourceOfCloseableTab(path);
  if (!source || !isEditorPathDirty(source)) return false;
  return !sourceHeldByTabs(uiAfterClosing([path], pane), source);
}

/** True when closing these tabs would drop a dirty buffer that nothing else holds. */
export function closeManyWouldLoseDirty(paths: string[], pane?: EditorPaneId): boolean {
  const next = uiAfterClosing(paths, pane);
  const seen = new Set<string>();
  for (const path of paths) {
    const source = sourceOfCloseableTab(path);
    if (!source || seen.has(source) || !isEditorPathDirty(source)) continue;
    seen.add(source);
    if (!sourceHeldByTabs(next, source)) return true;
  }
  return false;
}

/** True when any open editor buffer would be lost if tabs were reloaded from disk. */
export function hasUnsavedEditorChanges(): boolean {
  if (get(openFiles).some((file) => file.dirty)) return true;
  const state = get(ui);
  const tabs = [...state.openTabs, ...(state.split?.tabs ?? [])];
  return tabs.some((path) => isEditorPathDirty(path));
}

function focusedPaneId(): EditorPaneId {
  const u = get(ui);
  return u.focusedPane === 'split' && u.split ? 'split' : 'main';
}

/** File tabs from both panes (unique, no virtual). */
export function getAllFileTabPaths(u: UiState = get(ui)): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (p: string) => {
    const source = auxFileTabPath(p);
    if (source) {
      if (!seen.has(source)) {
        seen.add(source);
        out.push(source);
      }
      return;
    }
    if (isVirtualTab(p) || isDiffTab(p) || seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };
  for (const p of u.openTabs) add(p);
  if (u.split) {
    for (const p of u.split.tabs) add(p);
  }
  return out;
}

/** Active tabs of both panes that are real files (for project structure expand). */
export function getActiveFilePaths(u: UiState = get(ui)): string[] {
  const out: string[] = [];
  const pushActive = (tab: string | null) => {
    if (!tab) return;
    const aux = auxFileTabPath(tab);
    if (aux) {
      if (!out.includes(aux)) out.push(aux);
      return;
    }
    if (isVirtualTab(tab)) return;
    const path = isDiffTab(tab) ? diffTabFilePath(tab) : tab;
    if (path && !out.includes(path)) out.push(path);
  };
  pushActive(u.activeTab);
  pushActive(u.split?.active ?? null);
  return out;
}

/** Active tab of the focused pane (may be virtual). */
export function getFocusedTab(u: UiState = get(ui)): string | null {
  if (u.focusedPane === 'split' && u.split) return u.split.active;
  return u.activeTab;
}

/** Active editor tab that is a real file path, or null if none / virtual. */
export function getActiveFilePath(u: UiState = get(ui)): string | null {
  const active = getFocusedTab(u);
  if (!active) return null;
  const aux = auxFileTabPath(active);
  if (aux) return aux;
  if (isVirtualTab(active)) return null;
  if (isDiffTab(active)) return diffTabFilePath(active);
  return active;
}

/** Focus an existing or new tab in the focused pane. */
export function showTab(path: string) {
  ui.update((u) => addTabToPane(u, focusedPaneId(), path));
}

export function focusPane(pane: EditorPaneId) {
  ui.update((u) => {
    if (pane === 'split' && !u.split) return u;
    return { ...u, focusedPane: pane };
  });
}

export function setPaneActiveTab(pane: EditorPaneId, path: string) {
  ui.update((u) => {
    if (pane === 'split') {
      if (!u.split?.tabs.includes(path)) return u;
      return { ...u, split: { ...u.split, active: path }, focusedPane: 'split' };
    }
    if (!u.openTabs.includes(path)) return u;
    return { ...u, activeTab: path, focusedPane: 'main' };
  });
}

/** Split once: open `path` in a new right group. Settings/Plan cannot split. */
export function splitEditor(path: string) {
  if (isVirtualTab(path) || isDiffTab(path)) return;
  ui.update((u) => {
    if (u.split) return u;
    if (!u.openTabs.includes(path)) return u;
    return {
      ...u,
      split: { tabs: [path], active: path },
      focusedPane: 'split',
      splitRatio: u.splitRatio || 0.5,
    };
  });
}

/** Merge right tabs into main (dedupe) and clear split. */
export function unsplitEditor() {
  ui.update((u) => {
    if (!u.split) return u;
    let openTabs = [...u.openTabs];
    for (const p of u.split.tabs) {
      if (!openTabs.includes(p)) openTabs.push(p);
    }
    const activeTab =
      u.focusedPane === 'split' && u.split.active
        ? u.split.active
        : u.activeTab ?? u.split.active;
    mergeSplitMruIntoMain();
    return clearSplitFields({ ...u, openTabs, activeTab });
  });
}

/** Ensure this session's plan tab is in openTabs (main only); optionally focus it. */
export function ensurePlanTabOpen(sessionId: string, focus = true) {
  if (!sessionId || lockedPlanSessions.has(sessionId)) return;
  const tab = planTabId(sessionId);
  ui.update((u) => {
    const openTabs = u.openTabs.includes(tab) ? u.openTabs : [...u.openTabs, tab];
    return {
      ...u,
      openTabs,
      activeTab: focus ? tab : u.activeTab,
      focusedPane: focus ? 'main' : u.focusedPane,
      editorVisible: focus ? true : u.editorVisible,
    };
  });
}

export function focusPlanTab(sessionId: string) {
  ensurePlanTabOpen(sessionId, true);
}

export function removePlanTab(sessionId: string) {
  if (!sessionId) return;
  const tab = planTabId(sessionId);
  ui.update((u) => {
    if (!u.openTabs.includes(tab)) return u;
    const openTabs = u.openTabs.filter((p) => p !== tab);
    forgetTab('main', tab);
    const activeTab = u.activeTab === tab ? pickMruActive('main', openTabs) : u.activeTab;
    return collapseIfEmpty({ ...u, openTabs, activeTab });
  });
}

export function removeBrowserTab(sessionId: string) {
  if (!sessionId) return;
  const tab = browserTabId(sessionId);
  ui.update((u) => {
    const openTabs = u.openTabs.filter((path) => path !== tab && path !== BROWSER_TAB);
    if (openTabs.length === u.openTabs.length) return u;
    forgetTab('main', tab);
    forgetTab('main', BROWSER_TAB);
    const activeTab =
      u.activeTab === tab || u.activeTab === BROWSER_TAB ? pickMruActive('main', openTabs) : u.activeTab;
    return collapseIfEmpty({ ...u, openTabs, activeTab });
  });
}

/** Drop the old shared browser tab and tabs of chats that no longer exist. */
export function dropStaleBrowserTabs(liveIds: ReadonlySet<string>) {
  ui.update((u) => {
    const openTabs = u.openTabs.filter((path) => {
      if (path === BROWSER_TAB) return false;
      const id = browserTabSessionId(path);
      return !id || liveIds.has(id);
    });
    if (openTabs.length === u.openTabs.length) return u;
    for (const path of u.openTabs) {
      if (!openTabs.includes(path)) forgetTab('main', path);
    }
    const activeTab = u.activeTab && openTabs.includes(u.activeTab) ? u.activeTab : pickMruActive('main', openTabs);
    return collapseIfEmpty({ ...u, openTabs, activeTab });
  });
}

/** Drop a pre-session singleton plan tab. */
export function removeLegacyPlanTab() {
  ui.update((u) => {
    if (!u.openTabs.includes(PLAN_TAB)) return u;
    const openTabs = u.openTabs.filter((p) => p !== PLAN_TAB);
    forgetTab('main', PLAN_TAB);
    const activeTab = u.activeTab === PLAN_TAB ? pickMruActive('main', openTabs) : u.activeTab;
    return collapseIfEmpty({ ...u, openTabs, activeTab });
  });
}

export function openSettingsTab(section: SettingsSection = 'appearance', projectSection?: string) {
  settingsSection.set(section);
  settingsProjectSection.set(section === 'project' && projectSection ? projectSection : null);
  openMainVirtual(SETTINGS_TAB);
  settingsFocusEpoch.update((n) => n + 1);
}

/** Open (or focus) the folder browser tab for a project-relative directory. */
export function openFolderTab(path: string) {
  const id = folderTabId(path);
  ui.update((u) => ({ ...addTabToPane(u, 'main', id), editorVisible: true }));
}

function addTabToPane(u: UiState, pane: EditorPaneId, path: string): UiState {
  if (isVirtualTab(path)) {
    // Virtual tabs only on main.
    const openTabs = u.openTabs.includes(path) ? u.openTabs : [...u.openTabs, path];
    return { ...u, openTabs, activeTab: path, focusedPane: 'main', editorVisible: true };
  }
  if (pane === 'split' && u.split) {
    const tabs = u.split.tabs.includes(path) ? u.split.tabs : [...u.split.tabs, path];
    return {
      ...u,
      split: { tabs, active: path },
      focusedPane: 'split',
      editorVisible: true,
    };
  }
  const openTabs = u.openTabs.includes(path) ? u.openTabs : [...u.openTabs, path];
  return { ...u, openTabs, activeTab: path, focusedPane: 'main', editorVisible: true };
}

export async function openMediaTab(path: string) {
  if (isPasteTab(path)) {
    if (!getPasteMedia(path)) throw new Error(tr('lib.fs.pasteNotFound'));
    mediaPreviewEpoch.update((cur) => ({ ...cur, [path]: (cur[path] ?? 0) + 1 }));
    const pane = focusedPaneId();
    ui.update((u) => addTabToPane(u, pane, path));
    markTabReveal(pane, path);
    return;
  }
  const fs = getWorkspace();
  if (!fs) {
    throw new Error(tr('lib.fs.unsupportedFs'));
  }
  if (!(await fs.exists(path))) {
    throw new Error(tr('lib.fs.fileNotFound', { path }));
  }
  if (isSvgPath(path)) {
    svgPreviewPaths.update((cur) => {
      if (cur.has(path)) return cur;
      const next = new Set(cur);
      next.add(path);
      return next;
    });
  } else if (get(openFiles).some((f) => f.path === path)) {
    openFiles.update((files) => files.filter((f) => f.path !== path));
    removeFile(path);
  }
  mediaPreviewEpoch.update((cur) => ({ ...cur, [path]: (cur[path] ?? 0) + 1 }));
  const pane = focusedPaneId();
  ui.update((u) => addTabToPane(u, pane, path));
  markTabReveal(pane, path);
}

export function openPasteTextTab(content: string, ext = 'txt', destDir = '') {
  const path = nextPasteTextPath(ext);
  setPasteSaveDir(path, destDir);
  const pane = focusedPaneId();
  const eol = detectLineEnding(content);
  const text = normalizeLineEndings(content);
  openFiles.update((files) => [
    ...files,
    { path, content: text, dirty: true, encoding: 'utf-8', eol },
  ]);
  ui.update((u) => addTabToPane(u, pane, path));
  markTabReveal(pane, path);
  scheduleIndexFile(path, text);
  return path;
}

export function openPasteImageTab(bytes: Uint8Array, mime: string, destDir = '') {
  const path = nextPasteImagePath(mime);
  setPasteSaveDir(path, destDir);
  setPasteMedia(path, { bytes, mime });
  const pane = focusedPaneId();
  mediaPreviewEpoch.update((cur) => ({ ...cur, [path]: (cur[path] ?? 0) + 1 }));
  ui.update((u) => addTabToPane(u, pane, path));
  markTabReveal(pane, path);
  return path;
}

type ClipboardRead =
  | { kind: 'image'; mime: string; base64: string }
  | { kind: 'text'; text: string }
  | { kind: 'empty' };

function bytesFromBase64(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Open a new unsaved tab from the system clipboard (image preferred, else text). */
export async function openFromSystemClipboard(destDir = ''): Promise<boolean> {
  if (isDesktop()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const payload = await invoke<ClipboardRead>('clipboard_read');
    if (payload.kind === 'image') {
      openPasteImageTab(bytesFromBase64(payload.base64), payload.mime || 'image/png', destDir);
      return true;
    }
    if (payload.kind === 'text' && payload.text.length > 0) {
      openPasteTextTab(payload.text, 'txt', destDir);
      return true;
    }
    return false;
  }

  if (typeof navigator === 'undefined' || !navigator.clipboard) return false;

  try {
    if (typeof navigator.clipboard.read === 'function') {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          const buf = new Uint8Array(await blob.arrayBuffer());
          openPasteImageTab(buf, blob.type || imageType, destDir);
          return true;
        }
      }
      for (const item of items) {
        if (!item.types.includes('text/plain')) continue;
        const text = await (await item.getType('text/plain')).text();
        if (text.length === 0) continue;
        openPasteTextTab(text, 'txt', destDir);
        return true;
      }
    }
  } catch {
    // Fall through to readText when read() is denied or unsupported.
  }

  try {
    if (typeof navigator.clipboard.readText !== 'function') return false;
    const text = await navigator.clipboard.readText();
    if (text.length === 0) return false;
    openPasteTextTab(text, 'txt', destDir);
    return true;
  } catch {
    throw new Error(tr('lib.fs.clipboardReadFailed'));
  }
}

export async function openFileTab(path: string) {
  if (isRemoteTab(path)) {
    const rel = remoteTabRef(path)?.relPath ?? path;
    if (isBinaryMediaPath(rel)) throw new Error(tr('modules.ssh.binaryRemote'));
    const existingRemote = get(openFiles).find((f) => f.path === path);
    const remotePane = focusedPaneId();
    if (existingRemote) {
      ui.update((u) => addTabToPane(u, remotePane, path));
      markTabReveal(remotePane, path);
      return;
    }
    const loaded = await readTabText(path);
    openFiles.update((files) => [...files, { path, ...loaded, dirty: false }]);
    ui.update((u) => addTabToPane(u, remotePane, path));
    markTabReveal(remotePane, path);
    return;
  }
  if (isPasteTab(path)) {
    if (isBinaryMediaPath(path)) {
      await openMediaTab(path);
      return;
    }
    const existing = get(openFiles).find((f) => f.path === path);
    if (existing) {
      const pane = focusedPaneId();
      ui.update((u) => addTabToPane(u, pane, path));
      markTabReveal(pane, path);
    }
    return;
  }
  if (isBinaryMediaPath(path)) {
    await openMediaTab(path);
    return;
  }
  if (isSvgPath(path)) dropSvgPreview(path);
  void ensureTreeAncestors(path).catch(() => undefined);
  const existing = get(openFiles).find((f) => f.path === path);
  const pane = focusedPaneId();
  if (existing) {
    ui.update((u) => addTabToPane(u, pane, path));
    markTabReveal(pane, path);
    return;
  }
  const fs = getWorkspace();
  if (!fs) return;
  const loaded = await readOpenText(fs, path);
  openFiles.update((files) => [...files, { path, ...loaded, dirty: false }]);
  ui.update((u) => addTabToPane(u, pane, path));
  markTabReveal(pane, path);
  scheduleIndexFile(path, loaded.content);
}

async function folderExists(fs: AnyWorkspaceFs, dir: string): Promise<boolean> {
  if (!dir) return false;
  try {
    return (await fs.entryKind(dir)) === 'directory';
  } catch {
    return false;
  }
}

/** Reload tab contents from disk after workspace restore (paths come from persisted ui). */
export async function restoreOpenTabs(): Promise<void> {
  const fs = getWorkspace();
  if (!fs) {
    openFiles.set([]);
    clearIndex();
    return;
  }

  const state = get(ui);
  const mainTabs = state.openTabs;
  const splitTabs = state.split?.tabs ?? [];
  const allPaths = [...mainTabs, ...splitTabs];
  if (!allPaths.length) {
    openFiles.set([]);
    clearIndex();
    return;
  }
  // Tree ancestors of restored tabs: loaded in the background, one path after another.
  void (async () => {
    for (const path of allPaths) {
      const aux = auxFileTabPath(path);
      const target = folderTabPath(path) ?? aux ?? path;
      if (isVirtualTab(path) && !isFolderTab(path) && !aux) continue;
      if (isRemoteTab(path) || isRemoteTab(target)) continue;
      await ensureTreeAncestors(target).catch(() => undefined);
    }
  })();

  const loaded: OpenFile[] = [];
  const missing = new Set<string>();
  const mediaKept = new Set<string>();
  const keptVirtual: string[] = [];
  const seenFile = new Set<string>();

  for (const path of allPaths) {
    if (isSettingsTab(path) || isPlanTab(path) || isBrowserTab(path)) {
      if (!keptVirtual.includes(path)) keptVirtual.push(path);
      continue;
    }
    if (isFolderTab(path)) {
      // A folder tab survives only while its directory still exists in the project.
      if (!keptVirtual.includes(path) && (await folderExists(fs, folderTabPath(path) ?? ''))) {
        keptVirtual.push(path);
      }
      continue;
    }
    const auxSource = auxFileTabPath(path);
    if (auxSource) {
      if (missing.has(auxSource)) continue;
      if (!keptVirtual.includes(path)) keptVirtual.push(path);
      if (seenFile.has(auxSource)) continue;
      seenFile.add(auxSource);
      try {
        const text = await readOpenText(fs, auxSource);
        loaded.push({ path: auxSource, ...text, dirty: false });
      } catch {
        missing.add(auxSource);
        for (let i = keptVirtual.length - 1; i >= 0; i--) {
          if (auxFileTabPath(keptVirtual[i]) === auxSource) keptVirtual.splice(i, 1);
        }
      }
      continue;
    }
    if (isVirtualTab(path)) continue;
    if (isDiffTab(path)) {
      missing.add(path);
      continue;
    }
    if (seenFile.has(path)) continue;
    seenFile.add(path);
    if (isRemoteTab(path)) {
      const rel = remoteTabRef(path)?.relPath ?? path;
      if (isBinaryMediaPath(rel)) {
        missing.add(path);
        continue;
      }
      try {
        const text = await readTabText(path);
        loaded.push({ path, ...text, dirty: false });
      } catch {
        missing.add(path);
      }
      continue;
    }
    if (isBinaryMediaPath(path)) {
      try {
        if (await fs.exists(path)) mediaKept.add(path);
        else missing.add(path);
      } catch {
        missing.add(path);
      }
      continue;
    }
    try {
      const text = await readOpenText(fs, path);
      loaded.push({ path, ...text, dirty: false });
    } catch {
      missing.add(path);
    }
  }

  openFiles.set(loaded);
  clearIndex();
  for (const f of loaded) {
    if (!isRemoteTab(f.path)) scheduleIndexFile(f.path, f.content);
  }

  const loadedSet = new Set(loaded.map((f) => f.path));

  const keepFileTab = (p: string) => loadedSet.has(p) || mediaKept.has(p);
  const filterMain = (tabs: string[]) =>
    tabs.filter((p) => {
      const aux = auxFileTabPath(p);
      if (aux) return keptVirtual.includes(p) && loadedSet.has(aux);
      return isVirtualTab(p) ? keptVirtual.includes(p) : keepFileTab(p);
    });
  const filterSplit = (tabs: string[]) => tabs.filter((p) => !isVirtualTab(p) && keepFileTab(p));

  ui.update((u) => {
    const openTabs = filterMain(u.openTabs);
    // Virtual only on main; re-append if filtered out of order
    for (const v of keptVirtual) {
      if (!openTabs.includes(v)) openTabs.push(v);
    }
    const activeOk =
      !!u.activeTab &&
      (isVirtualTab(u.activeTab)
        ? keptVirtual.includes(u.activeTab)
        : keepFileTab(u.activeTab));
    const activeTab =
      activeOk && u.activeTab ? u.activeTab : openTabs[openTabs.length - 1] ?? null;

    let split: EditorSplit | null = null;
    if (u.split) {
      const tabs = filterSplit(u.split.tabs);
      if (tabs.length) {
        const active =
          u.split.active && tabs.includes(u.split.active)
            ? u.split.active
            : tabs[tabs.length - 1] ?? null;
        split = { tabs, active };
      }
    }

    let next: UiState = {
      ...u,
      openTabs,
      activeTab,
      split,
      focusedPane: split && u.focusedPane === 'split' ? 'split' : 'main',
    };
    next = collapseIfEmpty(next);
    return next;
  });
  pruneFolderSearchSessions();
}

export function clearOpenFiles() {
  stopDesktopOpenFileWatch();
  openFiles.set([]);
  svgPreviewPaths.set(new Set());
  mediaPreviewEpoch.set({});
  clearAllPasteMedia();
  clearAllImageEdits();
  clearIndex();
  clearTabMru();
}

export function updateFileContent(path: string, content: string) {
  openFiles.update((files) =>
    files.map((f) => (f.path === path ? { ...f, content, dirty: true } : f)),
  );
  if (!isRemoteTab(path)) {
    scheduleIndexFile(path, content);
    void import('../search/project-search').then((m) => m.upsertProjectSearchFile(path, content));
    void import('./recent-files').then((m) => m.noteFileEdited(path));
    void import('../git/merge/conflict-store').then((m) => m.scheduleConflictRefresh(path, content));
  }
}

/** Update an open tab from an external write (agent); no-op if tab is not open. */
/**
 * `deferIndex`: the agent run indexes this file once at its end (see agent-scope),
 * so the per-write embedding request is skipped here.
 */
async function afterPersistedWrite(path: string, content: string, deferIndex = false) {
  if (isRemoteTab(path)) return;
  const { refreshAfterPersistedFile } = await import('./store');
  await refreshAfterPersistedFile(path);
  const m = await import('../search/project-search');
  m.upsertProjectSearchFile(path, content);
  if (!deferIndex) {
    void import('../embedding/service').then((index) => index.reindexFile(path, content)).catch(() => undefined);
  }
  void import('../treesitter/service').then((svc) => svc.upsertFile(path, content));
  void import('../git/merge/conflict-store').then((mod) => mod.scheduleConflictRefresh(path, content));
}

export function setOpenFileContent(
  path: string,
  content: string,
  opts: { deferIndex?: boolean; encoding?: FileEncoding; eol?: LineEnding } = {},
) {
  const deferIndex = opts.deferIndex === true;
  const files = get(openFiles);
  if (!files.some((f) => f.path === path)) {
    void afterPersistedWrite(path, content, deferIndex);
    return;
  }
  // Callers that omit charset wrote the file as a UTF-8 string.
  const encoding = opts.encoding ?? 'utf-8';
  const eol = opts.eol ?? detectLineEnding(content);
  const text = normalizeLineEndings(content);
  openFiles.update((list) =>
    list.map((f) => (f.path === path ? { ...f, content: text, dirty: false, encoding, eol } : f)),
  );
  scheduleIndexFile(path, text);
  void afterPersistedWrite(path, text, deferIndex);
}

export async function readEditorFile(path: string): Promise<Pick<OpenFile, 'content' | 'encoding' | 'eol'>> {
  return readTabText(path);
}

async function readTabText(path: string): Promise<Pick<OpenFile, 'content' | 'encoding' | 'eol'>> {
  const remote = remoteTabRef(path);
  if (remote) {
    const { remoteFsFor } = await import('../ssh/remote-fs');
    return readOpenText(remoteFsFor(remote.connectionId), remote.relPath);
  }
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
  return readOpenText(fs, path);
}

async function writeTabText(path: string, file: OpenFile, create: boolean): Promise<void> {
  const remote = remoteTabRef(path);
  if (remote) {
    const { remoteFsFor } = await import('../ssh/remote-fs');
    await writeOpenText(remoteFsFor(remote.connectionId), remote.relPath, file, create);
    return;
  }
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
  await writeOpenText(fs, path, file, create);
}

async function readOpenText(
  fs: AnyWorkspaceFs | import('../ssh/remote-fs').RemoteSftpFs,
  path: string,
): Promise<Pick<OpenFile, 'content' | 'encoding' | 'eol'>> {
  if (fs.readBytes) {
    const detected = detectTextFile(await fs.readBytes(path));
    return { content: detected.text, encoding: detected.encoding, eol: detected.eol };
  }
  const raw = await fs.readFile(path);
  return { content: normalizeLineEndings(raw), encoding: 'utf-8', eol: detectLineEnding(raw) };
}

async function writeOpenText(
  fs: AnyWorkspaceFs | import('../ssh/remote-fs').RemoteSftpFs,
  path: string,
  file: OpenFile,
  create: boolean,
): Promise<void> {
  const encoding = file.encoding ?? 'utf-8';
  const eol = file.eol ?? 'lf';
  if (fs.writeBytes) {
    await fs.writeBytes(path, encodeTextFile(file.content, encoding, eol));
    return;
  }
  await fs.writeFile(path, applyLineEnding(file.content, eol), create);
}

/** Remember a charset to use the next time this open file is saved. */
export function setFileEncoding(path: string, encoding: FileEncoding) {
  openFiles.update((files) =>
    files.map((file) => {
      if (file.path !== path || file.encoding === encoding) return file;
      return { ...file, encoding, dirty: true };
    }),
  );
}

/** Re-read an open tab from disk after an external write. */
export async function syncOpenFileFromDisk(path: string) {
  if (!get(openFiles).some((f) => f.path === path)) return;
  const loaded = await readTabText(path);
  setOpenFileContent(path, loaded.content, { encoding: loaded.encoding, eol: loaded.eol });
}

/**
 * Re-read a clean open tab from disk.
 * No-op when the tab is missing, dirty, or already shows the same text and charset.
 * A read error is thrown so the caller can retry on the next poll.
 */
export async function reloadCleanFileFromDisk(path: string): Promise<boolean> {
  if (isPasteTab(path)) return false;
  const current = get(openFiles).find((file) => file.path === path);
  if (!current || current.dirty) return false;
  if (!isRemoteTab(path) && !getWorkspace()) return false;
  const loaded = await readTabText(path);
  const latest = get(openFiles).find((file) => file.path === path);
  if (!latest || latest.dirty || isPasteTab(path)) return false;
  if (latest.content === loaded.content && latest.encoding === loaded.encoding && latest.eol === loaded.eol) {
    return false;
  }
  setOpenFileContent(path, loaded.content, { encoding: loaded.encoding, eol: loaded.eol });
  return true;
}

export async function saveFile(path: string) {
  const file = get(openFiles).find((f) => f.path === path);
  if (file && isRemoteTab(path)) {
    await writeTabText(path, file, false);
    openFiles.update((files) => files.map((f) => (f.path === path ? { ...f, dirty: false } : f)));
    return;
  }
  const fs = getWorkspace();
  if (file && fs) {
    await writeOpenText(fs, path, file, false);
    openFiles.update((files) => files.map((f) => (f.path === path ? { ...f, dirty: false } : f)));
    await afterPersistedWrite(path, file.content);
  }
  unmarkChanged(path);
  const { refreshCloudDirtyFlag } = await import('./store');
  refreshCloudDirtyFlag();
  void import('../git/repo')
    .then((mod) => mod.refreshStagedPaths())
    .catch(() => {});
}

function fileBaseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/** Save a file into the open project. On desktop, a memory project asks for a disk path. */
/** Tells the file's language server about a save. Lazy import keeps LSP out of this module's graph. */
function notifyLspSaved(path: string): void {
  void import('../lsp/session').then((m) => m.notifyLspSaved(path));
}

async function savePasteTab(path: string): Promise<boolean> {
  const fs = getWorkspace();
  if (!fs) return false;
  if (!saveNamePrompt) throw new Error(tr('lib.fs.saveDialogNotReady'));

  const defaultName = pasteSaveDefaultName(path);
  // Nested folders live in the name field, including the menu folder of a paste.
  const chosen = await saveNamePrompt({
    title: tr('lib.fs.saveFileTitle'),
    defaultName,
    parentDir: '',
  });
  if (!chosen) return false;

  const dest = chosen;
  if (await fs.exists(dest)) throw new Error(tr('lib.fs.alreadyExists'));

  const media = getPasteMedia(path);
  if (media) {
    if (!fs.writeBytes) throw new Error(tr('lib.fs.binaryWriteUnavailable'));
    await fs.writeBytes(dest, media.bytes);
    clearPasteMedia(path);
    clearImageEdit(path);
    remapOpenPaths(path, dest);
    mediaPreviewEpoch.update((cur) => ({ ...cur, [dest]: (cur[dest] ?? 0) + 1 }));
    await refreshAfterPersistedFile(dest);
    refreshCloudDirtyFlag();
    await refreshTree();
    await revealTreePath(dest);
    return true;
  }

  const file = get(openFiles).find((f) => f.path === path);
  if (!file) return false;
  await writeOpenText(fs, dest, file, true);
  remapOpenPaths(path, dest);
  openFiles.update((files) => files.map((f) => (f.path === dest ? { ...f, dirty: false } : f)));
  await afterPersistedWrite(dest, file.content);
  unmarkChanged(dest);
  refreshCloudDirtyFlag();
  notifyLspSaved(dest);
  await refreshTree();
  await revealTreePath(dest);
  return true;
}

async function saveImageEdit(path: string): Promise<boolean> {
  const fs = getWorkspace();
  const edited = getImageEdit(path);
  if (!fs || !edited) return false;
  if (!fs.writeBytes) throw new Error(tr('lib.fs.binaryWriteUnavailable'));
  await fs.writeBytes(path, edited.bytes);
  clearImageEdit(path);
  mediaPreviewEpoch.update((cur) => ({ ...cur, [path]: (cur[path] ?? 0) + 1 }));
  await refreshAfterPersistedFile(path);
  refreshCloudDirtyFlag();
  return true;
}

export async function saveEditorFile(path: string | null = getActiveFilePath()): Promise<boolean> {
  if (!path) return false;
  if (isRemoteTab(path)) {
    await saveFile(path);
    return true;
  }
  const fs = getWorkspace();
  if (!fs) return false;
  if (isPasteTab(path)) {
    return savePasteTab(path);
  }
  if (isImageEditDirty(path)) {
    return saveImageEdit(path);
  }
  const memory = isDesktop() && fs.backend === 'idb' && !get(cloudProjectId);
  if (!memory) {
    await saveFile(path);
    notifyLspSaved(path);
    return true;
  }
  const file = get(openFiles).find((f) => f.path === path);
  if (!file) return false;
  const { saveBytesWithDialog } = await import('./tauri-workspace');
  const written = await saveBytesWithDialog(
    fileBaseName(path) || 'file.txt',
    tr('lib.fs.saveFileTitle'),
    encodeTextFile(file.content, file.encoding, file.eol),
  );
  if (!written) return false;
  openFiles.update((files) => files.map((f) => (f.path === path ? { ...f, dirty: false } : f)));
  unmarkChanged(path);
  notifyLspSaved(path);
  return true;
}

/**
 * Close a tab in one pane (default: wherever it appears — both if present).
 * Pass `pane` to close only in that group (same file may stay in the other).
 */
export function closeFileTab(path: string, pane?: EditorPaneId) {
  // Plan tab can only be closed via cancelPlan().
  if (isPlanTab(path)) return;
  const before = get(ui);

  ui.update((u) => {
    let openTabs = u.openTabs;
    let activeTab = u.activeTab;
    let split = u.split;

    const closeMain = pane !== 'split';
    const closeSplit = pane !== 'main';

    if (closeMain) {
      openTabs = openTabs.filter((p) => p !== path);
      forgetTab('main', path);
      if (activeTab === path) activeTab = pickMruActive('main', openTabs);
    }
    if (closeSplit && split) {
      const tabs = split.tabs.filter((p) => p !== path);
      forgetTab('split', path);
      if (!tabs.length) {
        split = null;
      } else {
        const active = split.active === path ? pickMruActive('split', tabs) : split.active;
        split = { tabs, active };
      }
    }

    let next = collapseIfEmpty({
      ...u,
      openTabs,
      activeTab,
      split,
      focusedPane: split ? u.focusedPane : 'main',
    });
    unloadIfUnused(path, next);
    return next;
  });
  releaseClosedDbTabs(before, get(ui));
  clearAiCompleteTab(path, pane);
  pruneFolderSearchSessions();
  syncGitHistoryWithTabs();
}

/**
 * Keep only `path` (+ plan if it was open and path is not plan).
 * Clears split. Operates on the pane that owns the tab when `pane` is set;
 * still ends as a single main group.
 */
export function closeOtherFileTabs(path: string, pane?: EditorPaneId) {
  const before = get(openFiles).map((file) => file.path);
  const u0 = get(ui);
  const keptPlans = u0.openTabs.filter((p) => isPlanTab(p));

  // Which pane had the menu tab — prefer that group as the source of "keep".
  const inMain = u0.openTabs.includes(path);
  const inSplit = !!u0.split?.tabs.includes(path);
  const keepPane: EditorPaneId =
    pane ?? (inSplit && !inMain ? 'split' : 'main');

  const keepPath = inMain || inSplit ? path : null;

  const keptSource = keepPath ? (auxFileTabPath(keepPath) ?? (!isVirtualTab(keepPath) ? keepPath : null)) : null;
  const kept =
    keptSource ? get(openFiles).find((f) => f.path === keptSource) ?? null : null;

  openFiles.update((files) =>
    kept ? files.filter((f) => f.path === kept.path) : [],
  );
  retainSvgPreview((p) => p === keptSource);
  if (keptSource) {
    const media = getPasteMedia(keptSource);
    const edited = getImageEdit(keptSource);
    clearAllPasteMedia();
    clearAllImageEdits();
    if (media) setPasteMedia(keptSource, media);
    if (edited) setImageEdit(keptSource, edited);
  } else {
    clearAllPasteMedia();
    clearAllImageEdits();
  }
  clearIndex();
  if (kept && !isRemoteTab(kept.path)) scheduleIndexFile(kept.path, kept.content);
  const keepPathForIndex = kept?.path;
  void import('../treesitter/service').then((m) => {
    for (const filePath of before) {
      if (filePath !== keepPathForIndex) m.releaseDocument(filePath);
    }
  });

  ui.update((u) => {
    let openTabs: string[] = [];
    if (keepPath) {
      openTabs = [keepPath];
    }
    for (const plan of keptPlans) {
      if (!openTabs.includes(plan)) openTabs.push(plan);
    }
    // If keep was only in split and path is file, still land on main.
    void keepPane;
    return clearSplitFields({
      ...u,
      openTabs,
      activeTab: keepPath ?? openTabs[openTabs.length - 1] ?? null,
    });
  });
  releaseClosedDbTabs(u0, get(ui));
  collapseAiCompleteTo(keepPath);
  pruneFolderSearchSessions();
  syncGitHistoryWithTabs();
}

export function closeAllFileTabs() {
  // Keep plan tabs if they are open — only cancelPlan clears one.
  const before = get(ui);
  const plans = before.openTabs.filter((p) => isPlanTab(p));
  const closing = get(openFiles).map((file) => file.path);
  openFiles.set([]);
  svgPreviewPaths.set(new Set());
  clearAllPasteMedia();
  clearAllImageEdits();
  clearIndex();
  void import('../treesitter/service').then((m) => {
    for (const filePath of closing) m.releaseDocument(filePath);
  });
  ui.update((u) =>
    clearSplitFields({
      ...u,
      openTabs: plans,
      activeTab: u.activeTab && plans.includes(u.activeTab) ? u.activeTab : (plans[plans.length - 1] ?? null),
    }),
  );
  clearTabMru();
  const kept = get(ui);
  noteTabActivated('main', kept.activeTab);
  noteTabActivated('split', kept.split?.active ?? null);
  void import('../git/diff-tab').then((m) => m.clearDiffTabs());
  releaseClosedDbTabs(before, get(ui));
  clearAllAiComplete();
  pruneFolderSearchSessions();
  syncGitHistoryWithTabs();
}

function mapPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return null;
}

/** Tab id after a rename/move. Folder and folder-search tabs follow their directory. */
function mapTabId(tab: string, from: string, to: string): string {
  if (isFolderTab(tab)) {
    const dir = folderTabPath(tab);
    const next = dir ? mapPath(dir, from, to) : null;
    return next ? folderTabId(next) : tab;
  }
  if (isFolderSearchTab(tab)) {
    const dir = folderSearchTabPath(tab);
    const next = dir != null ? mapPath(dir, from, to) : null;
    return next != null ? folderSearchTabId(next) : tab;
  }
  if (isAuxFileTab(tab)) return remapAuxFileTabId(tab, from, to);
  if (isVirtualTab(tab) || isDiffTab(tab)) return tab;
  return mapPath(tab, from, to) ?? tab;
}

function mapTabList(tabs: string[], from: string, to: string): string[] {
  return tabs.map((p) => mapTabId(p, from, to));
}

/** Remap open tabs/files when a path (file or directory) is renamed/moved. */
export function remapOpenPaths(from: string, to: string) {
  remapTabMru((tab) => mapTabId(tab, from, to));
  remapFolderCursors((p) => mapPath(p, from, to));
  remapFolderSearchSessions(
    (filePath) => mapPath(filePath, from, to),
    (id) => mapTabId(id, from, to),
  );
  openFiles.update((files) =>
    files.map((f) => {
      const next = mapPath(f.path, from, to);
      return next ? { ...f, path: next } : f;
    }),
  );
  remapFile(from, to);
  remapSvgPreview(from, to);
  remapPasteMedia(from, to);
  remapImageEdit(from, to);
  void import('../git/repo').then((m) => m.remapGitHistoryPath(from, to));
  if (/\.(http|rest)$/i.test(from)) {
    void import('../http-client/vars').then(({ remapFileVars }) =>
      import('../stores/project-history').then(({ currentProjectKey }) => {
        remapFileVars(currentProjectKey() ?? 'default', from, to);
      }),
    );
    void import('../http-client/history').then(({ remapRunHistory }) => {
      remapRunHistory(from, to);
    });
  }
  ui.update((u) => {
    const openTabs = mapTabList(u.openTabs, from, to);
    const activeTab = u.activeTab ? mapTabId(u.activeTab, from, to) : null;
    let split = u.split;
    if (split) {
      const tabs = mapTabList(split.tabs, from, to).filter((p) => !isVirtualTab(p));
      if (!tabs.length) {
        split = null;
      } else {
        const active = split.active
          ? mapPath(split.active, from, to) ?? split.active
          : null;
        split = {
          tabs,
          active: active && tabs.includes(active) ? active : tabs[tabs.length - 1] ?? null,
        };
      }
    }
    return collapseIfEmpty({ ...u, openTabs, activeTab, split });
  });
}

/** Close tabs under a deleted path (file or directory). */
function tabUnderPath(tab: string, under: (p: string) => boolean): boolean {
  if (isDiffTab(tab)) {
    const file = diffTabFilePath(tab);
    return !!file && under(file);
  }
  if (isFolderTab(tab)) {
    const dir = folderTabPath(tab);
    return !!dir && under(dir);
  }
  if (isFolderSearchTab(tab)) {
    const dir = folderSearchTabPath(tab);
    return !!dir && under(dir);
  }
  if (isAuxFileTab(tab)) return auxFileTabUnder(tab, under);
  return under(tab);
}

export function closePathsUnder(path: string) {
  const under = (p: string) => p === path || p.startsWith(`${path}/`);
  resetFolderCursorsUnder(under);
  dropFolderSearchUnder(under);
  const closing = get(openFiles)
    .filter((f) => under(f.path))
    .map((f) => f.path);
  openFiles.update((files) => files.filter((f) => !under(f.path)));
  for (const p of closing) removeFile(p);
  retainSvgPreview((p) => !under(p));
  const droppedDiffs: string[] = [];
  ui.update((u) => {
    const openTabs = u.openTabs.filter((p) => {
      if (isVirtualTab(p) && !isFolderTab(p) && !isFolderSearchTab(p) && !isAuxFileTab(p)) return true;
      if (tabUnderPath(p, under)) {
        if (isDiffTab(p)) droppedDiffs.push(p);
        return false;
      }
      return true;
    });
    for (const tab of u.openTabs) {
      if (!openTabs.includes(tab)) forgetTab('main', tab);
    }
    const activeTab =
      u.activeTab && !openTabs.includes(u.activeTab) ? pickMruActive('main', openTabs) : u.activeTab;
    let split = u.split;
    if (split) {
      const prevSplit = split.tabs;
      const tabs = prevSplit.filter((p) => {
        if (tabUnderPath(p, under)) {
          if (isDiffTab(p)) droppedDiffs.push(p);
          return false;
        }
        return true;
      });
      for (const tab of prevSplit) {
        if (!tabs.includes(tab)) forgetTab('split', tab);
      }
      if (!tabs.length) {
        split = null;
      } else {
        const active =
          split.active && !tabs.includes(split.active) ? pickMruActive('split', tabs) : split.active;
        split = { tabs, active };
      }
    }
    return collapseIfEmpty({
      ...u,
      openTabs,
      activeTab,
      split,
      focusedPane: split ? u.focusedPane : 'main',
    });
  });
  if (droppedDiffs.length) {
    void import('../git/diff-tab').then((m) => {
      for (const id of droppedDiffs) m.dropDiffTab(id);
    });
  }
  pruneFolderSearchSessions();
  syncGitHistoryWithTabs();
}

export function getSelectionText(): string | null {
  const sel = window.getSelection()?.toString();
  return sel && sel.trim() ? sel : null;
}

/** Запоминает смену активной вкладки. Повторный ui-апдейт без смены вкладки историю не двигает. */
let seenMain: string | null | undefined;
let seenSplit: string | null | undefined;

ui.subscribe((state) => {
  const splitActive = state.split?.active ?? null;
  if (state.activeTab !== seenMain) {
    seenMain = state.activeTab;
    noteTabActivated('main', state.activeTab);
  }
  if (splitActive !== seenSplit) {
    seenSplit = splitActive;
    noteTabActivated('split', splitActive);
  }
});
