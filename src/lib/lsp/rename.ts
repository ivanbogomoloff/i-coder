import { LSPPlugin, type WorkspaceMapping } from '@codemirror/lsp-client';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { get } from 'svelte/store';
import { openFiles, setOpenFileContent, updateFileContent } from '../fs/editor';
import { getWorkspace } from '../fs/store';
import { lspReferencesAt, type LspLocation } from './definition';
import { lspClientForPath, lspViewsForPath, notifyLspWatchedChanges, pathForUri, syncLspPaths, uriForPath } from './session';

export type LspPosition = { line: number; character: number };
export type LspRange = { start: LspPosition; end: LspPosition };
export type LspTextEdit = { range: LspRange; newText: string };

export type ParsedWorkspaceEdit = {
  /** Text edits grouped by URI. `documentChanges` wins over `changes` when both are present. */
  files: { uri: string; edits: LspTextEdit[] }[];
  skippedResources: number;
};

type PrepareRename =
  | { status: 'ok'; name: string }
  | { status: 'refuse' }
  | { status: 'unsupported' };

export type LspRenameResult =
  | { status: 'unsupported' }
  | { status: 'empty' }
  | { status: 'applied'; files: number; occurrences: number; skippedResources: number }
  | { status: 'error'; message: string };

function lineBreakAt(text: string, offset: number): { at: number; len: number } | null {
  const nl = text.indexOf('\n', offset);
  const cr = text.indexOf('\r', offset);
  if (nl < 0 && cr < 0) return null;
  if (cr >= 0 && (nl < 0 || cr < nl)) {
    return { at: cr, len: text.charCodeAt(cr + 1) === 10 ? 2 : 1 };
  }
  return { at: nl, len: 1 };
}

/** UTF-16 line/character (LSP) to a JavaScript string index. The line break itself is not part of the line. */
export function offsetAt(text: string, pos: LspPosition): number {
  let offset = 0;
  let row = 0;
  const line = Math.max(0, pos.line);
  while (row < line) {
    const br = lineBreakAt(text, offset);
    if (!br) return text.length;
    offset = br.at + br.len;
    row += 1;
  }
  const br = lineBreakAt(text, offset);
  const lineEnd = br ? br.at : text.length;
  return Math.min(lineEnd, offset + Math.max(0, pos.character));
}

/** Inverse of `offsetAt`: a JavaScript string index to an LSP line/character. */
export function positionAt(text: string, index: number): LspPosition {
  const capped = Math.max(0, Math.min(index, text.length));
  let line = 0;
  let lineStart = 0;
  let offset = 0;
  while (offset < capped) {
    const br = lineBreakAt(text, offset);
    if (!br || br.at >= capped) break;
    line += 1;
    offset = br.at + br.len;
    lineStart = offset;
  }
  return { line, character: capped - lineStart };
}

