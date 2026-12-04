import { getIndentUnit, indentUnit } from '@codemirror/language';
import { LSPPlugin, type WorkspaceMapping } from '@codemirror/lsp-client';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { offsetAt, type LspPosition, type LspTextEdit } from './rename';
import { lspClientForPath, lspViewsForPath, syncLspPaths } from './session';

export type FormatSelection = { from: number; to: number };

export type FormatCapabilities = {
  documentFormattingProvider?: unknown;
  documentRangeFormattingProvider?: unknown;
} | null;

export type FormatResult =
  | { status: 'unsupported' }
  | { status: 'unchanged' }
  | { status: 'applied' }
  | { status: 'error'; message: string };

type FormatKind = 'document' | 'range';

function providerOn(value: unknown): boolean {
  return value != null && value !== false;
}

/**
 * `range` formats the selection (or the whole file, when the server has no document formatter).
 * `document` formats the file. Null when the server cannot format.
 */
export function formatRequestKind(caps: FormatCapabilities | undefined, selection: FormatSelection): FormatKind | null {
  const range = providerOn(caps?.documentRangeFormattingProvider);
  const document = providerOn(caps?.documentFormattingProvider);
  if (selection.from !== selection.to && range) return 'range';
  if (document) return 'document';
  if (range) return 'range';
  return null;
}

export function formattingAvailable(path: string | null | undefined): boolean {
  const hit = lspClientForPath(path);
  if (!hit) return false;
  return formatRequestKind(hit.client.serverCapabilities, { from: 0, to: 0 }) != null;
}

/** `textDocument/formatting` and `textDocument/rangeFormatting` both return `TextEdit[] | null`. */
export function parseFormattingEdits(result: unknown): LspTextEdit[] {
  if (!Array.isArray(result)) return [];
  const edits: LspTextEdit[] = [];
  for (const item of result) {
    const edit = asTextEdit(item);
    if (edit) edits.push(edit);
  }
  return edits;
}

/**
 * Format the selection when it is non-empty and the server supports range formatting.
 * Otherwise format the whole document.
 */
export async function formatViaLsp(path: string, view: EditorView, selection: FormatSelection): Promise<FormatResult> {
  const hit = lspClientForPath(path);
  const plugin = LSPPlugin.get(view);
  if (!hit || !plugin || plugin.uri !== hit.uri) return { status: 'unsupported' };
  const kind = formatRequestKind(hit.client.serverCapabilities, selection);
  if (!kind) return { status: 'unsupported' };
  const from = Math.min(selection.from, selection.to);
  const to = Math.max(selection.from, selection.to);
  const selected = from !== to;
  try {
    hit.client.sync();
    return await hit.client.withMapping(async (mapping) => {
      if (LSPPlugin.get(view)?.uri !== hit.uri) return { status: 'unsupported' };
      const options = {
        tabSize: getIndentUnit(view.state),
        insertSpaces: view.state.facet(indentUnit).indexOf('\t') < 0,
      };
      const params: Record<string, unknown> = { textDocument: { uri: hit.uri }, options };
      const method = kind === 'range' ? 'textDocument/rangeFormatting' : 'textDocument/formatting';
      if (kind === 'range') {
        const start = selected ? from : 0;
        const end = selected ? to : view.state.doc.length;
        params.range = { start: plugin.toPosition(start), end: plugin.toPosition(end) };
      }
      const result = await hit.client.request<Record<string, unknown>, unknown>(method, params);
      const edits = parseFormattingEdits(result);
      if (!edits.length) return { status: 'unchanged' };
      const before = view.state.doc.toString();
      const changes = editsForDocument(hit.uri, edits, before, mapping);
      if (!changes.length) return { status: 'unchanged' };
      view.dispatch({ changes, userEvent: 'format' });
      const next = view.state.doc.toString();
      if (next === before) return { status: 'unchanged' };
      for (const other of lspViewsForPath(path)) {
        if (other !== view) dispatchRemoteText(other, next);
      }
      syncLspPaths([path]);
      return { status: 'applied' };
    });
  } catch (err) {
    if (isMethodMissing(err)) return { status: 'unsupported' };
    return { status: 'error', message: errorMessage(err) };
  }
}

function editsForDocument(
  uri: string,
  edits: readonly LspTextEdit[],
  text: string,
  mapping: WorkspaceMapping,
): { from: number; to: number; insert: string }[] {
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const edit of edits) {
    let from: number;
    let to: number;
    try {
      from = mapping.mapPosition(uri, edit.range.start);
      to = mapping.mapPosition(uri, edit.range.end);
    } catch {
      from = offsetAt(text, edit.range.start);
      to = offsetAt(text, edit.range.end);
    }
    if (from > to) continue;
    changes.push({ from, to, insert: edit.newText });
  }
  return changes;
}

function asTextEdit(value: unknown): LspTextEdit | null {
  if (!value || typeof value !== 'object') return null;
  const edit = value as { range?: { start?: unknown; end?: unknown }; newText?: unknown };
  const start = asPosition(edit.range?.start);
  const end = asPosition(edit.range?.end);
  if (!start || !end || typeof edit.newText !== 'string') return null;
  return { range: { start, end }, newText: edit.newText };
}

function asPosition(value: unknown): LspPosition | null {
  if (!value || typeof value !== 'object') return null;
  const pos = value as { line?: unknown; character?: unknown };
  if (typeof pos.line !== 'number' || typeof pos.character !== 'number') return null;
  return { line: pos.line, character: pos.character };
}

function errorCode(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'number') return code;
  const nested = (err as { error?: { code?: unknown } }).error;
  if (nested && typeof nested.code === 'number') return nested.code;
  return null;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return 'Не удалось отформатировать';
}

function isMethodMissing(err: unknown): boolean {
  if (errorCode(err) === -32601) return true;
  return /method not found|not implemented/i.test(errorMessage(err));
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
