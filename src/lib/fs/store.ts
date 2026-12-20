import { tick } from 'svelte';
import { tr } from '../i18n';
import { writable, get } from 'svelte/store';
import { WorkspaceFs, pickDirectory, type FsNode } from './workspace';
import type { TauriWorkspaceFs } from './tauri-workspace';
import { isLocalDisk } from './project-fs';
import { isDesktop } from '../platform/detect';
import { IdbWorkspaceFs } from '../cloud/idbFs';
import {
  clearRootHandle,
  clearRootPath,
  ensurePermission,
  openWithDirectoryPermission,
  loadCloudLink,
  loadLastCloudSession,
  loadLastMemorySession,
  loadRecentProjects,
  loadRootHandle,
  loadRootPath,
  loadRootProjectId,
  forgetRecentProject as forgetRecentProjectRecord,
  rememberRecentCloudProject,
  rememberRecentNativeProject,
  rememberRecentProject,
  deleteProjectMessages,
  rootProjectIdForOpen,
  saveCloudLink,
  saveLastCloudSession,
  saveLastMemorySession,
  saveProjectMessages,
  saveRootHandle,
  saveRootPath,
  type MemorySessionRecord,
  type RecentProjectRecord,
} from './idb';
import { clearCloudProjectFiles, getCloudProjectMeta } from './cloudIdb';
import { chooseRestoreTarget } from './restore-target';
import { isDirectoryPickerAbort, pickAndOpenRecentFolder } from './reconnect-folder';
import { messages, workspaceName, ui } from '../stores/app';
import { loadGitIgnoreFromFs, emptyGitIgnoreMatcher, isRootIgnoreFile, type GitIgnoreMatcher } from '../llm/gitignore';
import {
  emptyProjectRules,
  isProjectRuleSourcePath,
  loadProjectRulesFromFs,
  type ProjectRulesIndex,
} from '../llm/project-rules';
import {
  downloadCloudArchive,
  entriesFromArchive,
  syncIdbProjectToCloud,
  uploadArchiveToCloud,
  type SyncProgress,
} from '../cloud/sync';
import { addLocalPath, listCloudProjects } from '../cloud/api';
import { authState, refreshAuth } from '../stores/auth';
import { downloadBytes, packFromIdbFs, packFromWorkspaceFs } from '../cloud/archive';
import type { WorkspaceMode } from '../cloud/types';
import { mergeListedChildren, omitTreeChild, parentDirOf, replaceTreeNode, rewriteMovedNode } from './tree-patch';
import {
  beginProjectOpen,
  cancelOpenEpoch,
  checkpoint,
  currentOpenEpoch,
  endProjectOpen,
  isProjectOpenCancelled,
  openStep,
} from './open-control';

export type AnyWorkspaceFs = WorkspaceFs | TauriWorkspaceFs | IdbWorkspaceFs;

export const fsStore = writable<AnyWorkspaceFs | null>(null);
export const treeStore = writable<FsNode[]>([]);
export const treeExpandedStore = writable<Record<string, boolean>>({});
export const changedPathsStore = writable<Set<string>>(new Set());
export const fsReady = writable(false);
export const gitignoreStore = writable<GitIgnoreMatcher>(emptyGitIgnoreMatcher());
export const projectRulesStore = writable<ProjectRulesIndex>(emptyProjectRules());
export const workspaceMode = writable<WorkspaceMode>('local');
export const cloudProjectId = writable<string | null>(null);
/** Server updated_at captured when the cloud project was opened or last saved. */
export const cloudBaseUpdatedAt = writable<string | null>(null);
export const syncProgress = writable<SyncProgress | null>(null);
/** Short status while a project opens or a file action is still running. */
export const workspaceBusy = writable<string | null>(null);
/** True when cloud project has unsynced IDB changes. */
export const cloudDirty = writable(false);

export type RecentProject =
  | {
      kind: 'local';
      name: string;
      projectId: string;
      handle?: FileSystemDirectoryHandle;
      nativePath?: string;
      lastOpened: number;
    }
  | { kind: 'cloud'; name: string; projectId: string; lastOpened: number; updatedAt?: string };

export function markChanged(path: string) {
  if (!path) return;
  changedPathsStore.update((cur) => {
    if (cur.has(path)) return cur;
    const next = new Set(cur);
    next.add(path);
    return next;
  });
}

export function unmarkChanged(path: string) {
  if (!path) return;
  changedPathsStore.update((cur) => {
    if (!cur.has(path)) return cur;
    const next = new Set(cur);
    next.delete(path);
    return next;
  });
}

export function unmarkChangedUnder(path: string) {
  if (!path) return;
  const prefix = path.endsWith('/') ? path : `${path}/`;
  changedPathsStore.update((cur) => {
    let changed = false;
    const next = new Set<string>();
    for (const p of cur) {
      if (p === path || p.startsWith(prefix)) {
        changed = true;
        continue;
      }
      next.add(p);
    }
    return changed ? next : cur;
  });
}

export function clearChangedPaths() {
  changedPathsStore.set(new Set());
}

async function refreshGitIgnore(fs: AnyWorkspaceFs) {
  const matcher = await loadGitIgnoreFromFs(fs);
  fs.setGitIgnore(matcher);
  gitignoreStore.set(matcher);
}

async function refreshProjectRules(fs: AnyWorkspaceFs) {
  try {
    projectRulesStore.set(await loadProjectRulesFromFs(fs));
  } catch {
    projectRulesStore.set(emptyProjectRules());
  }
}

/** Reload ignore matcher and/or project rules after a file is written to disk. */
export async function refreshAfterPersistedFile(path: string) {
  const fs = getFs();
  if (!fs || !path) return;
  if (isRootIgnoreFile(path)) {
    await refreshGitIgnore(fs);
    // The matcher is fresh now: one full reindex per saved ignore file, not per keystroke.
    void import('../search/project-search').then((m) => m.reindexProjectSearch());
  }
  if (isProjectRuleSourcePath(path)) await refreshProjectRules(fs);
}

/**
 * Walk depth for the file tree (relative nesting from the walk root).
 * 1 = only direct children on open. Deeper folders stay unloaded (`children` undefined)
 * and are read one level at a time when the user expands them (`ensureTreeBranch`).
 */
export const TREE_WALK_DEPTH = 1;

export function findTreeNode(nodes: FsNode[], path: string): FsNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.children?.length) {
      const found = findTreeNode(n.children, path);
      if (found) return found;
    }
  }
  return null;
}

function setTreeNodeChildren(nodes: FsNode[], path: string, children: FsNode[]): FsNode[] {
  return nodes.map((n) => {
    if (n.path === path) return { ...n, children };
    if (n.kind === 'directory' && n.children && path.startsWith(`${n.path}/`)) {
      return { ...n, children: setTreeNodeChildren(n.children, path, children) };
    }
    return n;
  });
}

/** Paths of directories whose children are loaded, parents before children (pre-order). */
function loadedDirPaths(nodes: FsNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.kind !== 'directory' || n.children === undefined) continue;
    out.push(n.path);
    loadedDirPaths(n.children, out);
  }
  return out;
}

