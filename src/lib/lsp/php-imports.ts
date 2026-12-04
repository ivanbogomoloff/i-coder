import { LSPPlugin } from '@codemirror/lsp-client';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { offsetAt } from './rename';
import { phpDiagnosticsFor } from './laravel';
import type { LspDiagnostic } from './laravel-diagnostics';
import { hasLspSession, lspClientForPath, lspViewsForPath, syncLspPaths } from './session';

const DIAGNOSTICS_WAIT_MS = 1600;

export type ImportCleanupResult =
  | { status: 'unsupported' }
  | { status: 'empty' }
  | { status: 'applied'; removed: number }
  | { status: 'error'; message: string };

type Span = { from: number; to: number };

type NameItem = { kind: 'name'; from: number; to: number };
type GroupItem = { kind: 'group'; from: number; to: number; clauses: Span[] };
type UseItem = NameItem | GroupItem;

type UseStatement = { from: number; to: number; items: UseItem[] };

const UNUSED_MESSAGE = /declared but not used|unused import|is unused|never used|не используется/i;

export function isUnusedImportDiagnostic(diagnostic: LspDiagnostic): boolean {
  if (diagnostic.code === 'P1003' || diagnostic.code === 1003) return true;
  return !!diagnostic.tags?.includes(1) && UNUSED_MESSAGE.test(diagnostic.message);
}

/** Drop top-level `use` clauses that the diagnostics mark unused. One edit per removed clause. */
export function removeUnusedImportText(
  text: string,
  diagnostics: readonly LspDiagnostic[],
): { text: string; removed: number } {
  const spans = diagnostics.filter(isUnusedImportDiagnostic).map((diagnostic) => ({
    from: offsetAt(text, diagnostic.range.start),
    to: offsetAt(text, diagnostic.range.end),
  }));
  const applied = applyUnusedImportSpans(text, spans);
  return { text: applied.text, removed: applied.removed };
}

/**
 * Remove unused PHP imports reported by the running PHP language server.
 * Intelephense (free) does not implement organize-imports; it publishes `P1003` instead.
 */
export async function removeUnusedPhpImports(path: string, view: EditorView): Promise<ImportCleanupResult> {
  if (!hasLspSession('php')) return { status: 'unsupported' };
  const hit = lspClientForPath(path);
  const plugin = LSPPlugin.get(view);
  if (!hit || !plugin || plugin.uri !== hit.uri) return { status: 'unsupported' };
  let diagnostics: readonly LspDiagnostic[];
  try {
    hit.client.sync();
    const ready = await currentPhpDiagnostics(hit.client, hit.uri);
    if (ready === 'none') return { status: 'empty' };
    if (ready === 'pending') return { status: 'error', message: 'Диагностики PHP ещё обновляются' };
    diagnostics = ready;
  } catch (err) {
    return { status: 'error', message: errorMessage(err) };
  }
  const current = LSPPlugin.get(view);
  if (!current || current.uri !== hit.uri) return { status: 'unsupported' };
  const text = view.state.doc.toString();
  const spans: Span[] = [];
  for (const diagnostic of diagnostics) {
    if (!isUnusedImportDiagnostic(diagnostic)) continue;
    try {
      const start = current.fromPosition(diagnostic.range.start, current.syncedDoc);
      const end = current.fromPosition(diagnostic.range.end, current.syncedDoc);
      if (start >= end || current.unsyncedChanges.touchesRange(start, end)) continue;
      const from = current.unsyncedChanges.mapPos(start, 1);
      const to = current.unsyncedChanges.mapPos(end, -1);
      if (from < to) spans.push({ from, to });
    } catch {
      // The range no longer sits in this document.
    }
  }
  const applied = applyUnusedImportSpans(text, spans);
  if (applied.removed === 0 || applied.text === text) return { status: 'empty' };
  view.dispatch({
    changes: applied.edits.map((edit) => ({ from: edit.from, to: edit.to, insert: '' })),
    userEvent: 'delete.imports',
  });
  const next = view.state.doc.toString();
  for (const other of lspViewsForPath(path)) {
    if (other !== view) dispatchRemoteText(other, next);
  }
  syncLspPaths([path]);
  return { status: 'applied', removed: applied.removed };
}

