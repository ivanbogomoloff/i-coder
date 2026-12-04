/** Virtual tab prefix for a folder browser tab. The id is `__folder__:<projectRelativePath>`. */
export const FOLDER_TAB = '__folder__';

const PREFIX = `${FOLDER_TAB}:`;

export function folderTabId(path: string): string {
  return `${PREFIX}${path}`;
}

export function isFolderTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

/** Project-relative folder path of a folder tab, or null when `path` is not a folder tab. */
export function folderTabPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(PREFIX)) return null;
  return path.slice(PREFIX.length);
}

/**
 * What a folder tab shows right now: the folder (may be deeper than the tab root) and the
 * scroll position inside that folder's listing. Lives outside the component, so switching to
 * another tab and back keeps both. Keyed by tab id; the editor moves entries on rename and
 * resets them on delete.
 */
type FolderViewMemo = { dir: string; scrollTop: number };
const memo = new Map<string, FolderViewMemo>();

/** Folder a folder tab currently shows: the last folder the user navigated to, or the tab root. */
export function getFolderCursor(tabId: string): string {
  return memo.get(tabId)?.dir ?? folderTabPath(tabId) ?? '';
}

/** Navigating to another folder starts that listing at the top. */
export function setFolderCursor(tabId: string, dir: string): void {
  if (memo.get(tabId)?.dir === dir) return;
  memo.set(tabId, { dir, scrollTop: 0 });
}

/** Scroll position remembered for `dir`; 0 when the tab last showed another folder. */
export function getFolderScrollTop(tabId: string, dir: string): number {
  const cur = memo.get(tabId);
  return cur && cur.dir === dir ? cur.scrollTop : 0;
}

export function setFolderScrollTop(tabId: string, dir: string, scrollTop: number): void {
  const cur = memo.get(tabId);
  if (!cur) {
    memo.set(tabId, { dir, scrollTop });
    return;
  }
  if (cur.dir === dir) cur.scrollTop = scrollTop;
}

/** Rename/move: rewrite tab ids and remembered folders with the same path mapping as the tabs. */
export function remapFolderCursors(map: (path: string) => string | null): void {
  const next = new Map<string, FolderViewMemo>();
  for (const [id, cur] of memo) {
    const root = folderTabPath(id);
    const nextRoot = root ? map(root) : null;
    next.set(nextRoot ? folderTabId(nextRoot) : id, { ...cur, dir: map(cur.dir) ?? cur.dir });
  }
  memo.clear();
  for (const [id, cur] of next) memo.set(id, cur);
}

/**
 * Delete: a tab whose root is gone is forgotten; a tab that was inside a deleted folder
 * goes back to its root.
 */
export function resetFolderCursorsUnder(under: (path: string) => boolean): void {
  for (const [id, cur] of [...memo]) {
    const root = folderTabPath(id) ?? '';
    if (under(root)) memo.delete(id);
    else if (under(cur.dir)) memo.set(id, { dir: root, scrollTop: 0 });
  }
}

/** Tab title: the last segment of the folder path. */
export function folderTabName(path: string): string {
  const dir = folderTabPath(path) ?? path;
  const parts = dir.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? dir;
}