/**
 * Rebuild the root listing and re-read every directory that was already loaded,
 * so expanded folders keep their contents and the tree does not collapse.
 */
export async function refreshTree() {
  const fs = getFs();
  if (!fs) {
    treeStore.set([]);
    treeExpandedStore.set({});
    gitignoreStore.set(emptyGitIgnoreMatcher());
    projectRulesStore.set(emptyProjectRules());
    return;
  }
  const previouslyLoaded = loadedDirPaths(get(treeStore));
  await refreshGitIgnore(fs);
  await refreshProjectRules(fs);
  const { detectRepo, refreshStagedPaths } = await import('../git/repo');
  const { walkVisibleTree } = await import('./visible-tree');
  const hasGit = await detectRepo();
  let tree = await walkVisibleTree(fs, fs.gitignore, TREE_WALK_DEPTH);
  for (const dir of previouslyLoaded) {
    const node = findTreeNode(tree, dir);
    if (!node || node.kind !== 'directory') continue;
    const children = await walkVisibleTree(fs, fs.gitignore, TREE_WALK_DEPTH, dir, 0);
    tree = setTreeNodeChildren(tree, dir, children);
  }
  treeStore.set(tree);
  if (hasGit) void refreshStagedPaths();
}

type BusyFrame = { message: string; visible: boolean; dropped?: boolean };
const busyStack: BusyFrame[] = [];

function publishWorkspaceBusy() {
  for (let i = busyStack.length - 1; i >= 0; i--) {
    const frame = busyStack[i];
    if (frame.dropped) continue;
    if (frame.visible) {
      workspaceBusy.set(frame.message);
      return;
    }
  }
  workspaceBusy.set(null);
}

/** Show a status immediately, or after `delayMs` when the work is usually fast. */
export async function withWorkspaceBusy<T>(
  message: string,
  work: () => Promise<T>,
  opts?: { delayMs?: number },
): Promise<T> {
  const delayMs = opts?.delayMs ?? 0;
  const frame: BusyFrame = { message, visible: false };
  busyStack.push(frame);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    if (frame.dropped) return;
    frame.visible = true;
    publishWorkspaceBusy();
  };
  try {
    if (delayMs <= 0) {
      show();
      await tick();
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
        else resolve();
      });
    } else {
      timer = setTimeout(show, delayMs);
    }
    return await work();
  } finally {
    if (timer) clearTimeout(timer);
    const index = busyStack.indexOf(frame);
    if (index !== -1) busyStack.splice(index, 1);
    if (!frame.dropped) publishWorkspaceBusy();
  }
}

async function runProjectOpen(work: (token: number) => Promise<void>): Promise<boolean> {
  const token = beginProjectOpen();
  try {
    await work(token);
    return true;
  } catch (error) {
    if (isProjectOpenCancelled(error)) return false;
    throw error;
  } finally {
    endProjectOpen(token);
  }
}

/** Leave the preloader immediately. A stuck open must not apply its result afterwards. */
export function cancelProjectOpen(): void {
  const stamp = cancelOpenEpoch();
  for (const frame of busyStack) frame.dropped = true;
  busyStack.length = 0;
  workspaceBusy.set(null);
  fsStore.set(null);
  treeStore.set([]);
  treeExpandedStore.set({});
  clearChangedPaths();
  gitignoreStore.set(emptyGitIgnoreMatcher());
  projectRulesStore.set(emptyProjectRules());
  workspaceName.set(null);
  cloudProjectId.set(null);
  cloudBaseUpdatedAt.set(null);
  workspaceMode.set('local');
  cloudDirty.set(false);
  syncProgress.set(null);
  fsReady.set(false);
  ui.update((u) => ({
    ...u,
    openTabs: [],
    activeTab: null,
    split: null,
    focusedPane: 'main',
  }));
  void clearRestorePointers(stamp);
  void cleanupCancelledOpen(stamp);
}

async function clearRestorePointers(stamp: number): Promise<void> {
  const writes: (() => Promise<unknown>)[] = [
    () => saveLastCloudSession(null),
    () => saveLastMemorySession(null),
    () => clearRootHandle(),
    () => clearRootPath(),
    () => saveCloudLink(null),
  ];
  for (const write of writes) {
    if (currentOpenEpoch() !== stamp) return;
    try {
      await write();
    } catch {
      /* A cancelled open must not surface a storage error. */
    }
  }
}

async function cleanupCancelledOpen(stamp: number): Promise<void> {
  if (currentOpenEpoch() !== stamp) return;
  try {
    await resetTabs(() => currentOpenEpoch() !== stamp);
  } catch {
    /* Cleanup is best-effort after the user cancels. */
  }
  if (currentOpenEpoch() !== stamp) return;
  void import('../git/repo').then((m) => {
    if (currentOpenEpoch() !== stamp) return;
    m.resetGitState();
  });
  void import('../search/project-search').then((m) => {
    if (currentOpenEpoch() !== stamp) return;
    m.stopProjectSearch();
  });
  void import('../treesitter/service').then((m) => {
    if (currentOpenEpoch() !== stamp) return;
    m.stopTreeSitter();
  });
  void import('../editor/jump-history').then((m) => {
    if (currentOpenEpoch() !== stamp) return;
    m.clearJumpHistory();
  });
}

const FILE_BUSY_DELAY_MS = 200;

/** Status line while a named project is opening. */
export function openingProjectMessage(name?: string | null): string {
  const trimmed = name?.trim();
  const label = trimmed ? displayProjectName(trimmed) : '';
  return label ? tr('lib.fs.openingNamed', { name: label }) : tr('lib.fs.opening');
}

function pathLeafName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function withFileBusy<T>(work: () => Promise<T>): Promise<T> {
  return withWorkspaceBusy(tr('lib.fs.pleaseWait'), work, { delayMs: FILE_BUSY_DELAY_MS });
}

function treeParentLoaded(tree: FsNode[], parentPath: string): boolean {
  if (!parentPath) return true;
  const node = findTreeNode(tree, parentPath);
  return !!node && node.kind === 'directory' && node.children !== undefined;
}

/** Re-list one directory and merge it into the open tree. Does not walk the project. */
export async function refreshTreeDir(parentPath: string): Promise<void> {
  const fs = getFs();
  if (!fs) return;
  if (!treeParentLoaded(get(treeStore), parentPath)) return;
  const { listTreeChildNames } = await import('./visible-tree');
  const names = await listTreeChildNames(fs, parentPath);
  treeStore.update((tree) => {
    if (!treeParentLoaded(tree, parentPath)) return tree;
    const existing = parentPath ? findTreeNode(tree, parentPath)?.children : tree;
    const merged = mergeListedChildren(existing, names, parentPath, fs.gitignore);
    if (!parentPath) return merged;
    return setTreeNodeChildren(tree, parentPath, merged);
  });
}

/**
 * Re-read a directory and every already-loaded descendant, like refreshTree but scoped
 * to one branch. Unloaded folders stay unloaded until the user expands them.
 */
