import type { EditorView } from '@codemirror/view';

export type ActiveEditorEntry = {
  path: string;
  view: EditorView;
};

let active: ActiveEditorEntry | null = null;

/** Register the focused/mounted code editor (CodeEditor). */
export function setActiveEditorView(path: string, view: EditorView): void {
  if (!path || !view) return;
  active = { path, view };
}

/** Clear when the view is destroyed or another path takes focus. */
export function clearActiveEditorView(view?: EditorView): void {
  if (!active) return;
  if (view && active.view !== view) return;
  active = null;
}

export function getActiveEditorView(): ActiveEditorEntry | null {
  return active;
}
