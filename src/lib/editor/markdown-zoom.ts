import { writable } from 'svelte/store';

export const MD_ZOOM_MIN = 0.5;
export const MD_ZOOM_MAX = 2;
export const MD_ZOOM_STEP = 0.1;
export const MD_ZOOM_DEFAULT = 1;

/** Масштаб предпросмотра markdown по пути файла. Только на время сессии. */
export const markdownZooms = writable<Record<string, number>>({});

export function markdownZoom(path: string, map: Record<string, number>): number {
  const value = map[path];
  return typeof value === 'number' && Number.isFinite(value) ? clampMarkdownZoom(value) : MD_ZOOM_DEFAULT;
}

export function clampMarkdownZoom(value: number): number {
  const stepped = Math.round(value * 10) / 10;
  return Math.min(MD_ZOOM_MAX, Math.max(MD_ZOOM_MIN, stepped));
}

export function nextMarkdownZoom(current: number, delta: number): number {
  const base = Number.isFinite(current) ? current : MD_ZOOM_DEFAULT;
  return clampMarkdownZoom(base + delta);
}

export function zoomMarkdown(path: string, delta: number): void {
  markdownZooms.update((map) => {
    const next = nextMarkdownZoom(markdownZoom(path, map), delta);
    if (map[path] === next) return map;
    return { ...map, [path]: next };
  });
}
