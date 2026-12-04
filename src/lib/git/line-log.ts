import type { GitLogEntry } from './backend';

/** Строка файла в нумерации CodeMirror: 1-based, хвостовой перевод строки даёт пустую строку. */
export function textLineAt(content: string, line: number): string | null {
  if (line < 1 || content.includes('\0')) return null;
  const lines = content.split('\n');
  if (line > lines.length) return null;
  return lines[line - 1];
}

export type LineLogAcc = {
  entries: GitLogEntry[];
  origin: GitLogEntry | null;
  stopped: boolean;
};

/**
 * Один коммит истории файла, от новых к старым.
 * `current === null` — номера строки ещё нет, дальше не идём.
 * Родитель без этой строки — коммит, в котором строка появилась.
 */
export function pushLineCommit(
  acc: LineLogAcc,
  entry: GitLogEntry,
  current: string | null,
  parent: string | null,
  depth: number,
): LineLogAcc {
  if (acc.stopped || current === null) return { ...acc, stopped: true };
  const changed = current !== parent;
  const entries =
    changed && acc.entries.length < depth ? [...acc.entries, entry] : acc.entries;
  if (parent === null) return { entries, origin: entry, stopped: true };
  return { entries, origin: acc.origin, stopped: false };
}
