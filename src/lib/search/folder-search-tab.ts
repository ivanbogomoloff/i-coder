import { get, writable } from 'svelte/store';
import type { SearchHit } from './types';

/** Virtual tab prefix. The id is `__folder_search__:<projectRelativePath>`. */
export const FOLDER_SEARCH_TAB = '__folder_search__';

const PREFIX = `${FOLDER_SEARCH_TAB}:`;

export function folderSearchTabId(path: string): string {
  return `${PREFIX}${path}`;
}

export function isFolderSearchTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

/** Project-relative folder of a search tab, or null when `path` is not one. */
export function folderSearchTabPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(PREFIX)) return null;
  return path.slice(PREFIX.length);
}

/** Tab title segment: the last folder name, or the project root. */
export function folderSearchTabName(path: string): string {
  const dir = folderSearchTabPath(path) ?? '';
  const parts = dir.split('/').filter(Boolean);
  return parts[parts.length - 1] || 'Корень';
}

export type FolderSearchSession = {
  query: string;
  strict: boolean;
  results: SearchHit[];
  loading: boolean;
  completed: boolean;
};

export function emptyFolderSearchSession(): FolderSearchSession {
  return { query: '', strict: false, results: [], loading: false, completed: false };
}

/** Query and hits, keyed by tab id, so a rename can move them with the tab. */
export const folderSearchSessions = writable<Record<string, FolderSearchSession>>({});

export function folderSearchSession(tabId: string): FolderSearchSession {
  return get(folderSearchSessions)[tabId] ?? emptyFolderSearchSession();
}

export function patchFolderSearchSession(tabId: string, patch: Partial<FolderSearchSession>): void {
  folderSearchSessions.update((cur) => {
    const prev = cur[tabId] ?? emptyFolderSearchSession();
    return { ...cur, [tabId]: { ...prev, ...patch } };
  });
}

export function retainFolderSearchSessions(openIds: ReadonlySet<string>): void {
  folderSearchSessions.update((cur) => {
    let changed = false;
    const next: Record<string, FolderSearchSession> = {};
    for (const [id, session] of Object.entries(cur)) {
      if (!openIds.has(id)) {
        changed = true;
        continue;
      }
      next[id] = session;
    }
    return changed ? next : cur;
  });
}

export function remapFolderSearchSessions(
  mapFile: (path: string) => string | null,
  mapId: (id: string) => string,
): void {
  folderSearchSessions.update((cur) => {
    let changed = false;
    const next: Record<string, FolderSearchSession> = {};
    for (const [id, session] of Object.entries(cur)) {
      const mappedId = mapId(id);
      if (mappedId !== id) changed = true;
      let resultsChanged = false;
      const results = session.results.map((hit) => {
        const nextPath = mapFile(hit.path);
        if (!nextPath || nextPath === hit.path) return hit;
        resultsChanged = true;
        return { ...hit, path: nextPath };
      });
      if (resultsChanged) changed = true;
      next[mappedId] = resultsChanged ? { ...session, results } : session;
    }
    return changed ? next : cur;
  });
}

export function dropFolderSearchUnder(under: (dir: string) => boolean): void {
  folderSearchSessions.update((cur) => {
    let changed = false;
    const next: Record<string, FolderSearchSession> = {};
    for (const [id, session] of Object.entries(cur)) {
      const dir = folderSearchTabPath(id);
      if (dir != null && under(dir)) {
        changed = true;
        continue;
      }
      next[id] = session;
    }
    return changed ? next : cur;
  });
}