export async function refreshTreeSubtree(dirPath: string): Promise<void> {
  const fs = getFs();
  if (!fs || !dirPath) return;
  const node = findTreeNode(get(treeStore), dirPath);
  if (!node || node.kind !== 'directory') return;
  if (node.children === undefined) {
    await ensureTreeBranch(dirPath);
    return;
  }
  const previouslyLoaded = [dirPath, ...loadedDirPaths(node.children)];
  const { walkVisibleTree } = await import('./visible-tree');
  let tree = get(treeStore);
  for (const dir of previouslyLoaded) {
    const current = findTreeNode(tree, dir);
    if (!current || current.kind !== 'directory') continue;
    const children = await walkVisibleTree(fs, fs.gitignore, TREE_WALK_DEPTH, dir, 0);
    tree = setTreeNodeChildren(tree, dir, children);
  }
  treeStore.set(tree);
}

export function captureTreeNode(path: string): FsNode | null {
  return findTreeNode(get(treeStore), path);
}

/** Remove a row before the disk call so the click is visible immediately. */
export function dropTreeEntry(path: string): void {
  const name = path.split('/').pop();
  if (!name) return;
  const parent = parentDirOf(path);
  treeStore.update((tree) => omitTreeChild(tree, parent, name));
}

/** Refresh the source and destination parents, then put a moved directory's children back. */
export async function refreshTreeAfterMove(from: string, to: string, captured: FsNode | null): Promise<void> {
  const fs = getFs();
  const fromParent = parentDirOf(from);
  const toParent = parentDirOf(to);
  await refreshTreeDir(fromParent);
  if (toParent !== fromParent) await refreshTreeDir(toParent);
  if (!fs || !captured || captured.kind !== 'directory') return;
  const moved = rewriteMovedNode(captured, to, fs.gitignore);
  treeStore.update((tree) => replaceTreeNode(tree, to, moved));
}

/** Walk only the copied directory and attach it. */
export async function loadTreeBranch(path: string): Promise<void> {
  const fs = getFs();
  if (!fs || !path) return;
  const node = findTreeNode(get(treeStore), path);
  if (!node || node.kind !== 'directory') return;
  const { walkVisibleTree } = await import('./visible-tree');
  const children = await walkVisibleTree(fs, fs.gitignore, TREE_WALK_DEPTH, path, 0);
  treeStore.update((tree) => setTreeNodeChildren(tree, path, children));
}

/** Load children for a directory that was truncated by walk depth (`children` undefined). */
export async function ensureTreeBranch(path: string) {
  const fs = getFs();
  if (!fs || !path) return;
  const node = findTreeNode(get(treeStore), path);
  if (!node || node.kind !== 'directory') return;
  if (node.children !== undefined) return;
  const { walkVisibleTree } = await import('./visible-tree');
  const children = await walkVisibleTree(fs, fs.gitignore, TREE_WALK_DEPTH, path, 0);
  treeStore.update((tree) => setTreeNodeChildren(tree, path, children));
}

/**
 * Load the directories on the way to `filePath`, root to leaf, so the tree (and the agent's
 * project structure, which shows ancestors of the active file) has them. Runs one level per step.
 */
export async function ensureTreeAncestors(filePath: string): Promise<void> {
  const parts = filePath.split('/').filter(Boolean);
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    await ensureTreeBranch(acc);
  }
}

/** File the tree should reveal (expand to, highlight, scroll). FileTree consumes it and resets to null. */
export const treeRevealStore = writable<string | null>(null);

/**
 * Load and expand every folder on the way to `filePath`, then ask FileTree to show the file.
 * The root listing must already contain the top-level folder, so refresh the tree first.
 */
export async function revealTreePath(filePath: string): Promise<void> {
  await ensureTreeAncestors(filePath);
  const parts = filePath.split('/').filter(Boolean);
  treeExpandedStore.update((cur) => {
    const next: Record<string, boolean> = { ...cur };
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      next[acc] = true;
    }
    return next;
  });
  treeRevealStore.set(filePath);
}

function getFs(): AnyWorkspaceFs | null {
  return get(fsStore);
}

async function hydrateTabs() {
  const { restoreOpenTabs } = await import('./editor');
  await restoreOpenTabs();
  const { syncPlanTabWithState } = await import('../stores/plan');
  syncPlanTabWithState();
  const { startDesktopOpenFileWatch } = await import('./desktop-file-watch');
  startDesktopOpenFileWatch();
}

/**
 * Starts the language servers enabled for the open project (`lspPrefs:<projectKey>`).
 * Desktop folders pass their absolute root; web and cloud projects have no disk root.
 */
function startWorkspaceLsp(): void {
  const fs = get(fsStore);
  const rootPath = fs && 'rootPath' in fs && typeof fs.rootPath === 'string' ? fs.rootPath : null;
  const name = get(workspaceName) ?? '';
  void Promise.all([import('../lsp/session'), import('../toast')])
    .then(([session, toast]) => session.startProjectLsp({ rootPath, name, onToast: toast.emitToast }))
    .catch((e) => console.warn('failed to start LSP', e));
}

async function stopWorkspaceKeepingTabs(isStale?: () => boolean) {
  const [{ clearOpenFiles }, { cancelPlan }, { stopAllAgents }, { deactivateProjectHistory, flushProjectHistory }, { stopEmbeddingIndex }, { stopProjectLsp }] =
    await Promise.all([
      import('./editor'),
      import('../stores/plan'),
      import('../agent/loop'),
      import('../stores/project-history'),
      import('../embedding/service'),
      import('../lsp/session'),
    ]);
  if (isStale?.()) return;
  stopAllAgents();
  cancelPlan();
  deactivateProjectHistory();
  await stopEmbeddingIndex();
  if (isStale?.()) return;
  await stopProjectLsp();
  if (isStale?.()) return;
  await flushProjectHistory();
  if (isStale?.()) return;
  clearOpenFiles();
  const [{ resetGitState }, { stopProjectSearch }, { stopTreeSitter }] = await Promise.all([
    import('../git/repo'),
    import('../search/project-search'),
    import('../treesitter/service'),
  ]);
  if (isStale?.()) return;
  resetGitState();
  stopProjectSearch();
  stopTreeSitter();
}

async function resetTabs(isStale?: () => boolean) {
  await stopWorkspaceKeepingTabs(isStale);
  if (isStale?.()) return;
  ui.update((u) => ({
    ...u,
    openTabs: [],
    activeTab: null,
    split: null,
    focusedPane: 'main',
  }));
}

type EditorTabSnapshot = {
  openTabs: string[];
  activeTab: string | null;
  split: { tabs: string[]; active: string | null } | null;
  focusedPane: 'main' | 'split';
};

function snapshotEditorTabs(): EditorTabSnapshot {
  const state = get(ui);
  return {
    openTabs: [...state.openTabs],
    activeTab: state.activeTab,
    split: state.split ? { tabs: [...state.split.tabs], active: state.split.active } : null,
    focusedPane: state.focusedPane,
  };
}

function restoreEditorTabs(snapshot: EditorTabSnapshot): void {
  ui.update((state) => ({
    ...state,
    openTabs: snapshot.openTabs,
    activeTab: snapshot.activeTab,
    split: snapshot.split,
    focusedPane: snapshot.focusedPane,
  }));
}

