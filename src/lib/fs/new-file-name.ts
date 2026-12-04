import { isDiffTab } from '../git/diff-id';
import { isVirtualTab } from './editor';

/** Last path segment's extension, lowercased. Dotfiles and names without a dot do not count. */
export function fileExtension(path: string): string | null {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  return ext || null;
}

/** True when the name is only an extension, e.g. `.php`. */
export function isExtensionOnlyName(name: string): boolean {
  return /^\.[^.]+$/.test(name);
}

/**
 * Extension for a new file in a folder.
 * Majority of direct files wins; a tie is broken by open tabs, then the active tab, then `md`.
 */
export function pickNewFileExtension(
  fileNames: string[],
  openTabPaths: string[],
  activeTab: string | null,
): string {
  const counts = new Map<string, number>();
  for (const name of fileNames) {
    const ext = fileExtension(name);
    if (!ext) continue;
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  if (counts.size === 0) return 'md';

  let max = 0;
  for (const n of counts.values()) if (n > max) max = n;
  let leaders = [...counts.keys()].filter((ext) => counts.get(ext) === max);
  if (leaders.length === 1) return leaders[0];

  const tabCounts = new Map<string, number>();
  for (const path of openTabPaths) {
    if (isVirtualTab(path) || isDiffTab(path)) continue;
    const ext = fileExtension(path);
    if (!ext || !leaders.includes(ext)) continue;
    tabCounts.set(ext, (tabCounts.get(ext) ?? 0) + 1);
  }
  let best = 0;
  for (const ext of leaders) {
    const n = tabCounts.get(ext) ?? 0;
    if (n > best) best = n;
  }
  if (best > 0) leaders = leaders.filter((ext) => (tabCounts.get(ext) ?? 0) === best);
  if (leaders.length === 1) return leaders[0];

  const activeExt =
    activeTab && !isVirtualTab(activeTab) && !isDiffTab(activeTab) ? fileExtension(activeTab) : null;
  if (activeExt && leaders.includes(activeExt)) return activeExt;
  if (leaders.includes('md')) return 'md';
  return [...leaders].sort((a, b) => a.localeCompare(b))[0];
}
