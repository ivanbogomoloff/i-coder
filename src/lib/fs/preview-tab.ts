/** Virtual tab prefixes. Path is the last segment so it may contain `:`. */
export const MD_PREVIEW_TAB = '__mdpreview__';
export const HTML_PREVIEW_TAB = '__htmlpreview__';
export const VIZ_TAB = '__viz__';
export const VIZ_SEL_TAB = '__vizsel__';

const MD_PREFIX = `${MD_PREVIEW_TAB}:`;
const HTML_PREFIX = `${HTML_PREVIEW_TAB}:`;
const VIZ_PREFIX = `${VIZ_TAB}:`;
const VIZ_SEL_PREFIX = `${VIZ_SEL_TAB}:`;

export type VizSelRange = { path: string; from: number; to: number };

export function mdPreviewTabId(path: string): string {
  return `${MD_PREFIX}${path}`;
}

export function htmlPreviewTabId(path: string): string {
  return `${HTML_PREFIX}${path}`;
}

export function vizTabId(path: string): string {
  return `${VIZ_PREFIX}${path}`;
}

export function vizSelTabId(path: string, from: number, to: number): string {
  const start = Math.max(0, Math.min(from, to));
  const end = Math.max(0, Math.max(from, to));
  return `${VIZ_SEL_PREFIX}${start}:${end}:${path}`;
}

export function isMdPreviewTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(MD_PREFIX);
}

export function isHtmlPreviewTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(HTML_PREFIX);
}

export function isVizTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(VIZ_PREFIX);
}

export function isVizSelTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(VIZ_SEL_PREFIX);
}

export function isPreviewTab(path: string | null | undefined): boolean {
  return isMdPreviewTab(path) || isHtmlPreviewTab(path);
}

export function isAuxFileTab(path: string | null | undefined): boolean {
  return isPreviewTab(path) || isVizTab(path) || isVizSelTab(path);
}

export function mdPreviewTabPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(MD_PREFIX)) return null;
  return path.slice(MD_PREFIX.length) || null;
}

export function htmlPreviewTabPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(HTML_PREFIX)) return null;
  return path.slice(HTML_PREFIX.length) || null;
}

export function vizTabPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(VIZ_PREFIX)) return null;
  return path.slice(VIZ_PREFIX.length) || null;
}

export function vizSelTabRange(path: string | null | undefined): VizSelRange | null {
  if (!path || !path.startsWith(VIZ_SEL_PREFIX)) return null;
  const rest = path.slice(VIZ_SEL_PREFIX.length);
  const first = rest.indexOf(':');
  if (first <= 0) return null;
  const second = rest.indexOf(':', first + 1);
  if (second <= first + 1) return null;
  const from = Number(rest.slice(0, first));
  const to = Number(rest.slice(first + 1, second));
  const file = rest.slice(second + 1);
  if (!file || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return null;
  return { path: file, from, to };
}

/** Source file of a preview or visualization tab, or null. */
export function auxFileTabPath(path: string | null | undefined): string | null {
  return (
    mdPreviewTabPath(path) ??
    htmlPreviewTabPath(path) ??
    vizTabPath(path) ??
    vizSelTabRange(path)?.path ??
    null
  );
}

function mapSource(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return null;
}

/** Tab id after a file or directory rename. Unrelated tabs stay unchanged. */
export function remapAuxFileTabId(tab: string, from: string, to: string): string {
  const md = mdPreviewTabPath(tab);
  if (md) {
    const next = mapSource(md, from, to);
    return next ? mdPreviewTabId(next) : tab;
  }
  const html = htmlPreviewTabPath(tab);
  if (html) {
    const next = mapSource(html, from, to);
    return next ? htmlPreviewTabId(next) : tab;
  }
  const viz = vizTabPath(tab);
  if (viz) {
    const next = mapSource(viz, from, to);
    return next ? vizTabId(next) : tab;
  }
  const sel = vizSelTabRange(tab);
  if (sel) {
    const next = mapSource(sel.path, from, to);
    return next ? vizSelTabId(next, sel.from, sel.to) : tab;
  }
  return tab;
}

export function auxFileTabUnder(tab: string, under: (path: string) => boolean): boolean {
  const source = auxFileTabPath(tab);
  return !!source && under(source);
}