async function currentProjectKeyForReload(
  fs: AnyWorkspaceFs,
  cloudId: string | null,
  localProjectId: string | null,
): Promise<string> {
  if (fs instanceof IdbWorkspaceFs) {
    return cloudId ? `cloud:${cloudId}` : `temp:${fs.projectId}`;
  }
  const projectId = localProjectId || (await rootProjectIdForOpen());
  return `local:${projectId}`;
}

async function reopenCloudWorkspace(
  projectId: string,
  name: string,
  updatedAt: string | undefined,
  token: number,
): Promise<void> {
  const baseUpdatedAt = await openStep(token, () => resolveCloudUpdatedAt(projectId, updatedAt));
  cloudBaseUpdatedAt.set(baseUpdatedAt);
  const report = (p: SyncProgress) => {
    syncProgress.set(p.phase === 'done' || p.phase === 'error' ? null : p);
  };
  let fs = await openStep(token, () => IdbWorkspaceFs.open(projectId, name));
  const paths = await openStep(token, () => fs.listPaths(1));
  if (paths.length === 0) {
    report({ phase: 'download', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.downloadingArchive') });
    const archive = await openStep(token, () => downloadCloudArchive(projectId, report));
    const entries = entriesFromArchive(archive);
    checkpoint(token);
    fs = await openStep(token, async () => {
      const created = await IdbWorkspaceFs.createEmpty(projectId, name);
      await created.replaceAll(entries);
      return created;
    });
  }
  checkpoint(token);
  fsStore.set(fs);
  workspaceName.set(name);
  cloudProjectId.set(projectId);
  workspaceMode.set('cloud');
  cloudDirty.set(fs.dirty);
  syncProgress.set(null);
  await finishProjectOpen(token, `cloud:${projectId}`);
}

/**
 * Re-open the current desktop project in this window so Git, LSP, and the tree
 * pick up changes made outside the IDE (for example `git init`).
 * Open tabs stay in `ui`; dirty editor buffers are re-read from disk.
 */
export async function reloadCurrentProject(): Promise<void> {
  if (!isDesktop()) return;
  const fs = getFs();
  if (!fs || !get(fsReady)) return;

  const tabs = snapshotEditorTabs();
  const name = get(workspaceName);
  const cloudId = get(cloudProjectId);
  const mode = get(workspaceMode);
  const link = await loadCloudLink();
  const nativeRoot =
    'rootPath' in fs && typeof fs.rootPath === 'string' && fs.rootPath.trim()
      ? fs.rootPath
      : await loadRootPath();
  const localProjectId = nativeRoot ? await loadRootProjectId() : null;
  const memorySession = mode === 'cloud' && !cloudId ? await loadLastMemorySession() : null;
  const cloudUpdatedAt = get(cloudBaseUpdatedAt) ?? undefined;
  const projectKey = await currentProjectKeyForReload(fs, cloudId, localProjectId);

  await runProjectOpen((token) =>
    withWorkspaceBusy(openingProjectMessage(name), async () => {
      try {
        await stopWorkspaceKeepingTabs(() => currentOpenEpoch() !== token);
        restoreEditorTabs(tabs);
        checkpoint(token);
        if (nativeRoot) {
          await activateLocalPath(nativeRoot, link, localProjectId ?? undefined, token);
          return;
        }
        if (memorySession) {
          const restored = await restoreMemorySession(memorySession, token);
          if (!restored) throw new Error(tr('lib.fs.reloadFailed'));
          return;
        }
        if (cloudId) {
          await reopenCloudWorkspace(cloudId, name || fs.name, cloudUpdatedAt, token);
          return;
        }
        throw new Error(tr('lib.fs.reloadFailed'));
      } catch (error) {
        restoreEditorTabs(tabs);
        if (get(fsStore)) {
          try {
            await finishProjectOpen(token, projectKey);
          } catch {
            /* Keep the previous workspace if recovery itself fails. */
          }
        }
        throw error;
      }
    }),
  );
}

/** Drop cached cloud workspace files from IndexedDB so reopen downloads fresh and storage stays bounded. */
async function clearCurrentCloudCache(): Promise<void> {
  const fs = get(fsStore);
  const idFromFs = fs instanceof IdbWorkspaceFs ? fs.projectId : null;
  const projectId = idFromFs || get(cloudProjectId);
  if (!projectId) return;
  try {
    await clearCloudProjectFiles(projectId);
  } catch (e) {
    console.warn('failed to clear cloud IDB cache', e);
  }
}

/** Drop the unsaved in-browser project so a later reload does not reopen it. */
async function clearMemorySession(): Promise<void> {
  const session = await loadLastMemorySession();
  if (!session) return;
  try {
    await clearCloudProjectFiles(session.tempId);
    await deleteProjectMessages(`temp:${session.tempId}`);
  } catch (e) {
    console.warn('failed to clear memory project', e);
  }
  await saveLastMemorySession(null);
}

async function finishProjectOpen(token: number, projectKey: string): Promise<void> {
  await openStep(
    token,
    async () => {
      const { activateProjectHistory } = await import('../stores/project-history');
      await activateProjectHistory(projectKey);
    },
  );
  await openStep(token, () => refreshTree());
  await openStep(token, () => hydrateTabs());
  checkpoint(token);
  fsReady.set(true);
  startWorkspaceLsp();
  void import('../search/project-search').then((m) => m.reindexProjectSearch());
  void import('../agent/host-environment').then((m) => m.refreshHostEnvironment());
}

async function activateLocalHandle(
  handle: FileSystemDirectoryHandle,
  link: { projectId: string; name: string } | null | undefined,
  preferredProjectId: string | undefined,
  token: number,
): Promise<void> {
  const ok = await openStep(token, () => ensurePermission(handle, 'readwrite'));
  if (!ok) throw new Error(tr('lib.fs.noFolderAccess'));
  await openStep(token, () => saveRootHandle(handle));
  await openStep(token, () => clearRootPath());
  const ws = new WorkspaceFs(handle);
  const projectId = await openStep(token, () => rootProjectIdForOpen(preferredProjectId));
  await openStep(token, async () => {
    await saveLastCloudSession(null);
    await clearMemorySession();
  });
  if (link) {
    await openStep(token, () => saveCloudLink(link));
    cloudProjectId.set(link.projectId);
  } else {
    await openStep(token, () => saveCloudLink(null));
    cloudProjectId.set(null);
    cloudBaseUpdatedAt.set(null);
  }
  workspaceMode.set('local');
  cloudDirty.set(false);
  fsStore.set(ws);
  workspaceName.set(ws.name);
  await finishProjectOpen(token, `local:${projectId}`);
  if (currentOpenEpoch() !== token) return;
  void rememberRecentProject(handle, ws.name, projectId).catch(() => {
    /* The folder is already open; a slow recent-list write must not block it. */
  });
}

async function activateLocalPath(
  root: string,
  link: { projectId: string; name: string } | null | undefined,
  preferredProjectId: string | undefined,
  token: number,
): Promise<void> {
  const ready = await openStep(token, () => import('./tauri-workspace'));
  const ok = await openStep(token, () => ready.nativeRootReady(root));
  if (!ok) throw new Error(tr('lib.fs.noFolderAccess'));
  await openStep(token, async () => {
    await clearRootHandle();
    await saveRootPath(root);
  });
  const ws = new ready.TauriWorkspaceFs(root);
  const projectId = await openStep(
    token,
    () => rememberRecentNativeProject(root, ws.name, preferredProjectId),
  );
  await openStep(token, async () => {
    await saveLastCloudSession(null);
    await clearMemorySession();
  });
  if (link) {
    await openStep(token, () => saveCloudLink(link));
    cloudProjectId.set(link.projectId);
  } else {
    await openStep(token, () => saveCloudLink(null));
    cloudProjectId.set(null);
    cloudBaseUpdatedAt.set(null);
  }
  workspaceMode.set('local');
  cloudDirty.set(false);
  fsStore.set(ws);
  workspaceName.set(ws.name);
  await finishProjectOpen(token, `local:${projectId}`);
}

type DiskWriter = {
  createDirectory(relPath: string): Promise<void>;
  writeFile(relPath: string, content: string, create?: boolean): Promise<void>;
  writeBytes?(relPath: string, data: Uint8Array): Promise<void>;
};

async function writeMemoryProjectToDisk(dest: DiskWriter, source: IdbWorkspaceFs): Promise<void> {
  const { openFiles } = await import('./editor');
  const dirty = new Map(get(openFiles).map((file) => [file.path, file.content]));
  const entries = source.exportEntries();
  const written = new Set<string>();

  const dirs = entries
    .filter((entry) => entry.kind === 'directory' && entry.path)
    .sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  for (const dir of dirs) {
    await dest.createDirectory(dir.path);
    written.add(dir.path);
  }

  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.path) continue;
    written.add(entry.path);
    const edited = dirty.get(entry.path);
    if (edited != null) {
      await dest.writeFile(entry.path, edited, true);
      continue;
    }
    if (entry.bytes && dest.writeBytes) {
      await dest.writeBytes(entry.path, entry.bytes);
      continue;
    }
    await dest.writeFile(entry.path, entry.content ?? '', true);
  }

  for (const [path, content] of dirty) {
    if (!path || written.has(path)) continue;
    await dest.writeFile(path, content, true);
  }
}

