import { matchGlob } from '../llm/glob-match';
import type { LspLocation } from './definition';

export type ReferenceDirGroup = {
  dir: string;
  items: LspLocation[];
};

/** Split an exclude field into glob patterns (comma or whitespace). */
export function parseExcludePatterns(input: string): string[] {
  return input
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Drop locations whose path matches any exclude glob. Empty patterns keep the list. */
export function filterReferences(items: LspLocation[], patterns: string[]): LspLocation[] {
  if (!patterns.length) return items;
  return items.filter((item) => !patterns.some((pattern) => matchGlob(pattern, item.path)));
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '.' : path.slice(0, slash);
}

/**
 * Group locations by parent directory.
 * Directories sort by path; items inside a directory sort by line, then column, then path.
 */
export function groupReferencesByDir(items: LspLocation[]): ReferenceDirGroup[] {
  const byDir = new Map<string, LspLocation[]>();
  for (const item of items) {
    const dir = parentDir(item.path);
    const list = byDir.get(dir);
    if (list) list.push(item);
    else byDir.set(dir, [item]);
  }
  return [...byDir.entries()]
    .map(([dir, group]) => ({
      dir,
      items: group.slice().sort((a, b) => a.line - b.line || a.column - b.column || a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Stable preview key for one reference range. */
export function referenceKey(item: LspLocation): string {
  return `${item.path}:${item.line}:${item.column}:${item.endLine}:${item.endColumn}`;
}
