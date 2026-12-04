import type { EditorView } from '@codemirror/view';

/**
 * Join lines like a classic editor join (Ctrl+Shift+J):
 * - multi-line selection → only the selected span is joined with a single space;
 * - caret or a selection inside one line → current line joined with the next.
 */
export function joinLinesCommand(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const doc = view.state.doc;

  if (sel.from !== sel.to) {
    const startLine = doc.lineAt(sel.from);
    let endLine = doc.lineAt(sel.to);
    let endPos = sel.to;
    // Selection ending at the start of a line does not include that line.
    if (sel.to > sel.from && endLine.from === sel.to && endLine.number > 1) {
      endLine = doc.line(endLine.number - 1);
      endPos = endLine.to;
    }
    if (endLine.number < startLine.number) return false;
    if (endLine.number === startLine.number) {
      return joinCurrentWithNext(view, startLine.number);
    }

    const joined = joinSelectedLines(doc.sliceString(sel.from, endPos));
    view.dispatch({
      changes: { from: sel.from, to: endPos, insert: joined },
      selection: { anchor: sel.from + joined.length },
    });
    return true;
  }

  const line = doc.lineAt(sel.head);
  return joinCurrentWithNext(view, line.number);
}

/** Join a selected span. The first fragment keeps its leading whitespace. */
function joinSelectedLines(text: string): string {
  const parts: string[] = [];
  for (const [i, line] of text.split('\n').entries()) {
    const piece = i === 0 ? line.replace(/\s+$/, '') : line.trim();
    if (!piece) continue;
    parts.push(piece);
  }
  return parts.join(' ');
}

function joinCurrentWithNext(view: EditorView, lineNumber: number): boolean {
  const doc = view.state.doc;
  if (lineNumber >= doc.lines) return false;
  const line = doc.line(lineNumber);
  const next = doc.line(lineNumber + 1);
  const left = line.text.replace(/\s+$/, '');
  const right = next.text.replace(/^\s+/, '');
  const joined = right.length ? `${left} ${right}` : left;
  const caret = left.length + (right.length ? 1 : 0);
  view.dispatch({
    changes: { from: line.from, to: next.to, insert: joined },
    selection: { anchor: line.from + caret },
  });
  return true;
}