async function currentPhpDiagnostics(
  client: { workspace: { getFile(uri: string): { version: number } | null } },
  uri: string,
): Promise<readonly LspDiagnostic[] | 'none' | 'pending'> {
  const version = () => client.workspace.getFile(uri)?.version ?? 0;
  const ready = () => {
    const snap = phpDiagnosticsFor(uri);
    if (!snap || snap.version !== version()) return null;
    return snap.diagnostics;
  };
  const immediate = ready();
  if (immediate) return immediate;
  const deadline = Date.now() + DIAGNOSTICS_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = ready();
    if (next) return next;
  }
  return phpDiagnosticsFor(uri) ? 'pending' : 'none';
}

function applyUnusedImportSpans(
  text: string,
  spans: readonly Span[],
): { text: string; removed: number; edits: Span[] } {
  const useful = spans.filter((span) => span.from < span.to);
  if (!useful.length) return { text, removed: 0, edits: [] };
  const edits: Span[] = [];
  let removed = 0;
  for (const statement of scanTopLevelUses(text)) {
    const plan = planStatement(text, statement, useful);
    if (!plan) continue;
    removed += plan.removed;
    edits.push(...plan.edits);
  }
  if (!edits.length) return { text, removed: 0, edits: [] };
  const ordered = [...edits].sort((a, b) => b.from - a.from || b.to - a.to);
  let next = text;
  for (const edit of ordered) {
    const from = Math.max(0, Math.min(edit.from, next.length));
    const to = Math.max(from, Math.min(edit.to, next.length));
    next = next.slice(0, from) + next.slice(to);
  }
  return { text: next, removed, edits: ordered };
}

function planStatement(
  text: string,
  statement: UseStatement,
  spans: readonly Span[],
): { removed: number; edits: Span[] } | null {
  const leaves = leafSpans(statement);
  if (!leaves.length || !leaves.some((leaf) => spans.some((span) => overlaps(span, leaf)))) return null;
  if (leaves.every((leaf) => spans.some((span) => overlaps(span, leaf)))) {
    return { removed: leaves.length, edits: [statementDeletion(text, statement)] };
  }
  const edits: Span[] = [];
  let removed = 0;
  const outerDead = statement.items.map((item) => itemFullyUnused(item, spans));
  if (outerDead.some(Boolean)) {
    removed += statement.items.reduce((count, item, index) => {
      if (!outerDead[index]) return count;
      return count + (item.kind === 'name' ? 1 : item.clauses.length);
    }, 0);
    edits.push(...removalRanges(statement.items, outerDead));
  }
  for (const item of statement.items) {
    if (item.kind !== 'group' || itemFullyUnused(item, spans)) continue;
    const dead = item.clauses.map((clause) => spans.some((span) => overlaps(span, clause)));
    if (!dead.some(Boolean)) continue;
    removed += dead.filter(Boolean).length;
    edits.push(...removalRanges(item.clauses, dead));
  }
  return edits.length ? { removed, edits } : null;
}

function leafSpans(statement: UseStatement): Span[] {
  const leaves: Span[] = [];
  for (const item of statement.items) {
    if (item.kind === 'name') leaves.push(item);
    else leaves.push(...item.clauses);
  }
  return leaves;
}

function itemFullyUnused(item: UseItem, spans: readonly Span[]): boolean {
  if (item.kind === 'name') return spans.some((span) => overlaps(span, item));
  return item.clauses.length > 0 && item.clauses.every((clause) => spans.some((span) => overlaps(span, clause)));
}

function removalRanges(parts: readonly Span[], dead: readonly boolean[]): Span[] {
  const ranges: Span[] = [];
  let index = 0;
  while (index < parts.length) {
    if (!dead[index]) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < parts.length && dead[end]) end += 1;
    const runFrom = parts[index].from;
    const runTo = parts[end - 1].to;
    if (end < parts.length) ranges.push({ from: runFrom, to: parts[end].from });
    else if (index > 0) ranges.push({ from: parts[index - 1].to, to: runTo });
    else ranges.push({ from: runFrom, to: runTo });
    index = end;
  }
  return ranges;
}

function statementDeletion(text: string, statement: UseStatement): Span {
  let lineStart = statement.from;
  while (lineStart > 0 && text[lineStart - 1] !== '\n') lineStart -= 1;
  const ownsLine = /^[ \t]*$/.test(text.slice(lineStart, statement.from));
  let to = statement.to;
  let cursor = to;
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1;
  if (ownsLine && text[cursor] === '\r' && text[cursor + 1] === '\n') to = cursor + 2;
  else if (ownsLine && (text[cursor] === '\n' || text[cursor] === '\r')) to = cursor + 1;
  else return { from: statement.from, to: statement.to };
  return collapseExtraBlank(text, lineStart, to);
}