/**
 * Copy an in-memory or cloud project into a chosen folder and open that folder.
 * A cloud id stays linked so later uploads pack the local folder.
 * Returns false when the folder picker is cancelled.
 */
export async function materializeMemoryProject(): Promise<boolean> {
  const fs = getFs();
  if (!(fs instanceof IdbWorkspaceFs)) {
    throw new Error(tr('lib.fs.saveFolderScope'));
  }

  const cloudId = get(cloudProjectId);
  const link = cloudId ? { projectId: cloudId, name: get(workspaceName) || fs.name } : null;
  const { projectChatSnapshot } = await import('../stores/project-history');

  if (isDesktop()) {
    const { pickNativeDirectory, TauriWorkspaceFs } = await import('./tauri-workspace');
    const root = await pickNativeDirectory();
    if (!root) return false;
    const dest = new TauriWorkspaceFs(root);
    await writeMemoryProjectToDisk(dest, fs);
    const projectId = await rememberRecentNativeProject(root, dest.name);
    await saveProjectMessages(`local:${projectId}`, projectChatSnapshot());
    clearChangedPaths();
    const opened = await runProjectOpen((token) =>
      withWorkspaceBusy(openingProjectMessage(dest.name), () =>
        activateLocalPath(root, link, projectId, token),
      ),
    );
    return opened;
  }

  let handle: FileSystemDirectoryHandle;
  try {
    handle = await pickDirectory();
  } catch (err) {
    if (isDirectoryPickerAbort(err)) return false;
    throw err;
  }
  const dest = new WorkspaceFs(handle);
  await writeMemoryProjectToDisk(dest, fs);
  const projectId = await rememberRecentProject(handle, dest.name);
  await saveProjectMessages(`local:${projectId}`, projectChatSnapshot());
  clearChangedPaths();
  return runProjectOpen((token) =>
    withWorkspaceBusy(openingProjectMessage(dest.name), () =>
      activateLocalHandle(handle, link, projectId, token),
    ),
  );
}

/** Open an already chosen native folder in this window. */
export async function openLocalFolder(root: string): Promise<void> {
  await runProjectOpen((token) =>
    withWorkspaceBusy(openingProjectMessage(pathLeafName(root)), async () => {
      clearChangedPaths();
      await openStep(token, () => clearCurrentCloudCache());
      await openStep(token, () => resetTabs());
      await activateLocalPath(root, null, undefined, token);
    }),
  );
}

/** Open a folder or cloud project passed to a new desktop process. */
export async function openStartupProject(target: { kind: 'folder' | 'cloud'; value: string }): Promise<void> {
  if (target.kind === 'folder') {
    await openLocalFolder(target.value);
    return;
  }
  await runProjectOpen(async (token) => {
    await openStep(token, () => refreshAuth());
    let name = tr('lib.fs.cloudProjectFallback');
    let updatedAt: string | undefined;
    await openStep(
      token,
      async () => {
        try {
          const projects = await listCloudProjects();
          const found = projects.find((p) => p.id === target.value);
          if (found) {
            name = found.name;
            updatedAt = found.updated_at;
          }
        } catch {
          /* The id is enough; the list is only for the title. */
        }
      },
    );
    await openCloudProject(target.value, name, updatedAt);
    checkpoint(token);
  });
}

export async function openProject(): Promise<boolean> {
  if (isDesktop()) {
    const { pickNativeDirectory } = await import('./tauri-workspace');
    const root = await pickNativeDirectory();
    if (!root) return false;
    await openLocalFolder(root);
    return true;
  }
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await pickDirectory();
  } catch (err) {
    if (isDirectoryPickerAbort(err)) return false;
    throw err;
  }
  return runProjectOpen((token) =>
    withWorkspaceBusy(openingProjectMessage(handle.name), async () => {
      clearChangedPaths();
      await openStep(token, () => clearCurrentCloudCache());
      await openStep(token, () => resetTabs());
      await activateLocalHandle(handle, null, crypto.randomUUID(), token);
    }),
  );
}

async function restoreMemorySession(session: MemorySessionRecord, token: number): Promise<boolean> {
  const meta = await openStep(token, () => getCloudProjectMeta(session.tempId));
  if (!meta) {
    await openStep(token, () => saveLastMemorySession(null));
    return false;
  }
  const fs = await openStep(token, () => IdbWorkspaceFs.open(session.tempId, session.name));
  checkpoint(token);
  fsStore.set(fs);
  workspaceName.set(fs.name);
  cloudProjectId.set(null);
  cloudBaseUpdatedAt.set(null);
  workspaceMode.set('cloud');
  cloudDirty.set(fs.dirty);
  syncProgress.set(null);
  await finishProjectOpen(token, `temp:${session.tempId}`);
  return true;
}

