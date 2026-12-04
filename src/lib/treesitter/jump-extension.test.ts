import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { caretLocationAt } from './jump-extension';

describe('caretLocationAt', () => {
  it('uses the click offset when the caret is still at the start of the file', () => {
    const state = EditorState.create({
      doc: 'const first = 1;\nconst second = 2;\nexport function target() {}\n',
      selection: { anchor: 0 },
    });
    const line = state.doc.line(3);
    const click = line.from + 'export function '.length;
    expect(caretLocationAt('src/app.ts', state, click)).toEqual({
      path: 'src/app.ts',
      line: 3,
      column: 'export function '.length,
    });
    expect(state.selection.main.head).toBe(0);
  });
});
