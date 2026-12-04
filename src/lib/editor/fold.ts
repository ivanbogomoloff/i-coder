import { foldNodeProp, foldService, syntaxTree } from '@codemirror/language';
import type { EditorState, Extension } from '@codemirror/state';

function syntaxHasFold(state: EditorState, lineStart: number, lineEnd: number): boolean {
  const tree = syntaxTree(state);
  if (tree.length < lineEnd) return false;
  let node = tree.resolveInner(lineEnd, 1);
  while (node) {
    if (node.to > lineEnd && node.from <= lineEnd) {
      const prop = node.type.prop(foldNodeProp);
      const value = prop?.(node, state);
      if (value && value.from <= lineEnd && value.from >= lineStart && value.to > lineEnd) return true;
    }
    node = node.parent;
  }
  return false;
}

function indentOf(text: string): number {
  let i = 0;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
  return i;
}

/** Fold the following deeper-indented region when the language grammar has no fold. */
function indentFold(state: EditorState, lineStart: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(lineStart);
  if (!line.text.trim()) return null;
  const base = indentOf(line.text);
  let end = -1;
  for (let n = line.number + 1; n <= state.doc.lines; n += 1) {
    const next = state.doc.line(n);
    if (!next.text.trim()) continue;
    if (indentOf(next.text) <= base) break;
    end = next.to;
  }
  if (end < 0) return null;
  return { from: line.to, to: end };
}

export function indentFoldService(): Extension {
  return foldService.of((state, lineStart, lineEnd) => {
    if (syntaxHasFold(state, lineStart, lineEnd)) return null;
    return indentFold(state, lineStart);
  });
}
