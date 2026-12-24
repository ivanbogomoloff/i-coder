import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { closeFileTab, openFiles, syncOpenFileFromDisk } from '../fs/editor';
import { ui } from '../stores/app';
import { COMPARE_TAB } from './compare-id';
import { clearCommitDiffs } from './commit-diff';
import { isCommitDiffTab } from './commit-diff-id';
import { COMMIT_SEARCH_TAB } from './commit-search-id';
import { getWorkspace } from '../fs/store';
import { isDesktop } from '../platform/detect';
import { isoGit, resetIsoGitCache } from './iso';
import { nativeGit, nativeGitAvailable } from './native';
import {
  GIT_INDEX_OID,
  GIT_WORKTREE_OID,
  useNativeGit,
  type GitAuthor,
  type GitBackend,
  type GitBranches,
  type GitCompareResult,
  type GitFileStat,
  type GitLineLog,
  type GitLogEntry,
  type GitPathKind,
  type GitWorktreeScope,
} from './backend';
import { lineChangeCounts } from './line-diff';
import { startBranchWatch, stopBranchWatch } from './branch-watch';
import { currentProjectKey } from '../stores/project-history';

export type { GitBranches, GitCompareResult, GitFileStat, GitLineLog, GitLogEntry } from './backend';

export type GitHistoryTarget =
  | { kind: 'file'; path: string; projectKey: string }
  | { kind: 'line'; path: string; line: number; projectKey: string };

export function gitHistoryVisible(
  target: GitHistoryTarget | null,
  ctx: { projectKey: string | null; activePath: string | null },
): boolean {
  if (!target || !ctx.projectKey || !ctx.activePath) return false;
  return target.projectKey === ctx.projectKey && target.path === ctx.activePath;
}

/** Blob по commit oid: содержимое неизменяемо, кешируем без инвалидации. */
const BLOB_CACHE_LIMIT = 300;
const blobCache = new Map<string, Promise<string>>();

export const hasGitStore = writable(false);
/** Increments when HEAD may have moved, so editors reload the git baseline. */
export const gitBaselineRevision = writable(0);
export const stagedPathsStore = writable<Set<string>>(new Set());
/** Вид файла относительно HEAD. Нет записи — файл чистый. */
export const gitPathStatusStore = writable<Map<string, GitPathKind>>(new Map());
export const gitHistoryTarget = writable<GitHistoryTarget | null>(null);
export const currentBranchStore = writable<string | null>(null);

let branchToken = 0;

export function refreshCurrentBranch(): void {
  const token = ++branchToken;
  void branches()
    .then((info) => {
      if (token !== branchToken) return;
      const name = info.current.trim();
      currentBranchStore.set(name || null);
    })
    .catch(() => {
      if (token !== branchToken) return;
      currentBranchStore.set(null);
    });
}

/** Записать имя ветки и отменить уже летящий `refreshCurrentBranch`. */
export function setCurrentBranch(name: string | null): void {
  branchToken += 1;
  currentBranchStore.set(name);
}

export function resetGitState() {
  stopBranchWatch();
  branchToken += 1;
  hasGitStore.set(false);
  stagedPathsStore.set(new Set());
  gitPathStatusStore.set(new Map());
  gitHistoryTarget.set(null);
  currentBranchStore.set(null);
  resetIsoGitCache();
  blobCache.clear();
  void import('./compare').then((mod) => mod.clearCompare());
  void import('./merge/conflict-store').then((mod) => mod.closeMergeResolver());
  clearCommitDiffs();
  const tabs = get(ui);
  const open = [...tabs.openTabs, ...(tabs.split?.tabs ?? [])];
  for (const path of open) {
    if (path === COMPARE_TAB || path === COMMIT_SEARCH_TAB || isCommitDiffTab(path)) closeFileTab(path);
  }
}

export function openGitHistory(path: string) {
  const projectKey = currentProjectKey();
  if (!projectKey) return;
  gitHistoryTarget.set({ kind: 'file', path, projectKey });
}

export function openGitLineHistory(path: string, line: number) {
  const projectKey = currentProjectKey();
  if (!projectKey) return;
  gitHistoryTarget.set({ kind: 'line', path, line, projectKey });
}

export function closeGitHistory() {
  gitHistoryTarget.set(null);
}

/** Keep history only while its file tab is still open in some pane. */
export function dropGitHistoryIfMissing(openPaths: Iterable<string>) {
  const open = openPaths instanceof Set ? openPaths : new Set(openPaths);
  gitHistoryTarget.update((target) => (target && open.has(target.path) ? target : null));
}

/** Follow a file or directory rename so the history dock stays attached to the tab. */
export function remapGitHistoryPath(from: string, to: string) {
  gitHistoryTarget.update((target) => {
    if (!target) return target;
    if (target.path === from) return { ...target, path: to };
    if (target.path.startsWith(`${from}/`)) {
      return { ...target, path: `${to}${target.path.slice(from.length)}` };
    }
    return target;
  });
}

