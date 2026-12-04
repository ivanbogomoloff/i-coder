import { writable } from 'svelte/store';

export type EditorReveal = {
  path: string;
  line: number;
  /** Inclusive end line. Equal to `line` when only the caret should move. */
  endLine: number;
  /** 0-based column on `line`. Omit to place the caret at the start of the line. */
  column?: number;
  /** 0-based exclusive column on `endLine`. */
  endColumn?: number;
  /** When set, an editor that already shows this line keeps its scroll offset. */
  preserveVisible?: boolean;
  token: number;
};

export type RevealLineOptions = {
  preserveVisible?: boolean;
};

let token = 0;

/** One-shot request for an open editor to place the caret on a line. */
export const editorReveal = writable<EditorReveal | null>(null);

export function revealEditorLine(
  path: string,
  line: number,
  endLine?: number,
  column?: number,
  endColumn?: number,
  options?: RevealLineOptions,
) {
  if (!path || !Number.isFinite(line) || line < 1) return;
  const start = Math.floor(line);
  const end =
    endLine != null && Number.isFinite(endLine) && endLine >= 1
      ? Math.floor(endLine)
      : start;
  const startColumn = column != null && Number.isFinite(column) ? Math.max(0, Math.floor(column)) : undefined;
  const exclusive =
    endColumn != null && Number.isFinite(endColumn) ? Math.max(0, Math.floor(endColumn)) : undefined;
  editorReveal.set({
    path,
    line: Math.min(start, end),
    endLine: Math.max(start, end),
    column: startColumn,
    endColumn: exclusive,
    ...(options?.preserveVisible ? { preserveVisible: true } : {}),
    token: ++token,
  });
}

/** Set the reveal first, then open the tab, so the editor sees it on mount. */
export function openFileAtLine(
  path: string,
  onOpen: (path: string) => void,
  startLine?: number,
  endLine?: number,
) {
  if (startLine != null && Number.isFinite(startLine) && startLine >= 1) {
    revealEditorLine(path, startLine, endLine);
  }
  onOpen(path);
}
