import { get, writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';

function prefsKey(projectKey: string): string {
  return `searchExclude:${projectKey}`;
}

function normalizePath(path: string): string {
  return path.replace(/^\/+/, '').replace(/\/+$/, '');
}

function parsePaths(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const raw = (value as { excludedPaths?: unknown }).excludedPaths;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const path = normalizePath(item);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

/** User-excluded paths for the current project (relative, `/`-separated). */
export const searchExcludePaths = writable<string[]>([]);

export function isSearchExcluded(path: string, excluded = get(searchExcludePaths)): boolean {
  const p = normalizePath(path);
  if (!p) return false;
  for (const ex of excluded) {
    if (p === ex || p.startsWith(`${ex}/`)) return true;
  }
  return false;
}

/** Longest excluded prefix that covers `path`, or null. */
export function coveringSearchExclude(path: string, excluded = get(searchExcludePaths)): string | null {
  const p = normalizePath(path);
  if (!p) return null;
  let best: string | null = null;
  for (const ex of excluded) {
    if (p === ex || p.startsWith(`${ex}/`)) {
      if (!best || ex.length > best.length) best = ex;
    }
  }
  return best;
}

export async function loadSearchExcludePrefs(projectKey: string): Promise<string[]> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  const paths = parsePaths(raw);
  searchExcludePaths.set(paths);
  return paths;
}

async function savePaths(projectKey: string, paths: string[]): Promise<void> {
  await saveHandleValue(prefsKey(projectKey), { excludedPaths: paths });
  searchExcludePaths.set(paths);
}

/**
 * Add or remove a path from the project search exclude list.
 * When excluding, also drops redundant children already covered by the new path.
 * When including, removes the covering rule (nearest excluded prefix).
 */
export async function setSearchExcluded(
  projectKey: string,
  path: string,
  excluded: boolean,
): Promise<string[]> {
  const p = normalizePath(path);
  if (!p) return get(searchExcludePaths);

  let next = [...get(searchExcludePaths)];
  if (excluded) {
    next = next.filter((ex) => ex !== p && !ex.startsWith(`${p}/`));
    if (!next.includes(p)) next.push(p);
    next.sort();
  } else {
    const cover = coveringSearchExclude(p, next);
    if (cover) next = next.filter((ex) => ex !== cover);
  }
  await savePaths(projectKey, next);
  return next;
}

export function resetSearchExcludePrefs(): void {
  searchExcludePaths.set([]);
}
