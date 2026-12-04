import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { GIT_DIFF_CONFIG, gitGutterMarks, type GitGutterMark } from './git-gutter';

function doc(lines: string[]): Text {
  return Text.of(lines);
}

function marks(before: string[], after: string[], from: number, to: number): { line: number; kind: GitGutterMark['kind'] }[] {
  const original = doc(before);
  const current = doc(after);
  const chunks = Chunk.build(original, current, GIT_DIFF_CONFIG);
  return gitGutterMarks(current, chunks, from, to).map((mark) => ({
    line: current.lineAt(mark.from).number,
    kind: mark.kind,
  }));
}

describe('gitGutterMarks', () => {
  const before = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];

  it('marks only the changed lines inside the viewport', () => {
    const after = ['alpha', 'BRAVO', 'charlie', 'delta', 'echo', 'foxtrot'];
    const current = doc(after);
    const bravo = current.line(2);
    const foxtrot = current.line(6);
    expect(marks(before, after, bravo.from, bravo.to)).toEqual([{ line: 2, kind: 'added' }]);
    expect(marks(before, after, foxtrot.from, current.length)).toEqual([{ line: 6, kind: 'added' }]);
    expect(marks(before, after, current.line(3).from, current.line(4).to)).toEqual([]);
  });

  it('marks a replaced line green and does not add a red mark on it', () => {
    expect(marks(before, ['alpha', 'BRAVO', 'charlie', 'delta', 'echo'], 0, 1000)).toEqual([
      { line: 2, kind: 'added' },
    ]);
  });

  it('puts a red mark on the line after a pure deletion', () => {
    expect(marks(before, ['alpha', 'charlie', 'delta', 'echo'], 0, 1000)).toEqual([
      { line: 2, kind: 'deleted' },
    ]);
  });

  it('puts a red mark on the last line when the deletion is at the end', () => {
    expect(marks(before, ['alpha', 'bravo', 'charlie'], 0, 1000)).toEqual([{ line: 3, kind: 'deleted' }]);
  });

  it('hides a deletion that sits outside the viewport', () => {
    const after = ['alpha', 'charlie', 'delta', 'echo'];
    const current = doc(after);
    expect(marks(before, after, 0, current.line(1).to)).toEqual([]);
    expect(marks(before, after, current.line(2).from, current.length)).toEqual([{ line: 2, kind: 'deleted' }]);
  });

  it('marks every line of a new file and nothing when the text matches', () => {
    expect(marks([''], ['one', 'two'], 0, 1000)).toEqual([
      { line: 1, kind: 'added' },
      { line: 2, kind: 'added' },
    ]);
    expect(marks(before, before, 0, 1000)).toEqual([]);
  });
});
