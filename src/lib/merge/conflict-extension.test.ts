import { EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { parseConflicts } from '../git/merge/conflict-parse';
import {
  applyConflictAction,
  conflictNavInfo,
  gotoConflict,
  mergeConflictExtension,
  type ConflictRange,
} from './conflict-extension';

const TEXT = [
  'top',
  '<<<<<<< HEAD',
  'mine',
  '=======',
  'theirs',
  '>>>>>>> feature',
  'middle',
  '<<<<<<< HEAD',
  'mine 2',
  '=======',
  'theirs 2',
  '>>>>>>> feature',
  'end',
].join('\n');

/** Минимальный view без DOM: state и dispatch, которые применяют транзакции к EditorState. */
function fakeView(doc: string, extensions: Extension[] = []) {
  const view = {
    state: EditorState.create({ doc, extensions }),
    dispatch(spec: Parameters<EditorState['update']>[0] | Parameters<EditorState['update']>[0][]) {
      const list = Array.isArray(spec) ? spec : [spec];
      view.state = view.state.update(...list).state;
    },
    focus() {},
  };
  return view as unknown as EditorView & { state: EditorState };
}

function blocksOf(view: { state: EditorState }): ConflictRange[] {
  const doc = view.state.doc.toString();
  return parseConflicts(doc).map((block) => ({
    ...block,
    from: view.state.doc.line(block.startLine).from,
    to: view.state.doc.line(block.endLine).to,
  }));
}

describe('conflictNavInfo', () => {
  it('is zero for a document without conflicts', () => {
    const state = EditorState.create({ doc: 'plain', extensions: mergeConflictExtension(() => {}) });
    expect(conflictNavInfo(state)).toEqual({ total: 0, index: 0 });
  });

  it('counts blocks and tracks the block under the caret', () => {
    const view = fakeView(TEXT, mergeConflictExtension(() => {}));
    expect(conflictNavInfo(view.state)).toEqual({ total: 2, index: 1 });

    const second = blocksOf(view)[1];
    view.dispatch({ selection: { anchor: second.from + 2 } });
    expect(conflictNavInfo(view.state)).toEqual({ total: 2, index: 2 });
  });
});

describe('applyConflictAction', () => {
  it('accept current rewrites only the chosen block', () => {
    const view = fakeView(TEXT, mergeConflictExtension(() => {}));
    applyConflictAction(view, blocksOf(view)[0], 'current');
    expect(view.state.doc.toString()).toBe(
      ['top', 'mine', 'middle', '<<<<<<< HEAD', 'mine 2', '=======', 'theirs 2', '>>>>>>> feature', 'end'].join('\n'),
    );
    expect(conflictNavInfo(view.state).total).toBe(1);
  });

  it('accept incoming and both', () => {
    const incoming = fakeView(TEXT, mergeConflictExtension(() => {}));
    applyConflictAction(incoming, blocksOf(incoming)[1], 'incoming');
    expect(incoming.state.doc.toString()).toContain('middle\ntheirs 2\nend');

    const both = fakeView(TEXT, mergeConflictExtension(() => {}));
    applyConflictAction(both, blocksOf(both)[0], 'both');
    expect(both.state.doc.toString()).toContain('top\nmine\ntheirs\nmiddle\n');
  });

  it('accepting an empty side removes the block without a blank line', () => {
    const text = ['a', '<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> feature', 'b'].join('\n');
    const view = fakeView(text, mergeConflictExtension(() => {}));
    applyConflictAction(view, blocksOf(view)[0], 'current');
    expect(view.state.doc.toString()).toBe('a\nb');
  });

  it('manual keeps text and leaves markers for the user to fix', () => {
    const view = fakeView(TEXT, mergeConflictExtension(() => {}));
    applyConflictAction(view, blocksOf(view)[0], 'manual');
    expect(view.state.doc.toString()).toBe(TEXT);
    expect(conflictNavInfo(view.state).total).toBe(2);
  });
});

describe('gotoConflict', () => {
  it('walks forward and wraps around', () => {
    const view = fakeView(TEXT, mergeConflictExtension(() => {}));
    const [first, second] = blocksOf(view);

    gotoConflict(view, 'next');
    expect(view.state.selection.main.head).toBe(first.from);

    gotoConflict(view, 'next');
    expect(view.state.selection.main.head).toBe(second.from);

    gotoConflict(view, 'next');
    expect(view.state.selection.main.head).toBe(first.from);
  });

  it('walks backward from the first block to the last', () => {
    const view = fakeView(TEXT, mergeConflictExtension(() => {}));
    const [, second] = blocksOf(view);
    gotoConflict(view, 'prev');
    expect(view.state.selection.main.head).toBe(second.from);
  });

  it('returns false when there is nothing to visit', () => {
    const view = fakeView('no markers', mergeConflictExtension(() => {}));
    expect(gotoConflict(view, 'next')).toBe(false);
  });
});