export async function tryRestoreProject(): Promise<boolean> {
  const token = beginProjectOpen();
  try {
    if (isDesktop()) {
      const root = await openStep(token, () => loadRootPath());
      if (root) {
        const native = await openStep(token, () => import('./tauri-workspace'));
        const ready = await openStep(token, () => native.nativeRootReady(root));
        if (!ready) return false;
        const link = await openStep(token, () => loadCloudLink());
        await withWorkspaceBusy(
          openingProjectMessage(link?.name || get(workspaceName) || pathLeafName(root)),
          () => activateLocalPath(root, link, undefined, token),
        );
        checkpoint(token);
        return true;
      }
    }
    const handle = await openStep(token, () => loadRootHandle());
    if (!isDesktop() && handle) {
      const ok = await openStep(token, () => ensurePermission(handle, 'readwrite'));
      if (!ok) return false;
      const link = await openStep(token, () => loadCloudLink());
      await withWorkspaceBusy(
        openingProjectMessage(link?.name || get(workspaceName) || handle.name),
        () => activateLocalHandle(handle, link, undefined, token),
      );
      checkpoint(token);
      return true;
    }
    const session = await openStep(token, () => loadLastCloudSession());
    const memory = session ? null : await openStep(token, () => loadLastMemorySession());
    let authenticated = false;
    if (session) {
      await openStep(token, () => refreshAuth());
      authenticated = get(authState).status === 'authenticated';
    }
    const target = chooseRestoreTarget({
      hasLocalHandle: false,
      hasCloudSession: !!session,
      authenticated,
      hasMemorySession: !!memory,
    });
    if (target === 'cloud' && session) {
      await withWorkspaceBusy(openingProjectMessage(session.name), () =>
        openCloudProject(session.projectId, session.name, undefined, { restore: true }),
      );
      checkpoint(token);
      return true;
    }
    if (target === 'memory' && memory) {
      const restored = await withWorkspaceBusy(openingProjectMessage(memory.name), () =>
        restoreMemorySession(memory, token),
      );
      checkpoint(token);
      return restored;
    }
    return false;
  } catch {
    return false;
  } finally {
    endProjectOpen(token);
  }
}

export async function changeProject(): Promise<void> {
  await openProject();
}

/** Default title of a project created with «Создать». Not a valid cloud name. */
export const DEFAULT_MEMORY_PROJECT_NAME = 'Новый проект';

export function isDefaultProjectName(name: string | null | undefined): boolean {
  return (name?.trim() ?? '') === DEFAULT_MEMORY_PROJECT_NAME;
}

/** Visible title. The stored sentinel stays Russian so cloud naming and old sessions keep working. */
export function displayProjectName(name: string | null | undefined): string {
  const trimmed = name?.trim() ?? '';
  if (!trimmed) return '';
  return isDefaultProjectName(trimmed) ? tr('shell.project.untitled') : trimmed;
}

export function isAcceptableCloudProjectName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed !== DEFAULT_MEMORY_PROJECT_NAME;
}

/** Rename the unsaved in-browser project. Local folders keep their directory name. */
export async function renameOpenMemoryProject(name: string): Promise<void> {
  const trimmed = name.trim();
  if (!isAcceptableCloudProjectName(trimmed)) {
    throw new Error(tr('lib.fs.projectNameRequired'));
  }
  const fs = getFs();
  if (!(fs instanceof IdbWorkspaceFs) || get(cloudProjectId)) {
    throw new Error(tr('lib.fs.projectNameBeforeCloud'));
  }
  await fs.setDisplayName(trimmed);
  workspaceName.set(fs.name);
  await saveLastMemorySession({ tempId: fs.projectId, name: fs.name });
}

/** Empty in-browser project. It is not a cloud project until the user saves it. */
export async function createMemoryProject(opts?: {
  name?: string;
  initialFile?: { name: string; content: string };
}): Promise<void> {
  await runProjectOpen((token) =>
    withWorkspaceBusy(openingProjectMessage(opts?.name || DEFAULT_MEMORY_PROJECT_NAME), () =>
      createMemoryProjectNow(opts, token),
    ),
  );
}

async function createMemoryProjectNow(
  opts: { name?: string; initialFile?: { name: string; content: string } } | undefined,
  token: number,
): Promise<void> {
  clearChangedPaths();
  await openStep(token, () => clearCurrentCloudCache());
  await openStep(token, () => resetTabs());
  await openStep(token, async () => {
    await clearRootHandle();
    await clearRootPath();
    await saveCloudLink(null);
    await saveLastCloudSession(null);
    await clearMemorySession();
  });

  const tempId = crypto.randomUUID();
  const name = opts?.name?.trim() || DEFAULT_MEMORY_PROJECT_NAME;
  const fs = await openStep(token, () => IdbWorkspaceFs.createEmpty(tempId, name));
  if (opts?.initialFile) {
    const file = opts.initialFile;
    await openStep(token, () => fs.writeFile(file.name, file.content));
  }

  checkpoint(token);
  fsStore.set(fs);
  workspaceName.set(fs.name);
  cloudProjectId.set(null);
  cloudBaseUpdatedAt.set(null);
  workspaceMode.set('cloud');
  cloudDirty.set(fs.dirty);
  syncProgress.set(null);

  await openStep(token, () => saveLastMemorySession({ tempId, name: fs.name }));
  await openStep(token, async () => {
    const { activateProjectHistory } = await import('../stores/project-history');
    await activateProjectHistory(`temp:${tempId}`);
  });
  await openStep(token, () => refreshTree());
  if (opts?.initialFile) {
    const fileName = opts.initialFile.name;
    await openStep(token, async () => {
      const { openFileTab } = await import('./editor');
      await openFileTab(fileName);
    });
  } else {
    await openStep(token, () => hydrateTabs());
  }
  checkpoint(token);
  fsReady.set(true);
  startWorkspaceLsp();
  void import('../search/project-search').then((m) => m.reindexProjectSearch());
  void import('../agent/host-environment').then((m) => m.refreshHostEnvironment());
}

/** Drop the open workspace from memory without writing IndexedDB (storage is about to be deleted). */
export async function discardOpenWorkspace(): Promise<void> {
  fsStore.set(null);
  treeStore.set([]);
  treeExpandedStore.set({});
  clearChangedPaths();
  gitignoreStore.set(emptyGitIgnoreMatcher());
  projectRulesStore.set(emptyProjectRules());
  workspaceName.set(null);
  cloudProjectId.set(null);
  cloudBaseUpdatedAt.set(null);
  workspaceMode.set('local');
  cloudDirty.set(false);
  syncProgress.set(null);
  fsReady.set(false);
  await resetTabs();
  void import('../git/repo').then((m) => m.resetGitState());
  void import('../search/project-search').then((m) => m.stopProjectSearch());
  void import('../treesitter/service').then((m) => m.stopTreeSitter());
  void import('../editor/jump-history').then((m) => m.clearJumpHistory());
}

