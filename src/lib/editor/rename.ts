import type { EditorView } from '@codemirror/view';
import { tr } from '../i18n';
import { isDesktop } from '../platform/detect';
import { isLspActiveFor } from '../lsp/session';
import { offsetAt, prepareLspRename, renameViaLsp, type RenameExtent } from '../lsp/rename';
import type { ToastHandler } from '../toast';
import { renameSpansAt, supportsTreeSitter } from '../treesitter/service';
import type { RenameScopeRange, RenameSpan } from '../treesitter/types';

const NAME = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

export function renameNothingMessage(): string {
  return tr('editor.rename.nothing');
}

function renameCrossFileMessage(): string {
  return tr('editor.rename.crossFile');
}

/** How far the rename bar may apply a symbol. */
export type RenameScope = 'visibility' | 'file' | 'project';

export type RenameOffer =
  | { action: 'refuse'; message: string }
  | {
      action: 'ready';
      name: string;
      /** Tree-sitter spans of this binding in the file. Empty when the declaration is elsewhere or unknown. */
      spans: RenameSpan[];
      /** Declaration bounds. Null when the binding is cross-file or unknown. */
      scope: RenameScopeRange | null;
      /** Desktop with a language server: file and project can be chosen. */
      lsp: boolean;
      needsPrepare: boolean;
    };

export function renameScopeLabel(scope: RenameScope): string {
  if (scope === 'visibility') return tr('editor.rename.scope.visibility');
  if (scope === 'file') return tr('editor.rename.scope.file');
  return tr('editor.rename.scope.project');
}

/** Web and a desktop without a language server only rename inside the declaration scope. */
export function renameScopesFor(offer: { lsp: boolean; scope: RenameScopeRange | null }): RenameScope[] {
  if (!offer.lsp) return ['visibility'];
  const scopes: RenameScope[] = [];
  if (offer.scope) scopes.push('visibility');
  scopes.push('file', 'project');
  return scopes;
}

/**
 * Widest level that still matches where the references sit.
 * Another file is the project. A same-file reference outside the declaration is the file.
 * No references keep the declaration scope when it is known.
 */
export function defaultRenameScope(
  refs: { path: string; offset: number }[],
  currentPath: string,
  scope: RenameScopeRange | null,
): RenameScope {
  if (refs.some((ref) => ref.path !== currentPath)) return 'project';
  if (!scope) return 'file';
  const outside = refs.some((ref) => ref.path === currentPath && (ref.offset < scope.from || ref.offset >= scope.to));
  return outside ? 'file' : 'visibility';
}

/** 1-based line and 0-based column, as `LspLocation`. Other files do not need an offset. */
export function referenceOffsets(
  refs: { path: string; line: number; column: number }[],
  currentPath: string,
  text: string,
): { path: string; offset: number }[] {
  return refs.map((ref) => ({
    path: ref.path,
    offset:
      ref.path === currentPath ? offsetAt(text, { line: Math.max(0, ref.line - 1), character: ref.column }) : 0,
  }));
}

/** Spans that lie entirely inside the declaration. A missing range keeps every span. */
export function spansInScope(spans: RenameSpan[], scope: RenameScopeRange | null): RenameSpan[] {
  if (!scope) return spans;
  return spans.filter((span) => span.from >= scope.from && span.to <= scope.to);
}

function typedRenameName(typed: string, previous: string): string {
  const trimmed = typed.trim();
  return !previous.startsWith('$') && trimmed.startsWith('$') ? trimmed.slice(1) : trimmed;
}

/** `ok` is a new identifier. `same` and `empty` are not applied; `invalid` is a bad character. */
export function renameFieldState(typed: string, previous: string): 'empty' | 'same' | 'invalid' | 'ok' {
  const name = typedRenameName(typed, previous);
  if (!name) return 'empty';
  if (!NAME.test(name)) return 'invalid';
  if (name === previous) return 'same';
  return 'ok';
}

/** Empty, unchanged, or not an identifier. A leading `$` is dropped when the current name has none. */
export function acceptedRenameName(typed: string, previous: string): string | null {
  const name = typedRenameName(typed, previous);
  if (renameFieldState(typed, previous) !== 'ok') return null;
  return name;
}