function collapseExtraBlank(text: string, from: number, to: number): Span {
  const extra = countBreaksBefore(text, from) + countBreaksAfter(text, to) - 2;
  if (extra <= 0) return { from, to };
  let end = to;
  let swallowed = 0;
  while (end < text.length && swallowed < extra) {
    if (text[end] === '\r' && text[end + 1] === '\n') {
      end += 2;
      swallowed += 1;
      continue;
    }
    if (text[end] === '\n' || text[end] === '\r') {
      end += 1;
      swallowed += 1;
      continue;
    }
    break;
  }
  return { from, to: end };
}

function countBreaksBefore(text: string, index: number): number {
  let breaks = 0;
  for (let i = index - 1; i >= 0 && (text[i] === '\n' || text[i] === '\r'); i -= 1) {
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) breaks += 1;
  }
  return breaks;
}

function countBreaksAfter(text: string, index: number): number {
  let breaks = 0;
  for (let i = index; i < text.length && (text[i] === '\n' || text[i] === '\r'); ) {
    if (text[i] === '\r' && text[i + 1] === '\n') {
      breaks += 1;
      i += 2;
      continue;
    }
    breaks += 1;
    i += 1;
  }
  return breaks;
}

function overlaps(span: Span, target: Span): boolean {
  return span.from < target.to && target.from < span.to;
}

function scanTopLevelUses(text: string): UseStatement[] {
  const uses: UseStatement[] = [];
  const stack: ('namespace' | 'other')[] = [];
  let i = 0;
  while (i < text.length) {
    const trivia = skipTrivia(text, i);
    if (trivia !== i) {
      i = trivia;
      continue;
    }
    if (text[i] === '<') {
      const heredoc = skipHeredoc(text, i);
      if (heredoc != null) {
        i = heredoc;
        continue;
      }
    }
    if (text[i] === "'" || text[i] === '"') {
      i = skipString(text, i);
      continue;
    }
    if (text[i] === '{') {
      stack.push(blockKindBefore(text, i));
      i += 1;
      continue;
    }
    if (text[i] === '}') {
      stack.pop();
      i += 1;
      continue;
    }
    if (isUseKeyword(text, i) && stack.every((kind) => kind === 'namespace')) {
      const statement = parseUse(text, i);
      if (statement) {
        uses.push(statement);
        i = statement.to;
        continue;
      }
    }
    if (/[A-Za-z0-9_\\]/.test(text[i] ?? '')) {
      i += 1;
      while (i < text.length && /[A-Za-z0-9_\\]/.test(text[i] ?? '')) i += 1;
      continue;
    }
    i += 1;
  }
  return uses;
}

function parseUse(text: string, useAt: number): UseStatement | null {
  let i = skipTrivia(text, useAt + 3);
  if (i >= text.length || text[i] === '(' || text[i] === ';') return null;
  if (isWord(text, i, 'function')) i = skipTrivia(text, i + 'function'.length);
  else if (isWord(text, i, 'const')) i = skipTrivia(text, i + 'const'.length);
  if (i >= text.length || text[i] === '(' || text[i] === ';') return null;

  const items: UseItem[] = [];
  let itemStart = i;
  let depth = 0;
  while (i < text.length) {
    const trivia = skipTrivia(text, i);
    if (trivia !== i) {
      i = trivia;
      if (i >= text.length) return null;
    }
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (ch === ',' && depth === 0) {
      pushItem(text, itemStart, i, items);
      i += 1;
      itemStart = i;
      continue;
    }
    if (ch === ';' && depth === 0) {
      pushItem(text, itemStart, i, items);
      if (!items.length) return null;
      return { from: useAt, to: i + 1, items };
    }
    i += 1;
  }
  return null;
}

function pushItem(text: string, from: number, to: number, items: UseItem[]): void {
  while (from < to && /\s/.test(text[from] ?? '')) from += 1;
  while (to > from && /\s/.test(text[to - 1] ?? '')) to -= 1;
  if (from >= to) return;
  const open = text.indexOf('{', from);
  if (open >= 0 && open < to && text[to - 1] === '}') {
    const clauses = splitClauses(text, open + 1, to - 1);
    if (clauses.length) {
      items.push({ kind: 'group', from, to, clauses });
      return;
    }
  }
  items.push({ kind: 'name', from, to });
}

