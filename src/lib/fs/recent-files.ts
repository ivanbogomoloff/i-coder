import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { workspaceName } from '../stores/app';
import { currentProjectKey } from '../stores/project-history';
import { isCompareTab } from '../git/compare-id';
import { isCommitDiffTab } from '../git/commit-diff-id';
import { isCommitSearchTab } from '../git/commit-search-id';
import { isReferencesTab } from '../lsp/references-id';
import { isFolderSearchTab } from '../search/folder-search-tab';
import { isDiffTab } from '../git/diff-id';
import { loadHandleValue, saveHandleValue } from './idb';

const RECENT_FILES_KEY = 'recentFiles';
export const MAX_RECENT_FILES = 30;
const DEBOUNCE_MS = 400;

export type RecentFile = {
  path: string;
  projectKey: string;
  projectName: string;
  lastEdited: number;
};

export const recentFiles = writable<RecentFile[]>([]);

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function fileKey(projectKey: string, path: string): string {
  return `${projectKey}\0${path}`;
}

export function normalizeRecentFiles(raw: unknown): RecentFile[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentFile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const path = typeof rec.path === 'string' ? rec.path : '';
    const projectKey = typeof rec.projectKey === 'string' ? rec.projectKey : '';
    const projectName = typeof rec.projectName === 'string' ? rec.projectName : '';
    const lastEdited = typeof rec.lastEdited === 'number' ? rec.lastEdited : 0;
    if (!path || !projectKey || !lastEdited) continue;
    const key = fileKey(projectKey, path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path, projectKey, projectName, lastEdited });
    if (out.length >= MAX_RECENT_FILES) break;
  }
  return out;
}

export async function loadRecentFiles(): Promise<RecentFile[]> {
  const raw = await loadHandleValue(RECENT_FILES_KEY);
  return normalizeRecentFiles(raw);
}

export async function refreshRecentFiles(): Promise<void> {
  try {
    recentFiles.set(await loadRecentFiles());
  } catch {
    recentFiles.set([]);
  }
}

async function persistRecentFiles(list: RecentFile[]): Promise<void> {
  const next = list.slice(0, MAX_RECENT_FILES);
  await saveHandleValue(RECENT_FILES_KEY, next);
  recentFiles.set(next);
}

/** Move (or insert) a file to the top of the recent-edited list. */
export async function rememberRecentFile(
  path: string,
  projectKey: string,
  projectName: string,
  lastEdited = Date.now(),
): Promise<void> {
  const cur = await loadRecentFiles();
  const next: RecentFile[] = [{ path, projectKey, projectName, lastEdited }];
  for (const item of cur) {
    if (item.projectKey === projectKey && item.path === path) continue;
    next.push(item);
    if (next.length >= MAX_RECENT_FILES) break;
  }
  await persistRecentFiles(next);
}

function shouldTrackPath(path: string): boolean {
  if (!path || isDiffTab(path) || isCompareTab(path)) return false;
  if (isCommitDiffTab(path) || isCommitSearchTab(path) || isReferencesTab(path) || isFolderSearchTab(path)) return false;
  if (path === '__settings__' || path === '__plan__' || path.startsWith('__plan__:')) return false;
  return true;
}

/**
 * Called on content edits. Debounced per project+path so typing does not hammer IDB.
 * Most recently edited file ends up first in the menu.
 */
export function noteFileEdited(path: string): void {
  if (!shouldTrackPath(path)) return;
  const projectKey = currentProjectKey();
  if (!projectKey) return;
  const projectName = get(workspaceName) ?? '';
  const key = fileKey(projectKey, path);
  const prev = debounceTimers.get(key);
  if (prev) clearTimeout(prev);
  debounceTimers.set(
    key,
    setTimeout(() => {
      debounceTimers.delete(key);
      void rememberRecentFile(path, projectKey, projectName).catch(() => undefined);
    }, DEBOUNCE_MS),
  );
}

function parseProjectKey(projectKey: string): { kind: 'local' | 'cloud' | 'temp'; id: string } | null {
  if (projectKey.startsWith('local:')) return { kind: 'local', id: projectKey.slice('local:'.length) };
  if (projectKey.startsWith('cloud:')) return { kind: 'cloud', id: projectKey.slice('cloud:'.length) };
  if (projectKey.startsWith('temp:')) return { kind: 'temp', id: projectKey.slice('temp:'.length) };
  return null;
}

/** Open the file's project if needed, then the file tab. */
export async function openRecentFile(file: RecentFile): Promise<void> {
  const { openFileTab } = await import('./editor');
  if (currentProjectKey() === file.projectKey) {
    await openFileTab(file.path);
    return;
  }

  const parsed = parseProjectKey(file.projectKey);
  if (!parsed || !parsed.id) {
    throw new Error(tr('lib.fs.recentProjectUnavailable'));
  }

  if (parsed.kind === 'temp') {
    throw new Error(tr('lib.fs.recentTempClosed'));
  }

  const { listRecentProjects, openCloudProject, openRecentProject } = await import('./store');

  if (parsed.kind === 'cloud') {
    await openCloudProject(parsed.id, file.projectName || parsed.id);
    await openFileTab(file.path);
    return;
  }

  const recent = await listRecentProjects();
  const match = recent.find((p) => p.kind === 'local' && p.projectId === parsed.id);
  if (!match) {
    throw new Error(tr('lib.fs.recentLocalMissing'));
  }
  await openRecentProject(match);
  await openFileTab(file.path);
}
