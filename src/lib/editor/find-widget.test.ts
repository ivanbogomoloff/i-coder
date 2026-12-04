/**
 * @vitest-environment happy-dom
 */
import { closeSearchPanel, getSearchQuery, openSearchPanel } from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeConflictExtension } from '../merge/conflict-extension';
import { findWidget } from './find-widget';

const views: EditorView[] = [];

function makeView(doc: string, anchor = 0, head = anchor, extra: Extension[] = []): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [findWidget(), ...extra],
    }),
  });
  views.push(view);
  return view;
}

function searchField(view: EditorView): HTMLInputElement {
  openSearchPanel(view);
  const input = view.dom.querySelector<HTMLInputElement>('.cm-find [main-field]');
  if (!input) throw new Error('search field missing');
  return input;
}

function typeSearch(input: HTMLInputElement, value: string, caret = value.length) {
  input.focus();
  input.value = value;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new Event('input', { bubbles: false }));
}

afterEach(() => {
  for (const view of views) {
    view.dom.remove();
    view.destroy();
  }
  views.length = 0;
});

describe('findWidget', () => {
  it('selects a match at the end of the document without a bubbling input', () => {
    const tail = 'unique-tail-zz';
    const doc = `${'x\n'.repeat(90)}${tail}`;
    const view = makeView(doc, 0);
    typeSearch(searchField(view), tail);
    const at = doc.indexOf(tail);
    expect(view.state.selection.main.from).toBe(at);
    expect(view.state.selection.main.to).toBe(at + tail.length);
    expect(getSearchQuery(view.state).search).toBe(tail);
    expect(view.dom.querySelector('.cm-find-count')?.textContent).toBe('1 из 1');
  });

  it('keeps the same hit when the query grows', () => {
    const doc = 'alpha beta\nbeta tail';
    const view = makeView(doc, 0);
    const input = searchField(view);
    typeSearch(input, 'be');
    const at = doc.indexOf('beta');
    expect(view.state.selection.main.from).toBe(at);
    expect(view.dom.querySelector('.cm-find-count')?.textContent).toBe('1 из 2');
    typeSearch(input, 'bet');
    expect(view.state.selection.main.from).toBe(at);
    expect(view.state.selection.main.to).toBe(at + 'bet'.length);
  });

  it('does not move the cursor for an empty query', () => {
    const doc = 'alpha beta';
    const anchor = doc.indexOf('beta');
    const view = makeView(doc, anchor);
    typeSearch(searchField(view), '');
    expect(view.state.selection.main.from).toBe(anchor);
    expect(view.state.selection.main.to).toBe(anchor);
    expect(view.dom.querySelector('.cm-find-count')?.textContent).toBe('');
  });

  it('selects the first match when the cursor sits between two hits', () => {
    const doc = 'alpha\nzzzz\nalpha';
    const view = makeView(doc, doc.indexOf('zzzz'));
    typeSearch(searchField(view), 'alpha');
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe('alpha'.length);
    expect(view.dom.querySelector('.cm-find-count')?.textContent).toBe('1 из 2');
  });

  it('selects the first match on the frame after ctrl+v', async () => {
    const doc = 'alpha\nzzzz\nalpha';
    const view = makeView(doc, doc.indexOf('zzzz'));
    const input = searchField(view);
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true }),
    );
    input.value = 'alpha';
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe('alpha'.length);
  });

  it('keeps the caret in the search field', () => {
    const view = makeView('alpha beta', 0);
    const input = searchField(view);
    typeSearch(input, 'beta', 2);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(2);
  });

  it('keeps the panel when ctrl+f adopts another selection in a conflict', async () => {
    const doc = ['top', '<<<<<<< HEAD', 'mine', '=======', 'theirs', '>>>>>>> feature', 'end'].join('\n');
    const view = makeView(doc, 0, 0, [mergeConflictExtension(() => {})]);
    const input = searchField(view);
    typeSearch(input, 'mine');
    const at = doc.indexOf('theirs');
    view.dispatch({ selection: { anchor: at, head: at + 'theirs'.length } });
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    try {
      outside.focus();
      expect(document.activeElement).not.toBe(input);

      openSearchPanel(view);
      expect(view.dom.querySelector('.cm-find')?.isConnected).toBe(true);
      expect(getSearchQuery(view.state).search).toBe('theirs');
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(view.dom.querySelector('.cm-find')?.isConnected).toBe(true);

      closeSearchPanel(view);
      expect(view.dom.querySelector('.cm-find')).toBeNull();
      openSearchPanel(view);
      expect(view.dom.querySelector('.cm-find [main-field]')).toBeInstanceOf(HTMLInputElement);
    } finally {
      outside.remove();
    }
  });

  it('ignores the replace field', () => {
    const doc = 'alpha beta';
    const view = makeView(doc, 0);
    const input = searchField(view);
    typeSearch(input, 'beta');
    const at = doc.indexOf('beta');
    const replace = view.dom.querySelector<HTMLInputElement>('.cm-find-replace input');
    if (!replace) throw new Error('replace field missing');
    replace.value = 'nope';
    replace.dispatchEvent(new Event('input', { bubbles: false }));
    expect(view.state.selection.main.from).toBe(at);
  });
});
