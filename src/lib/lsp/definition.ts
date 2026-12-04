import { LSPPlugin } from '@codemirror/lsp-client';
import type { EditorView } from '@codemirror/view';
import { writable } from 'svelte/store';
import { currentCaret, recordJump, type JumpLocation } from '../editor/jump-history';
import { revealEditorLine } from '../editor/reveal';
import { openFileTab, openReferencesTab } from '../fs/editor';
import { jumpToDefinition } from '../treesitter/service';
import type { ToastHandler } from '../toast';
import { laravelDefinitionAt } from './laravel';
import { lspClientForPath, pathForUri } from './session';

/** Position in a project file, 1-based line and 0-based UTF-16 column (matches `revealEditorLine`). */
export type LspLocation = {
  path: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
};

type LspPosition = { line: number; character: number };
type LspRange = { start: LspPosition; end: LspPosition };
type RawLocation = { uri: string; range: LspRange };
type RawLocationLink = { targetUri: string; targetRange: LspRange; targetSelectionRange?: LspRange };

function toRawLocation(item: RawLocation | RawLocationLink): RawLocation | null {
  if ('targetUri' in item) {
    const range = item.targetSelectionRange ?? item.targetRange;
    return range ? { uri: item.targetUri, range } : null;
  }
  return item.uri && item.range ? item : null;
}

function toLocations(result: unknown): LspLocation[] {
  const items: Array<RawLocation | RawLocationLink> = Array.isArray(result)
    ? (result as Array<RawLocation | RawLocationLink>)
    : result
      ? [result as RawLocation | RawLocationLink]
      : [];
  const out: LspLocation[] = [];
  for (const item of items) {
    const raw = toRawLocation(item);
    if (!raw) continue;
    const path = pathForUri(raw.uri);
    if (!path) continue;
    out.push({
      path,
      line: raw.range.start.line + 1,
      column: raw.range.start.character,
      endLine: raw.range.end.line + 1,
      endColumn: raw.range.end.character,
    });
  }
  return out;
}

async function requestLocations(
  method: 'textDocument/definition' | 'textDocument/references',
  path: string,
  view: EditorView,
  pos: number,
  extra: Record<string, unknown> = {},
): Promise<LspLocation[] | null> {
  const hit = lspClientForPath(path);
  const plugin = LSPPlugin.get(view);
  if (!hit || !plugin) return null;
  const position = plugin.toPosition(pos);
  hit.client.sync();
  if (method === 'textDocument/definition') {
    const raw = await laravelDefinitionAt(hit.uri, position, hit.client);
    const fromLaravel = raw ? toLocations(raw) : [];
    if (fromLaravel.length > 0) return fromLaravel;
  }
  const result = await hit.client.request<Record<string, unknown>, unknown>(method, {
    textDocument: { uri: hit.uri },
    position,
    ...extra,
  });
  return toLocations(result);
}

/** `textDocument/definition` for the position. Null when no server is running for the file. */
export function lspDefinitionAt(path: string, view: EditorView, pos: number): Promise<LspLocation[] | null> {
  return requestLocations('textDocument/definition', path, view, pos);
}

/** `textDocument/references` for the position (declaration included). Null when no server is running. */
export function lspReferencesAt(path: string, view: EditorView, pos: number): Promise<LspLocation[] | null> {
  return requestLocations('textDocument/references', path, view, pos, {
    context: { includeDeclaration: true },
  });
}

/** Open a location in the editor and record it in jump history. */
export async function openLspLocation(
  from: string,
  target: LspLocation,
  origin?: JumpLocation | null,
): Promise<void> {
  const caret = origin === undefined ? currentCaret() : origin;
  if (caret) {
    recordJump(caret, { path: target.path, line: target.line, column: target.column });
  }
  revealEditorLine(target.path, target.line, target.endLine, target.column, target.endColumn);
  if (target.path !== from) await openFileTab(target.path);
}

/** Result list for the references tab. `fromText` is the source buffer at search time. */
export type LspReferencesState = {
  from: string;
  fromText: string;
  items: LspLocation[];
};

export const lspReferences = writable<LspReferencesState | null>(null);

export function closeLspReferences(): void {
  lspReferences.set(null);
}

/**
 * Shift+F12 and the context menu. Needs a running server: tree-sitter cannot find all uses.
 * One result opens directly; several open the references tab.
 */
export async function findReferences(
  path: string,
  view: EditorView,
  pos: number,
  onToast?: ToastHandler,
  origin?: JumpLocation | null,
): Promise<void> {
  const from = origin === undefined ? currentCaret() : origin;
  if (!lspClientForPath(path)) {
    onToast?.('Поиск ссылок работает, когда для этого языка запущен LSP сервер', { variant: 'info' });
    return;
  }
  try {
    const items = (await lspReferencesAt(path, view, pos)) ?? [];
    if (items.length === 0) {
      onToast?.('Ссылки не найдены');
    } else if (items.length === 1) {
      await openLspLocation(path, items[0], from);
    } else {
      lspReferences.set({ from: path, fromText: view.state.doc.toString(), items });
      openReferencesTab();
    }
  } catch (err) {
    onToast?.(`Поиск ссылок не удался: ${err instanceof Error ? err.message : String(err)}`, { variant: 'error' });
  }
}

/**
 * Ctrl+click, F12, Mod-b and the context menu. LSP first when the file's server is running;
 * otherwise (or when LSP returns nothing) the tree-sitter index in `treesitter/service.ts`.
 */
export async function goToDefinition(
  path: string,
  view: EditorView,
  pos: number,
  index: number,
  onToast?: ToastHandler,
  origin?: JumpLocation | null,
): Promise<boolean> {
  const from = origin === undefined ? currentCaret() : origin;
  try {
    const locations = await lspDefinitionAt(path, view, pos);
    if (locations && locations.length > 0) {
      await openLspLocation(path, locations[0], from);
      return true;
    }
  } catch {
    // Server failed or timed out: fall back to tree-sitter below.
  }
  return jumpToDefinition(path, index, onToast, from);
}