function splitClauses(text: string, from: number, to: number): Span[] {
  const clauses: Span[] = [];
  let start = from;
  let i = from;
  while (i < to) {
    const trivia = skipTrivia(text, i);
    if (trivia !== i && trivia <= to) {
      i = trivia;
      if (i >= to) break;
    }
    if (text[i] === "'" || text[i] === '"') {
      i = Math.min(to, skipString(text, i));
      continue;
    }
    if (text[i] === ',') {
      pushClause(text, start, i, clauses);
      i += 1;
      start = i;
      continue;
    }
    i += 1;
  }
  pushClause(text, start, to, clauses);
  return clauses;
}

function pushClause(text: string, from: number, to: number, clauses: Span[]): void {
  while (from < to && /\s/.test(text[from] ?? '')) from += 1;
  while (to > from && /\s/.test(text[to - 1] ?? '')) to -= 1;
  if (from < to) clauses.push({ from, to });
}

function isUseKeyword(text: string, index: number): boolean {
  if (!isWord(text, index, 'use')) return false;
  const before = index > 0 ? (text[index - 1] ?? '') : '';
  return before !== '$' && before !== '>' && before !== ':' && before !== '\\';
}

function isWord(text: string, index: number, word: string): boolean {
  if (index < 0 || index + word.length > text.length) return false;
  if (text.slice(index, index + word.length).toLowerCase() !== word) return false;
  const before = index > 0 ? (text[index - 1] ?? '') : '';
  const after = text[index + word.length] ?? '';
  return !/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after);
}

function blockKindBefore(text: string, braceAt: number): 'namespace' | 'other' {
  let index = braceAt - 1;
  while (index >= 0 && /[\s]/.test(text[index] ?? '')) index -= 1;
  const first = readWordBack(text, index);
  if (!first) return 'other';
  if (first.word.toLowerCase() === 'namespace') return 'namespace';
  const second = readWordBack(text, first.from - 1);
  if (second?.word.toLowerCase() === 'namespace') return 'namespace';
  return 'other';
}

function readWordBack(text: string, index: number): { word: string; from: number } | null {
  while (index >= 0 && /\s/.test(text[index] ?? '')) index -= 1;
  const end = index + 1;
  while (index >= 0 && /[A-Za-z0-9_\\]/.test(text[index] ?? '')) index -= 1;
  if (end === index + 1) return null;
  return { word: text.slice(index + 1, end), from: index + 1 };
}

function skipTrivia(text: string, index: number): number {
  let i = index;
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      i += 1;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i = Math.min(text.length, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function skipString(text: string, index: number): number {
  const quote = text[index];
  if (quote !== "'" && quote !== '"') return index + 1;
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i += 1;
  }
  return text.length;
}

function skipHeredoc(text: string, index: number): number | null {
  if (!text.startsWith('<<<', index)) return null;
  let i = index + 3;
  const quote = text[i] === "'" || text[i] === '"' ? text[i] : '';
  if (quote) i += 1;
  const start = i;
  while (i < text.length && /[A-Za-z0-9_]/.test(text[i] ?? '')) i += 1;
  const label = text.slice(start, i);
  if (!label) return null;
  if (quote) {
    if (text[i] !== quote) return null;
    i += 1;
  }
  if (text[i] === '\r') i += 1;
  if (text[i] !== '\n') return null;
  i += 1;
  const at = text.indexOf(`\n${label}`, i);
  if (at < 0) return text.length;
  return at + 1 + label.length;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return 'Не удалось убрать импорты';
}

function dispatchRemoteText(view: EditorView, next: string): void {
  const current = view.state.doc.toString();
  if (current === next) return;
  let prefix = 0;
  const minLen = Math.min(current.length, next.length);
  while (prefix < minLen && current[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < minLen - prefix && current[current.length - 1 - suffix] === next[next.length - 1 - suffix]) {
    suffix += 1;
  }
  view.dispatch({
    changes: { from: prefix, to: current.length - suffix, insert: next.slice(prefix, next.length - suffix) },
    annotations: Transaction.remote.of(true),
  });
}
