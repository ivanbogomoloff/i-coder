/**
 * @vitest-environment happy-dom
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { joinLinesCommand } from './join-lines';

function makeView(doc: string, anchor = 0, head = anchor): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
    }),
  });
}

describe('joinLinesCommand', () => {
  it('joins a multi-line selection with spaces', () => {
    const doc = 'one\ntwo\nthree\nfour';
    const view = makeView(doc, 0, doc.indexOf('three') + 'three'.length);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('one two three\nfour');
    view.destroy();
  });

  it('keeps the indent and tail outside the selection', () => {
    const doc = '  alpha\n  beta tail';
    const from = doc.indexOf('alpha');
    const to = doc.indexOf('beta') + 'beta'.length;
    const view = makeView(doc, from, to);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('  alpha beta tail');
    expect(view.state.selection.main.head).toBe('  alpha beta'.length);
    view.destroy();
  });

  it('keeps leading whitespace of the first selected line and strips the next indent', () => {
    const doc = '    foo\n    bar\nbaz';
    const to = doc.indexOf('bar') + 'bar'.length;
    const view = makeView(doc, 0, to);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('    foo bar\nbaz');
    view.destroy();
  });

  it('does not add a space for an empty line inside the selection', () => {
    const doc = 'a\n\nb\nc';
    const to = doc.indexOf('b') + 1;
    const view = makeView(doc, 0, to);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('a b\nc');
    view.destroy();
  });

  it('joins the current line with the next at the caret', () => {
    const view = makeView('hello  \n  world\nrest', 2);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('hello world\nrest');
    expect(view.state.selection.main.head).toBe('hello '.length);
    view.destroy();
  });

  it('removes a blank next line without adding a space', () => {
    const view = makeView('hello\n\nworld', 0);
    expect(joinLinesCommand(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('hello\nworld');
    view.destroy();
  });

  it('returns false on the last line', () => {
    const view = makeView('only', 2);
    expect(joinLinesCommand(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('only');
    view.destroy();
  });
});
