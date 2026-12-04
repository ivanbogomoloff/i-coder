import type { EditorView } from '@codemirror/view';
import { bodyOffsetToDocPos, shouldLintJsonBody } from '../http-client/json-body-lint';
import { requestAtLine } from '../http-client/parse';
import type { HttpRequestBlock } from '../http-client/types';

export type TextRange = { from: number; to: number };

/** Pretty-print JSON text with a 2-space indent, or null if invalid. */
export function tryFormatJsonText(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text) as unknown, null, 2);
  } catch {
    return null;
  }
}

/** Format the whole document as JSON with a 2-space indent. Keeps undo history. */
export function formatJsonCommand(view: EditorView): boolean {
  return formatJsonRange(view, 0, view.state.doc.length);
}

/** Replace `[from, to)` with pretty-printed JSON. */
export function formatJsonRange(view: EditorView, from: number, to: number): boolean {
  const currentText = view.state.sliceDoc(from, to);
  const formatted = tryFormatJsonText(currentText);
  if (formatted == null) {
    console.warn('Невалидный JSON, форматирование невозможно');
    return false;
  }
  if (formatted === currentText) return true;
  view.dispatch({
    changes: { from, to, insert: formatted },
    selection: { anchor: from, head: from + formatted.length },
  });
  return true;
}

/**
 * Selection that parses as JSON, or the JSON request body under the caret in a `.http` file.
 * Bare `{{var}}` (outside quotes) is not valid JSON and yields null.
 */
export function resolveHttpJsonFormatRange(
  view: EditorView,
  blocks: HttpRequestBlock[],
): TextRange | null {
  const sel = view.state.selection.main;
  if (sel.from !== sel.to) {
    const text = view.state.sliceDoc(sel.from, sel.to);
    return tryFormatJsonText(text) != null ? { from: sel.from, to: sel.to } : null;
  }

  const caretLine = view.state.doc.lineAt(sel.head).number - 1;
  const block = requestAtLine(blocks, caretLine);
  if (!block || !shouldLintJsonBody(block) || block.bodyStartLine == null) return null;
  if (tryFormatJsonText(block.body) == null) return null;

  const doc = view.state.doc;
  const from = bodyOffsetToDocPos(doc, block.bodyStartLine, block.body, 0);
  const to = bodyOffsetToDocPos(doc, block.bodyStartLine, block.body, block.body.length);
  return { from, to };
}

export function isJsonPath(path: string | null | undefined): boolean {
  return !!path && path.toLowerCase().endsWith('.json');
}
