import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, type StateCommand } from '@codemirror/state';

export type IndentType = 'spaces' | 'tabs';

const BRACE_PAIRS: Record<string, string> = {
  '{': '}',
  '[': ']',
  '(': ')',
};

export function normalizeIndentType(v: unknown): IndentType {
  return v === 'tabs' ? 'tabs' : 'spaces';
}

export function normalizeTabSize(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 4;
  return Math.min(8, Math.max(1, Math.floor(n)));
}

export function indentUnitString(type: IndentType, size: number): string {
  return type === 'tabs' ? '\t' : ' '.repeat(normalizeTabSize(size));
}

export function indentConfig(type: IndentType, size: number): Extension {
  const tabSize = normalizeTabSize(size);
  return [indentUnit.of(indentUnitString(type, tabSize)), EditorState.tabSize.of(tabSize)];
}

function leadingWhitespace(text: string): string {
  return /^\s*/.exec(text)?.[0] ?? '';
}

/**
 * Enter copies the current line's leading whitespace.
 * Between an adjacent bracket pair, the inner line gains one indent unit
 * and the closing bracket stays on the following line at the original indent.
 */
export const insertNewlineKeepingIndent: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const changes = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from);
    const indent = leadingWhitespace(line.text);
    const open = range.empty ? state.sliceDoc(Math.max(0, range.from - 1), range.from) : '';
    const close = range.empty ? state.sliceDoc(range.from, Math.min(state.doc.length, range.from + 1)) : '';
    if (range.empty && BRACE_PAIRS[open] === close) {
      const unit = state.facet(indentUnit);
      const inner = state.lineBreak + indent + unit;
      const insert = inner + state.lineBreak + indent;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + inner.length),
      };
    }
    const insert = state.lineBreak + indent;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(range.from + insert.length),
    };
  });
  dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};
