/**
 * @vitest-environment happy-dom
 */
import { deleteCharBackward } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { drawSelection, EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { multiCaret } from './multi-caret';

function makeView(doc = 'alpha\nbeta\n'): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [drawSelection(), multiCaret],
    }),
  });
}

describe('multiCaret', () => {
  it('ignores Ctrl and Meta when deciding to add a caret', () => {
    const view = makeView();
    const [addsRange] = view.state.facet(EditorView.clickAddsSelectionRange);
    expect(addsRange(new MouseEvent('mousedown', { altKey: true }))).toBe(true);
    expect(addsRange(new MouseEvent('mousedown', { ctrlKey: true }))).toBe(false);
    expect(addsRange(new MouseEvent('mousedown', { metaKey: true }))).toBe(false);
    expect(addsRange(new MouseEvent('mousedown'))).toBe(false);
    view.destroy();
  });

  it('types and deletes at every caret', () => {
    const view = makeView();
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(0),
        EditorSelection.cursor(view.state.doc.line(2).from),
      ]),
    });
    view.dispatch(view.state.replaceSelection('Q'));
    expect(view.state.doc.toString()).toBe('Qalpha\nQbeta\n');
    expect(view.state.selection.ranges).toHaveLength(2);

    expect(deleteCharBackward(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('alpha\nbeta\n');
    expect(view.state.selection.ranges).toHaveLength(2);
    view.destroy();
  });
});
