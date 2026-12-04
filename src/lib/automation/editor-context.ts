import type { EditorView } from '@codemirror/view';
import { getActiveEditorView } from '../editor/active-view';
import { findEnclosing } from '../treesitter/service';
import { normalizeAutomationPath } from './files';

export type AutomationEditorContext = {
  currentSelectionText: string;
  currentCaretLineText: string;
  currentClass: string;
  currentMethod: string;
  /** Document offset of the caret (for Tree-sitter); -1 if unknown. */
  caretIndex: number;
};

export const EMPTY_EDITOR_CONTEXT: AutomationEditorContext = {
  currentSelectionText: '',
  currentCaretLineText: '',
  currentClass: '',
  currentMethod: '',
  caretIndex: -1,
};

/** Snapshot selection + caret line from an EditorView (no Tree-sitter yet). */
export function snapshotEditorView(view: EditorView): AutomationEditorContext {
  const { from, to, head } = view.state.selection.main;
  const selectionText = from === to ? '' : view.state.doc.sliceString(from, to);
  const line = view.state.doc.lineAt(head);
  return {
    currentSelectionText: selectionText,
    currentCaretLineText: line.text,
    currentClass: '',
    currentMethod: '',
    caretIndex: head,
  };
}

/**
 * Build editor context for a workspace file path.
 * Uses the registered view when it matches `filePath`; otherwise empty.
 * Fills class/method via Tree-sitter when possible.
 */
export async function buildEditorContext(filePath: string): Promise<AutomationEditorContext> {
  const path = normalizeAutomationPath(filePath);
  if (!path) return { ...EMPTY_EDITOR_CONTEXT };

  const active = getActiveEditorView();
  if (!active || normalizeAutomationPath(active.path) !== path || !active.view) {
    return { ...EMPTY_EDITOR_CONTEXT };
  }

  const base = snapshotEditorView(active.view);
  if (base.caretIndex < 0) return base;

  try {
    const enclosing = await findEnclosing(path, base.caretIndex);
    return {
      ...base,
      currentClass: enclosing?.className ?? '',
      currentMethod: enclosing?.methodName ?? '',
    };
  } catch {
    return base;
  }
}