/**
 * Tree-sitter decides whether the cursor is on a renameable name.
 * Desktop with a running language server may widen the scope later; otherwise only the declaration scope.
 */
export async function inspectRename(path: string, index: number): Promise<RenameOffer> {
  const lsp = isDesktop() && isLspActiveFor(path);
  if (supportsTreeSitter(path)) {
    const probe = await renameSpansAt(path, index);
    if (!probe) return { action: 'refuse', message: renameNothingMessage() };
    if ('crossFile' in probe) {
      if (lsp) return { action: 'ready', name: probe.name, spans: [], scope: null, lsp: true, needsPrepare: false };
      return { action: 'refuse', message: renameCrossFileMessage() };
    }
    return { action: 'ready', name: probe.name, spans: probe.spans, scope: probe.scope, lsp, needsPrepare: false };
  }
  if (lsp) return { action: 'ready', name: '', spans: [], scope: null, lsp: true, needsPrepare: true };
  return { action: 'refuse', message: renameNothingMessage() };
}

export function applyFileSpans(view: EditorView, spans: RenameSpan[], insert: string): void {
  view.dispatch({
    changes: spans.map((span) => ({ from: span.from, to: span.to, insert })),
    userEvent: 'rename',
  });
}

function appliedToast(occurrences: number, files: number, skippedResources: number): string {
  const base =
    files > 1
      ? tr('editor.rename.appliedFiles', { occurrences, files })
      : tr('editor.rename.appliedFile', { occurrences });
  if (!skippedResources) return base;
  return tr('editor.rename.appliedSkipped', { base });
}

function fallbackSpans(
  offer: Extract<RenameOffer, { action: 'ready' }>,
  chosen: RenameScope,
): RenameSpan[] {
  if (chosen === 'visibility') return spansInScope(offer.spans, offer.scope);
  return offer.spans;
}

function extentFor(offer: Extract<RenameOffer, { action: 'ready' }>, chosen: RenameScope): RenameExtent {
  if (chosen === 'project') return { kind: 'project' };
  if (chosen === 'file' || !offer.scope) return { kind: 'file' };
  return { kind: 'range', from: offer.scope.from, to: offer.scope.to };
}

/** Ask for `newName` only after `inspectRename` (and `prepareLspRename` when the offer says so). */
export async function commitRename(
  path: string,
  view: EditorView,
  index: number,
  offer: RenameOffer,
  typed: string,
  scope: RenameScope,
  onToast?: ToastHandler,
): Promise<boolean> {
  if (offer.action === 'refuse') {
    onToast?.(offer.message);
    return false;
  }
  const name = acceptedRenameName(typed, offer.name);
  if (!name) return false;

  const chosen: RenameScope = offer.lsp ? scope : 'visibility';
  if (!offer.lsp) {
    const spans = spansInScope(offer.spans, offer.scope);
    if (!spans.length) {
      onToast?.(renameNothingMessage());
      return false;
    }
    applyFileSpans(view, spans, name);
    onToast?.(tr('editor.rename.appliedCount', { count: spans.length }));
    return true;
  }

  const result = await renameViaLsp(path, view, index, name, offer.name, extentFor(offer, chosen));
  if (result.status === 'applied') {
    onToast?.(appliedToast(result.occurrences, result.files, result.skippedResources));
    return true;
  }
  const fallback = fallbackSpans(offer, chosen);
  if ((result.status === 'unsupported' || result.status === 'empty') && fallback.length) {
    applyFileSpans(view, fallback, name);
    onToast?.(appliedToast(fallback.length, 1, 0));
    return true;
  }
  if (result.status === 'unsupported') {
    onToast?.(tr('editor.rename.lspUnsupported'), { variant: 'info' });
    return false;
  }
  if (result.status === 'error') {
    onToast?.(tr('editor.rename.failed', { message: result.message }), { variant: 'error' });
    return false;
  }
  onToast?.(renameNothingMessage());
  return false;
}

export { prepareLspRename };