function isNameGlue(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

/**
 * A reference range may be the identifier itself or a wider token that ends with it
 * (`->findLatest`). Anything else is left alone.
 */
export function identifierEdit(
  text: string,
  range: LspRange,
  oldName: string,
  newName: string,
): LspTextEdit | null {
  if (!oldName || oldName === newName) return null;
  const from = offsetAt(text, range.start);
  const to = offsetAt(text, range.end);
  if (from >= to) return null;
  const slice = text.slice(from, to);
  if (slice === oldName) return { range, newText: newName };
  if (!slice.endsWith(oldName)) return null;
  const nameAt = slice.length - oldName.length;
  const before = slice[nameAt - 1];
  if (!before || isNameGlue(before)) return null;
  return {
    range: { start: positionAt(text, from + nameAt), end: range.end },
    newText: newName,
  };
}

/**
 * A server range may include the PHP `$`, while `newText` is the bare name.
 * Shift the start past that sigil. A `$` only on the new text is dropped, so a bare name does not become `$$name`.
 */
export function preserveDollarSigil(
  text: string,
  from: number,
  to: number,
  insert: string,
): { from: number; insert: string } {
  const slice = text.slice(Math.max(0, from), Math.max(from, to));
  if (slice.startsWith('$') && !insert.startsWith('$')) return { from: from + 1, insert };
  if (slice.length > 0 && !slice.startsWith('$') && insert.startsWith('$')) return { from, insert: insert.slice(1) };
  return { from, insert };
}

export function applyLspTextEdits(text: string, edits: LspTextEdit[]): string {
  const spans = edits.map((edit) => {
    const from = offsetAt(text, edit.range.start);
    const to = offsetAt(text, edit.range.end);
    const kept = preserveDollarSigil(text, from, to, edit.newText);
    return { from: kept.from, to, insert: kept.insert };
  });
  spans.sort((a, b) => b.from - a.from || b.to - a.to);
  let next = text;
  for (const span of spans) {
    const from = Math.max(0, Math.min(span.from, next.length));
    const to = Math.max(from, Math.min(span.to, next.length));
    next = next.slice(0, from) + span.insert + next.slice(to);
  }
  return next;
}

function asPosition(value: unknown): LspPosition | null {
  if (!value || typeof value !== 'object') return null;
  const pos = value as { line?: unknown; character?: unknown };
  if (typeof pos.line !== 'number' || typeof pos.character !== 'number') return null;
  return { line: pos.line, character: pos.character };
}

function asTextEdit(value: unknown): LspTextEdit | null {
  if (!value || typeof value !== 'object') return null;
  const edit = value as { range?: { start?: unknown; end?: unknown }; newText?: unknown };
  const start = asPosition(edit.range?.start);
  const end = asPosition(edit.range?.end);
  if (!start || !end || typeof edit.newText !== 'string') return null;
  return { range: { start, end }, newText: edit.newText };
}

function asTextEdits(value: unknown): LspTextEdit[] {
  if (!Array.isArray(value)) return [];
  const edits: LspTextEdit[] = [];
  for (const item of value) {
    const edit = asTextEdit(item);
    if (edit) edits.push(edit);
  }
  return edits;
}

function isResourceOperation(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === 'create' || kind === 'rename' || kind === 'delete';
}

/** Pull text edits out of a `WorkspaceEdit`. File create/rename/delete operations are counted and dropped. */
export function parseWorkspaceEdit(edit: unknown): ParsedWorkspaceEdit {
  const files: { uri: string; edits: LspTextEdit[] }[] = [];
  let skippedResources = 0;
  if (!edit || typeof edit !== 'object') return { files, skippedResources };

  const raw = edit as { changes?: unknown; documentChanges?: unknown };
  if (Array.isArray(raw.documentChanges)) {
    for (const item of raw.documentChanges) {
      if (isResourceOperation(item)) {
        skippedResources += 1;
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const change = item as { textDocument?: { uri?: unknown }; edits?: unknown; kind?: unknown };
      if (change.kind != null || typeof change.textDocument?.uri !== 'string') continue;
      const edits = asTextEdits(change.edits);
      if (edits.length) files.push({ uri: change.textDocument.uri, edits });
    }
    return { files, skippedResources };
  }

  if (raw.changes && typeof raw.changes === 'object') {
    for (const [uri, value] of Object.entries(raw.changes as Record<string, unknown>)) {
      const edits = asTextEdits(value);
      if (edits.length) files.push({ uri, edits });
    }
  }
  return { files, skippedResources };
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
  return String(err);
}

function isMethodMissing(err: unknown): boolean {
  if (errorCode(err) === -32601) return true;
  return /method not found|not implemented/i.test(errorMessage(err));
}

/** `false` when the server advertised no rename provider. `null` when capabilities are not known yet. */
function renameProvider(client: { serverCapabilities: { renameProvider?: unknown } | null }): boolean | null {
  const caps = client.serverCapabilities;
  if (!caps) return null;
  return !!caps.renameProvider;
}

function placeholderFromPrepare(result: unknown, doc: string): string | null {
  if (!result || typeof result !== 'object') return null;
  const raw = result as { range?: { start?: unknown; end?: unknown }; placeholder?: unknown; start?: unknown; end?: unknown };
  if (typeof raw.placeholder === 'string' && raw.placeholder) return raw.placeholder;
  const start = asPosition(raw.range?.start ?? raw.start);
  const end = asPosition(raw.range?.end ?? raw.end);
  if (!start || !end) return null;
  const text = doc.slice(offsetAt(doc, start), offsetAt(doc, end));
  return text || null;
}

/** `textDocument/prepareRename`. `unsupported` means the server has no such method; the rename request may still work. */
export async function prepareLspRename(path: string, view: EditorView, pos: number): Promise<PrepareRename> {
  const hit = lspClientForPath(path);
  const plugin = LSPPlugin.get(view);
  if (!hit || !plugin) return { status: 'unsupported' };
  if (renameProvider(hit.client) === false) return { status: 'unsupported' };
  hit.client.sync();
  try {
    const result = await hit.client.request<Record<string, unknown>, unknown>('textDocument/prepareRename', {
      textDocument: { uri: hit.uri },
      position: plugin.toPosition(pos),
    });
    if (result == null) return { status: 'refuse' };
    const name = placeholderFromPrepare(result, view.state.doc.toString());
    if (!name) return { status: 'refuse' };
    return { status: 'ok', name };
  } catch (err) {
    if (isMethodMissing(err)) return { status: 'unsupported' };
    return { status: 'refuse' };
  }
}

type MappedEdit = { from: number; to: number; insert: string };

function editsForText(uri: string | null, edits: LspTextEdit[], text: string, mapping: WorkspaceMapping | null): MappedEdit[] {
  return edits.map((edit) => {
    let from = offsetAt(text, edit.range.start);
    let to = offsetAt(text, edit.range.end);
    if (mapping && uri) {
      try {
        from = mapping.mapPosition(uri, edit.range.start);
        to = mapping.mapPosition(uri, edit.range.end);
      } catch {
        // The file is not an open LSP document. Keep the buffer offsets.
      }
    }
    const kept = preserveDollarSigil(text, from, to, edit.newText);
    return { from: kept.from, to, insert: kept.insert };
  });
}

function editTouchesOtherFile(parsed: ParsedWorkspaceEdit, currentPath: string): boolean {
  for (const file of parsed.files) {
    const filePath = pathForUri(file.uri);
    if (filePath && filePath !== currentPath && file.edits.length) return true;
  }
  return false;
}

type PathEdits = { path: string; uri: string | null; edits: LspTextEdit[] };

/** How far a rename may reach. `range` is a JavaScript string span in the current file. */
export type RenameExtent =
  | { kind: 'project' }
  | { kind: 'file' }
  | { kind: 'range'; from: number; to: number };

/** Keep edits that lie entirely inside `[from, to)`. */
export function editsInside(text: string, edits: LspTextEdit[], from: number, to: number): LspTextEdit[] {
  if (from >= to) return [];
  return edits.filter((edit) => {
    const start = offsetAt(text, edit.range.start);
    const end = offsetAt(text, edit.range.end);
    return start >= from && end <= to && start < end;
  });
}

function limitGroups(groups: PathEdits[], currentPath: string, extent: RenameExtent, text: string): PathEdits[] {
  if (extent.kind === 'project') return groups;
  const own = groups.filter((group) => group.path === currentPath && group.edits.length);
  if (extent.kind === 'file') return own;
  return own
    .map((group) => ({ ...group, edits: editsInside(text, group.edits, extent.from, extent.to) }))
    .filter((group) => group.edits.length);
}

/**
 * `textDocument/rename` when it already covers another file.
 * Otherwise `textDocument/references` supplies the call sites, applied once.
 * The open editor gets one undo step. Other open tabs become dirty. Closed files are written to disk.
 * `extent` drops edits outside the chosen scope after the server responds.
 */
export async function renameViaLsp(
  path: string,
  view: EditorView,
  pos: number,
  newName: string,
  oldName: string,
  extent: RenameExtent = { kind: 'project' },
): Promise<LspRenameResult> {
  const hit = lspClientForPath(path);
  const plugin = LSPPlugin.get(view);
  if (!hit || !plugin) return { status: 'unsupported' };
  hit.client.sync();
  const text = view.state.doc.toString();
  const limited = (groups: PathEdits[]) => limitGroups(groups, path, extent, text);
  try {
    return await hit.client.withMapping(async (mapping) => {
      let parsed: ParsedWorkspaceEdit = { files: [], skippedResources: 0 };
      if (renameProvider(hit.client) !== false) {
        try {
          const edit = await hit.client.request<Record<string, unknown>, unknown>('textDocument/rename', {
            textDocument: { uri: hit.uri },
            position: plugin.toPosition(pos),
            newName,
          });
          if (edit != null) parsed = parseWorkspaceEdit(edit);
        } catch (err) {
          if (!isMethodMissing(err)) return { status: 'error', message: errorMessage(err) };
        }
      }
      if (editTouchesOtherFile(parsed, path)) {
        return applyGroups(path, view, limited(groupsFromWorkspace(parsed)), mapping, parsed.skippedResources);
      }

      let references: LspLocation[] | null = null;
      try {
        references = await lspReferencesAt(path, view, pos);
      } catch (err) {
        if (!isMethodMissing(err)) return { status: 'error', message: errorMessage(err) };
      }
      const fromRefs = references ? await groupsFromReferences(references, oldName, newName, path, view) : [];
      if (fromRefs.some((group) => group.edits.length)) {
        return applyGroups(path, view, limited(fromRefs), mapping, 0);
      }
      if (parsed.files.length) {
        return applyGroups(path, view, limited(groupsFromWorkspace(parsed)), mapping, parsed.skippedResources);
      }
      return { status: 'empty' };
    });
  } catch (err) {
    if (isMethodMissing(err)) return { status: 'unsupported' };
    return { status: 'error', message: errorMessage(err) };
  }
}

function groupsFromWorkspace(parsed: ParsedWorkspaceEdit): PathEdits[] {
  const groups: PathEdits[] = [];
  for (const file of parsed.files) {
    const filePath = pathForUri(file.uri);
    if (!filePath || !file.edits.length) continue;
    groups.push({ path: filePath, uri: file.uri, edits: file.edits });
  }
  return groups;
}

async function textOf(filePath: string, currentPath: string, view: EditorView): Promise<string | null> {
  if (filePath === currentPath) return view.state.doc.toString();
  const open = get(openFiles).find((item) => item.path === filePath);
  if (open) return open.content;
  const fs = getWorkspace();
  if (!fs) return null;
  try {
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

async function groupsFromReferences(
  locations: LspLocation[],
  oldName: string,
  newName: string,
  currentPath: string,
  view: EditorView,
): Promise<PathEdits[]> {
  const byPath = new Map<string, LspLocation[]>();
  for (const loc of locations) {
    const list = byPath.get(loc.path) ?? [];
    list.push(loc);
    byPath.set(loc.path, list);
  }
  const groups: PathEdits[] = [];
  for (const [filePath, locs] of byPath) {
    const text = await textOf(filePath, currentPath, view);
    if (text == null) continue;
    const seen = new Set<string>();
    const edits: LspTextEdit[] = [];
    for (const loc of locs) {
      const edit = identifierEdit(
        text,
        {
          start: { line: loc.line - 1, character: loc.column },
          end: { line: loc.endLine - 1, character: loc.endColumn },
        },
        oldName,
        newName,
      );
      if (!edit) continue;
      const key = `${edit.range.start.line}:${edit.range.start.character}:${edit.range.end.line}:${edit.range.end.character}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edits.push(edit);
    }
    if (edits.length) groups.push({ path: filePath, uri: uriForPath(filePath), edits });
  }
  return groups;
}

/** Put `next` into a view that is not the undo target. A shared prefix keeps the other pane's cursor. */
function dispatchRemoteText(view: EditorView, next: string): void {
  const current = view.state.doc.toString();
  if (current === next) return;
  let prefix = 0;
  const minLen = Math.min(current.length, next.length);
  while (prefix < minLen && current[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  view.dispatch({
    changes: { from: prefix, to: current.length - suffix, insert: next.slice(prefix, next.length - suffix) },
    annotations: Transaction.remote.of(true),
  });
}

async function applyGroups(
  currentPath: string,
  view: EditorView,
  groups: PathEdits[],
  mapping: WorkspaceMapping | null,
  skippedResources: number,
): Promise<LspRenameResult> {
  let files = 0;
  let occurrences = 0;
  const published: { path: string; text: string }[] = [];
  const closed: string[] = [];
  for (const group of groups) {
    if (!group.edits.length) continue;
    if (group.path === currentPath) {
      const text = view.state.doc.toString();
      const changes = editsForText(group.uri, group.edits, text, mapping);
      if (!changes.length) continue;
      view.dispatch({ changes, userEvent: 'rename' });
      published.push({ path: currentPath, text: view.state.doc.toString() });
      files += 1;
      occurrences += changes.length;
      continue;
    }
    const open = get(openFiles).find((item) => item.path === group.path);
    if (open) {
      const next = applyLspTextEdits(open.content, group.edits);
      if (next === open.content) continue;
      updateFileContent(group.path, next);
      published.push({ path: group.path, text: next });
      files += 1;
      occurrences += group.edits.length;
      continue;
    }
    const fs = getWorkspace();
    if (!fs) continue;
    const text = await fs.readFile(group.path);
    const next = applyLspTextEdits(text, group.edits);
    if (next === text) continue;
    await fs.writeFile(group.path, next, false);
    setOpenFileContent(group.path, next);
    closed.push(group.path);
    files += 1;
    occurrences += group.edits.length;
  }
  if (occurrences === 0) return { status: 'empty' };
  for (const item of published) {
    for (const other of lspViewsForPath(item.path)) {
      if (item.path === currentPath && other === view) continue;
      dispatchRemoteText(other, item.text);
    }
  }
  // The server must see the new text before the next Find References, not on that request itself.
  syncLspPaths(published.map((item) => item.path));
  notifyLspWatchedChanges(closed);
  return { status: 'applied', files, occurrences, skippedResources };
}