async function backend(): Promise<GitBackend> {
  const project = getWorkspace();
  if (!project) throw new Error(tr('modules.common.projectNotOpen'));
  const desktop = isDesktop();
  const gitAvailable =
    desktop && project.backend === 'native' && project.rootPath ? await nativeGitAvailable() : false;
  if (
    useNativeGit({
      desktop,
      backend: project.backend,
      rootPath: project.rootPath,
      gitAvailable,
    }) &&
    project.rootPath
  ) {
    return nativeGit(project.rootPath);
  }
  return isoGit();
}

export async function detectRepo(): Promise<boolean> {
  const project = getWorkspace();
  if (!project) {
    resetGitState();
    return false;
  }
  try {
    const ok = await project.exists('.git');
    hasGitStore.set(ok);
    if (!ok) {
      stopBranchWatch();
      branchToken += 1;
      stagedPathsStore.set(new Set());
      gitPathStatusStore.set(new Map());
      currentBranchStore.set(null);
      resetIsoGitCache();
    } else {
      refreshCurrentBranch();
      startBranchWatch();
    }
    return ok;
  } catch {
    stopBranchWatch();
    hasGitStore.set(false);
    currentBranchStore.set(null);
    return false;
  }
}

export async function logFile(filepath: string, depth: number): Promise<GitLogEntry[]> {
  const git = await backend();
  return git.logFile(filepath, depth);
}

export async function logLine(filepath: string, line: number, depth: number): Promise<GitLineLog> {
  const git = await backend();
  return git.logLine(filepath, line, depth);
}

function readWorktreeText(filepath: string): Promise<string> {
  const open = get(openFiles).find((file) => file.path === filepath);
  if (open) return Promise.resolve(open.content);
  const fs = getWorkspace();
  if (!fs) return Promise.resolve('');
  return fs.readFile(filepath).catch(() => '');
}

export function blobText(oid: string, filepath: string): Promise<string> {
  if (!oid) return Promise.resolve('');
  if (oid === GIT_WORKTREE_OID) return readWorktreeText(filepath);
  if (oid === GIT_INDEX_OID) return backend().then((git) => git.indexText(filepath));
  const key = `${oid}\0${filepath}`;
  const hit = blobCache.get(key);
  if (hit) {
    // LRU: переставляем в конец.
    blobCache.delete(key);
    blobCache.set(key, hit);
    return hit;
  }
  const pending = backend().then((git) => git.blobText(oid, filepath));
  blobCache.set(key, pending);
  if (blobCache.size > BLOB_CACHE_LIMIT) {
    const oldest = blobCache.keys().next().value;
    if (oldest !== undefined) blobCache.delete(oldest);
  }
  // Ошибки не кешируем, чтобы повторный вызов сделал новую попытку.
  pending.catch(() => {
    if (blobCache.get(key) === pending) blobCache.delete(key);
  });
  return pending;
}

/** ± и binary для одного файла между двумя коммитами. Читает только этот файл. */
export async function compareFileCounts(
  baseOid: string,
  headOid: string,
  filepath: string,
): Promise<GitFileStat> {
  const [before, after] = await Promise.all([
    baseOid ? blobText(baseOid, filepath) : Promise.resolve(''),
    blobText(headOid, filepath),
  ]);
  return { path: filepath, ...lineChangeCounts(before, after) };
}

export async function branches(): Promise<GitBranches> {
  const git = await backend();
  return git.branches();
}

export async function compareBranches(source: string, target: string): Promise<GitCompareResult> {
  const git = await backend();
  return git.compareBranches(source, target);
}

export async function compareCommit(oid: string, parent: string | null): Promise<GitCompareResult> {
  const git = await backend();
  return git.compareCommit(oid, parent);
}

export async function compareWorktree(scope: GitWorktreeScope): Promise<GitCompareResult> {
  const git = await backend();
  return git.compareWorktree(scope);
}

export async function searchCommits(query: string, depth: number): Promise<GitLogEntry[]> {
  const git = await backend();
  return git.searchCommits(query, depth);
}

export async function headOid(): Promise<string> {
  const git = await backend();
  return git.headOid();
}

export async function revertFile(filepath: string): Promise<void> {
  const git = await backend();
  await git.checkoutFile(filepath);
  await syncOpenFileFromDisk(filepath);
  await refreshStagedPaths();
}

function bumpGitBaseline(): void {
  gitBaselineRevision.update((n) => n + 1);
}

function applyStatusSnapshot(staged: Iterable<string>, paths: Iterable<[string, GitPathKind]>): void {
  stagedPathsStore.set(new Set(staged));
  gitPathStatusStore.set(new Map(paths));
}

export async function refreshStagedPaths(): Promise<void> {
  if (!get(hasGitStore)) {
    applyStatusSnapshot([], []);
    return;
  }
  try {
    const git = await backend();
    const snap = await git.statusSnapshot();
    applyStatusSnapshot(
      snap.staged,
      snap.paths.map((row) => [row.path, row.kind]),
    );
  } catch {
    applyStatusSnapshot([], []);
  }
  bumpGitBaseline();
}

export async function addFile(filepath: string): Promise<void> {
  const git = await backend();
  await git.addFile(filepath);
}

export async function commitHead(message: string, author: GitAuthor): Promise<string> {
  const git = await backend();
  const oid = await git.commitHead(message, author);
  bumpGitBaseline();
  return oid;
}
