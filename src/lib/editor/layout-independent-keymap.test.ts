/**
 * @vitest-environment happy-dom
 */
import { history, historyKeymap } from '@codemirror/commands';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { layoutIndependentKeymap } from './layout-independent-keymap';

const views: EditorView[] = [];

function makeView(doc: string, extra: Extension[] = []): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [history(), layoutIndependentKeymap(), keymap.of([...historyKeymap, ...extra])],
    }),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views) {
    view.dom.remove();
    view.destroy();
  }
  views.length = 0;
});

function press(view: EditorView, init: KeyboardEventInit) {
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

describe('layoutIndependentKeymap', () => {
  it('saves on Ctrl+S when the Russian layout types ы', () => {
    let saved = 0;
    const view = makeView('hello', [
      {
        key: 'Mod-s',
        run: () => {
          saved += 1;
          return true;
        },
      },
    ]);
    view.focus();
    press(view, { key: 'ы', code: 'KeyS', ctrlKey: true });
    expect(saved).toBe(1);
  });

  it('undoes on Ctrl+Z when the Russian layout types я', () => {
    const view = makeView('hello');
    view.focus();
    view.dispatch({ changes: { from: 5, insert: '!' } });
    expect(view.state.doc.toString()).toBe('hello!');
    press(view, { key: 'я', code: 'KeyZ', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('hello');
  });

  it('still undoes on a Latin layout', () => {
    const view = makeView('hello');
    view.focus();
    view.dispatch({ changes: { from: 5, insert: '!' } });
    press(view, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('hello');
  });

  it('does not treat a plain letter as a shortcut', () => {
    let saved = 0;
    const view = makeView('hello', [
      {
        key: 'Mod-s',
        run: () => {
          saved += 1;
          return true;
        },
      },
    ]);
    view.focus();
    press(view, { key: 'ы', code: 'KeyS' });
    expect(saved).toBe(0);
  });
});