export async function closeProject(): Promise<void> {
  await clearCurrentCloudCache();
  await clearRootHandle();
  await clearRootPath();
  await saveCloudLink(null);
  await saveLastCloudSession(null);
  await clearMemorySession();
  fsStore.set(null);
  treeStore.set([]);
  treeExpandedStore.set({});
  clearChangedPaths();
  gitignoreStore.set(emptyGitIgnoreMatcher());
  projectRulesStore.set(emptyProjectRules());
  workspaceName.set(null);
  cloudProjectId.set(null);
  cloudBaseUpdatedAt.set(null);
  workspaceMode.set('local');
  cloudDirty.set(false);
  syncProgress.set(null);
  fsReady.set(false);
  await resetTabs();
  void import('../git/repo').then((m) => m.resetGitState());
  void import('../search/project-search').then((m) => m.stopProjectSearch());
  void import('../treesitter/service').then((m) => m.stopTreeSitter());
  void import('../editor/jump-history').then((m) => m.clearJumpHistory());
}

export async function forgetRecentProject(project: RecentProject): Promise<void> {
  await forgetRecentProjectRecord(project.kind, project.projectId);
}

export async function listRecentProjects(): Promise<RecentProject[]> {
  const list = await loadRecentProjects();
  const visible = isDesktop()
    ? list.filter((r) => r.kind === 'cloud' || Boolean(r.nativePath))
    : list.filter((r) => r.kind === 'cloud' || Boolean(r.handle));
  return visible.map((r: RecentProjectRecord) => {
    if (r.kind === 'cloud') {
      return { kind: 'cloud' as const, name: r.name, projectId: r.projectId, lastOpened: r.lastOpened };
    }
    return {
      kind: 'local' as const,
      name: r.name,
      projectId: r.projectId,
      handle: r.handle,
      nativePath: r.nativePath,
      lastOpened: r.lastOpened,
    };
  });
}

export async function openRecentProject(project: RecentProject): Promise<void> {
  const open = () =>
    runProjectOpen((token) =>
      withWorkspaceBusy(openingProjectMessage(project.name), () => openRecentProjectNow(project, token)),
    );
  if (!isDesktop() && project.kind === 'local') {
    await openWithDirectoryPermission(project.handle, open);
    return;
  }
  await open();
}

/** Re-pick a recent web folder from a fresh click and keep its project id. */
export async function reopenRecentLocalFolder(project: RecentProject): Promise<boolean> {
  if (project.kind !== 'local' || isDesktop()) return false;
  const outcome = await pickAndOpenRecentFolder({
    projectId: project.projectId,
    pick: () => pickDirectory(),
    open: (handle, projectId) =>
      runProjectOpen((token) =>
        withWorkspaceBusy(openingProjectMessage(handle.name), () =>
          openPickedRecentHandle(handle, projectId, token),
        ),
      ).then(() => undefined),
  });
  return outcome === 'opened';
}

async function openPickedRecentHandle(
  handle: FileSystemDirectoryHandle,
  projectId: string,
  token: number,
): Promise<void> {
  checkpoint(token);
  clearChangedPaths();
  await openStep(token, () => clearCurrentCloudCache());
  await openStep(token, () => resetTabs());
  const link = await openStep(token, () => loadCloudLink());
  await activateLocalHandle(handle, link, projectId, token);
}

async function openRecentProjectNow(project: RecentProject, token: number): Promise<void> {
  checkpoint(token);
  clearChangedPaths();
  await openStep(token, () => clearCurrentCloudCache());
  await openStep(token, () => resetTabs());
  if (project.kind === 'cloud') {
    await openCloudProject(project.projectId, project.name, project.updatedAt, { quiet: true });
    checkpoint(token);
    return;
  }
  const link = await openStep(token, () => loadCloudLink());
  if (isDesktop()) {
    if (!project.nativePath) throw new Error(tr('lib.fs.noFolderAccess'));
    await activateLocalPath(project.nativePath, link, project.projectId, token);
    return;
  }
  if (!project.handle) throw new Error(tr('lib.fs.noFolderAccess'));
  await activateLocalHandle(project.handle, link, project.projectId, token);
}

async function resolveCloudUpdatedAt(projectId: string, updatedAt?: string): Promise<string | null> {
  const given = updatedAt?.trim();
  if (given) return given;
  try {
    const projects = await listCloudProjects();
    return projects.find((p) => p.id === projectId)?.updated_at ?? null;
  } catch {
    return null;
  }
}

export async function openCloudProject(
  projectId: string,
  name: string,
  updatedAt?: string,
  opts?: { restore?: boolean; quiet?: boolean },
): Promise<void> {
  await runProjectOpen(async (token) => {
    if (opts?.restore || opts?.quiet) {
      await openCloudProjectNow(projectId, name, updatedAt, opts, token);
      return;
    }
    await withWorkspaceBusy(openingProjectMessage(name), () =>
      openCloudProjectNow(projectId, name, updatedAt, opts, token),
    );
  });
}

