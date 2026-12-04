import { get, writable } from 'svelte/store';
import { HTTP_RUN_HISTORY_LIMIT, type HttpRunResult } from './types';

type FileHistory = {
  items: HttpRunResult[];
  activeId: string | null;
};

const byPath = new Map<string, FileHistory>();

/** Reactive view of the active file's history. */
export const httpRunHistory = writable<{
  filePath: string;
  items: HttpRunResult[];
  activeId: string | null;
} | null>(null);

/** Collapsed state of the history column (session-wide). */
export const httpHistoryCollapsed = writable(false);

export const HTTP_HISTORY_WIDTH_MIN = 140;
export const HTTP_HISTORY_WIDTH_MAX = 420;
export const HTTP_HISTORY_WIDTH_DEFAULT = 176;

/** Width of the expanded history column in px (session-wide). Collapse does not reset it. */
export const httpHistoryWidth = writable(HTTP_HISTORY_WIDTH_DEFAULT);

export function clampHttpHistoryWidth(width: number): number {
  if (!Number.isFinite(width)) return HTTP_HISTORY_WIDTH_DEFAULT;
  return Math.min(HTTP_HISTORY_WIDTH_MAX, Math.max(HTTP_HISTORY_WIDTH_MIN, Math.round(width)));
}

function ensure(filePath: string): FileHistory {
  let h = byPath.get(filePath);
  if (!h) {
    h = { items: [], activeId: null };
    byPath.set(filePath, h);
  }
  return h;
}

function publish(filePath: string) {
  const h = ensure(filePath);
  const cur = get(httpRunHistory);
  if (cur && cur.filePath === filePath) {
    httpRunHistory.set({ filePath, items: [...h.items], activeId: h.activeId });
  }
}

export function watchRunHistory(filePath: string): void {
  const h = ensure(filePath);
  httpRunHistory.set({ filePath, items: [...h.items], activeId: h.activeId });
}

export function getRunHistory(filePath: string): FileHistory {
  const h = ensure(filePath);
  return { items: [...h.items], activeId: h.activeId };
}

export function pushRunResult(filePath: string, result: HttpRunResult): void {
  const h = ensure(filePath);
  h.items = [result, ...h.items].slice(0, HTTP_RUN_HISTORY_LIMIT);
  h.activeId = result.id;
  publish(filePath);
}

/** Replace a history row in place. Does not change which row is selected. */
export function updateRunResult(filePath: string, result: HttpRunResult): void {
  const h = ensure(filePath);
  const idx = h.items.findIndex((x) => x.id === result.id);
  if (idx < 0) {
    h.items = [result, ...h.items].slice(0, HTTP_RUN_HISTORY_LIMIT);
  } else {
    const next = h.items.slice();
    next[idx] = result;
    h.items = next;
  }
  publish(filePath);
}

export function setActiveRunResult(filePath: string, id: string): void {
  const h = ensure(filePath);
  if (!h.items.some((x) => x.id === id)) return;
  h.activeId = id;
  publish(filePath);
}

export function clearRunHistory(filePath: string): void {
  const h = ensure(filePath);
  h.items = [];
  h.activeId = null;
  publish(filePath);
}

export function remapRunHistory(fromPath: string, toPath: string): void {
  const h = byPath.get(fromPath);
  if (!h) return;
  byPath.delete(fromPath);
  byPath.set(toPath, h);
  const cur = get(httpRunHistory);
  if (cur?.filePath === fromPath) {
    httpRunHistory.set({ filePath: toPath, items: [...h.items], activeId: h.activeId });
  }
}
