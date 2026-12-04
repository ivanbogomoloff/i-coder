/**
 * @vitest-environment happy-dom
 */
import { history } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyFocusedEdit, isPlainEditField } from './native-edit';

const views: EditorView[] = [];

function makeView(doc: string): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [history()] }),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views) {
    view.destroy();
    view.dom.remove();
  }
  views.length = 0;
  document.body.replaceChildren();
});

describe('isPlainEditField', () => {
  it('treats inputs and chat contenteditable as browser fields', () => {
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const chat = document.createElement('div');
    chat.contentEditable = 'true';
    expect(isPlainEditField(input)).toBe(true);
    expect(isPlainEditField(area)).toBe(true);
    expect(isPlainEditField(chat)).toBe(true);
  });

  it('leaves the code editor document to CodeMirror', () => {
    const view = makeView('{}');
    expect(isPlainEditField(view.contentDOM)).toBe(false);
  });
});

describe('applyFocusedEdit', () => {
  it('undoes and redoes the focused editor', () => {
    const view = makeView('hi');
    view.dispatch({ changes: { from: 2, insert: '!' } });
    view.focus();
    applyFocusedEdit('undo');
    expect(view.state.doc.toString()).toBe('hi');
    applyFocusedEdit('redo');
    expect(view.state.doc.toString()).toBe('hi!');
  });

  it('undoes a search field inside the editor, not the document', () => {
    const view = makeView('doc');
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    const input = document.createElement('input');
    view.dom.appendChild(input);
    input.focus();
    document.execCommand = () => true;
    const exec = vi.spyOn(document, 'execCommand').mockReturnValue(true);
    applyFocusedEdit('undo');
    expect(exec).toHaveBeenCalledWith('undo');
    expect(view.state.doc.toString()).toBe('xdoc');
    exec.mockRestore();
  });
});