async function openCloudProjectNow(
  projectId: string,
  name: string,
  updatedAt: string | undefined,
  opts: { restore?: boolean; quiet?: boolean } | undefined,
  token: number,
): Promise<void> {
  checkpoint(token);
  const baseUpdatedAt = await openStep(
    token,
    () => resolveCloudUpdatedAt(projectId, updatedAt),
  );
  cloudBaseUpdatedAt.set(baseUpdatedAt);
  const link = await openStep(token, () => loadCloudLink());
  if (isDesktop()) {
    const nativePath = await openStep(token, () => loadRootPath());
    if (link?.projectId === projectId && nativePath) {
      try {
        clearChangedPaths();
        await openStep(token, () => clearCurrentCloudCache());
        await openStep(token, () => resetTabs());
        await openStep(token, () =>
          activateLocalPath(nativePath, { projectId, name: link.name || name }, undefined, token),
        );
        return;
      } catch (error) {
        if (isProjectOpenCancelled(error)) throw error;
        /* fall through to cloud IDB */
      }
    }
  }
  const handle = await openStep(token, () => loadRootHandle());
  if (!isDesktop() && link?.projectId === projectId && handle) {
    try {
      const ok = await openStep(token, () => ensurePermission(handle, 'readwrite'));
      if (ok) {
        clearChangedPaths();
        await openStep(token, () => clearCurrentCloudCache());
        await openStep(token, () => resetTabs());
        await openStep(token, () =>
          activateLocalHandle(handle, { projectId, name: link.name || name }, undefined, token),
        );
        return;
      }
    } catch (error) {
      if (isProjectOpenCancelled(error)) throw error;
      /* fall through to cloud IDB */
    }
  }

  if (!opts?.restore) {
    clearChangedPaths();
    await openStep(token, () => clearCurrentCloudCache());
    await openStep(token, () => resetTabs());
  }
  await openStep(token, async () => {
    await clearRootHandle();
    await clearRootPath();
    await saveCloudLink(null);
    await clearMemorySession();
  });

  const report = (p: SyncProgress) => {
    syncProgress.set(p.phase === 'done' || p.phase === 'error' ? null : p);
  };

  let fs = await openStep(token, () => IdbWorkspaceFs.open(projectId, name));
  const paths = await openStep(token, () => fs.listPaths(1));
  if (paths.length === 0) {
    report({ phase: 'download', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.downloadingArchive') });
    const archive = await openStep(token, () => downloadCloudArchive(projectId, report));
    const entries = entriesFromArchive(archive);
    checkpoint(token);
    fs = await openStep(
      token,
      async () => {
        const created = await IdbWorkspaceFs.createEmpty(projectId, name);
        await created.replaceAll(entries);
        return created;
      },
    );
  }

  checkpoint(token);
  fsStore.set(fs);
  workspaceName.set(name);
  cloudProjectId.set(projectId);
  workspaceMode.set('cloud');
  cloudDirty.set(fs.dirty);
  syncProgress.set(null);
  await finishProjectOpen(token, `cloud:${projectId}`);
  // handles holds chat history and directory handles; a slow write must not keep the preloader up.
  void persistCloudOpen(token, projectId, name);
}

function persistCloudOpen(token: number, projectId: string, name: string): Promise<void> {
  return (async () => {
    try {
      checkpoint(token);
      await openStep(token, () => rememberRecentCloudProject(projectId, name));
      await openStep(token, () => saveLastCloudSession({ projectId, name }));
    } catch (error) {
      if (isProjectOpenCancelled(error)) return;
    }
  })();
}

/** Local → Cloud upload; session stays local (FSA + tabs unchanged). */
export async function importLocalToCloud(
  onProgress?: (p: SyncProgress) => void,
  projectName?: string,
): Promise<void> {
  const fs = getFs();
  if (!isLocalDisk(fs)) throw new Error(tr('lib.fs.importLocalOnly'));
  const cloudName = projectName?.trim() || fs.name;

  const report = (p: SyncProgress) => {
    syncProgress.set(p.phase === 'done' || p.phase === 'error' ? null : p);
    onProgress?.(p);
  };

  try {
    report({ phase: 'pack', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.packing') });
    const archive = await packFromWorkspaceFs(fs);
    const existingId = get(cloudProjectId);
    let baseUpdatedAt = get(cloudBaseUpdatedAt);
    if (existingId && !baseUpdatedAt) {
      baseUpdatedAt = await resolveCloudUpdatedAt(existingId);
      cloudBaseUpdatedAt.set(baseUpdatedAt);
    }
    const result = await uploadArchiveToCloud({
      archive,
      projectId: existingId,
      projectName: existingId ? fs.name : cloudName,
      baseUpdatedAt,
      onProgress: report,
    });

    try {
      await addLocalPath(result.projectId, fs.rootPath ?? fs.name);
    } catch (e) {
      console.warn('failed to register local path', e);
    }

    await saveCloudLink({ projectId: result.projectId, name: result.projectName });
    cloudProjectId.set(result.projectId);
    if (result.updatedAt) cloudBaseUpdatedAt.set(result.updatedAt);
    workspaceMode.set('local');
    cloudDirty.set(false);
    await rememberRecentCloudProject(result.projectId, result.projectName);
  } finally {
    syncProgress.set(null);
  }
}

/** Cloud: pack IDB and upload to S3. */
export async function syncCloudProject(onProgress?: (p: SyncProgress) => void): Promise<void> {
  const fs = getFs();
  if (!(fs instanceof IdbWorkspaceFs)) throw new Error(tr('lib.fs.syncCloudOnly'));

  const report = (p: SyncProgress) => {
    syncProgress.set(p.phase === 'done' || p.phase === 'error' ? null : p);
    onProgress?.(p);
  };

  try {
    if (!get(cloudProjectId)) {
      const oldTempId = fs.projectId;
      report({ phase: 'pack', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.packing') });
      const archive = await packFromIdbFs(fs);
      const result = await uploadArchiveToCloud({
        archive,
        projectId: null,
        projectName: fs.name,
        onProgress: report,
      });
      await fs.adoptServerProject(result.projectId);
      if (result.projectName) fs.name = result.projectName;
      await fs.markSynced();
      workspaceName.set(fs.name);
      cloudProjectId.set(result.projectId);
      if (result.updatedAt) cloudBaseUpdatedAt.set(result.updatedAt);
      cloudDirty.set(false);
      await rememberRecentCloudProject(result.projectId, fs.name);
      await saveLastCloudSession({ projectId: result.projectId, name: fs.name });
      await saveLastMemorySession(null);
      await deleteProjectMessages(`temp:${oldTempId}`);
      const { projectChatSnapshot } = await import('../stores/project-history');
      await saveProjectMessages(`cloud:${result.projectId}`, projectChatSnapshot());
      const { activateProjectHistory } = await import('../stores/project-history');
      await activateProjectHistory(`cloud:${result.projectId}`);
      return;
    }

    const saved = await syncIdbProjectToCloud({
      fs,
      baseUpdatedAt: get(cloudBaseUpdatedAt),
      onProgress: report,
    });
    if (saved.updatedAt) cloudBaseUpdatedAt.set(saved.updatedAt);
    cloudDirty.set(false);
  } finally {
    syncProgress.set(null);
  }
}

function downloadArchiveName(name: string): string {
  const safe = (name || 'project')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return `${safe || 'project'}.tar.gz`;
}

/** Pack the open in-memory project and download it. Works before the project is saved to the cloud. */
export async function exportCloudArchiveToPc(): Promise<void> {
  const fs = getFs();
  if (!(fs instanceof IdbWorkspaceFs)) throw new Error(tr('lib.fs.exportCloudOnly'));
  const archive = await packFromIdbFs(fs);
  downloadBytes(downloadArchiveName(fs.name), archive);
}

/** Pack the open project. Desktop asks where to write the archive; the web starts a download. */
export async function exportOpenProjectArchive(): Promise<boolean> {
  const fs = getFs();
  if (!fs) throw new Error(tr('lib.fs.noOpenProject'));
  const archive = fs instanceof IdbWorkspaceFs ? await packFromIdbFs(fs) : await packFromWorkspaceFs(fs);
  const filename = downloadArchiveName(fs.name);
  if (!isDesktop()) {
    downloadBytes(filename, archive);
    return true;
  }
  const { saveBytesWithDialog } = await import('./tauri-workspace');
  return saveBytesWithDialog(filename, tr('lib.fs.exportProjectTitle'), archive);
}

/** Download archive from S3 to PC without opening the project. */
export async function downloadRemoteArchiveToPc(projectId: string, name: string): Promise<void> {
  const archive = await downloadCloudArchive(projectId);
  downloadBytes(downloadArchiveName(name), archive);
}

/** @deprecated use syncCloudProject / importLocalToCloud */
export async function saveProjectToCloud(onProgress?: (p: SyncProgress) => void): Promise<void> {
  const mode = get(workspaceMode);
  if (mode === 'cloud') {
    await syncCloudProject(onProgress);
    return;
  }
  await importLocalToCloud(onProgress);
}

export function getWorkspace(): AnyWorkspaceFs | null {
  return getFs();
}

export function isCloudDirty(): boolean {
  const fs = getFs();
  if (fs instanceof IdbWorkspaceFs) return fs.dirty;
  return get(cloudDirty);
}

/** Call after cloud writes so UI dirty flag stays in sync. */
export function refreshCloudDirtyFlag(): void {
  const fs = getFs();
  if (fs instanceof IdbWorkspaceFs) cloudDirty.set(fs.dirty);
}
