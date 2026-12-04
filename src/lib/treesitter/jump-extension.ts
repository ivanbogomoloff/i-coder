import { EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { get } from 'svelte/store';
import { noteCaret, type JumpLocation } from '../editor/jump-history';
import { frameworkHoverRange } from '../php/navigate';
import { tryFrameworkJump } from '../php/jump';
import { frameworkPrefs } from '../php/prefs';
import type { ToastHandler } from '../toast';
import { findReferences, goToDefinition } from '../lsp/definition';
import { editDocument, openDocument } from './service';
import type { TextEdit } from './types';

const WORD = /[\p{L}\p{N}_$]/u;

const setJumpTarget = StateEffect.define<{ from: number; to: number } | null>();
const jumpMark = Decoration.mark({ class: 'cm-tree-jumpable' });

function jumpDecorations(range: { from: number; to: number } | null): DecorationSet {
  if (!range || range.from >= range.to) return Decoration.none;
  return Decoration.set([jumpMark.range(range.from, range.to)]);
}

const jumpTarget = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setJumpTarget)) return jumpDecorations(effect.value);
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function wordRangeAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  const text = line.text;
  let col = pos - line.from;
  if (col > 0 && (col >= text.length || !WORD.test(text[col] ?? '')) && WORD.test(text[col - 1] ?? '')) {
    col -= 1;
  }
  if (!WORD.test(text[col] ?? '')) return null;
  let start = col;
  let end = col + 1;
  while (start > 0 && WORD.test(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && WORD.test(text[end] ?? '')) end += 1;
  if (start === end) return null;
  return { from: line.from + start, to: line.from + end };
}

/** Index inside the word under the cursor. A click on the word's edge often lands just after it. */
export function jumpIndexAt(state: EditorState, pos: number): number | null {
  return wordRangeAt(state, pos)?.from ?? null;
}

/** Line and column of a click or key position. A fresh file still has its caret at offset 0. */
export function caretLocationAt(path: string, state: EditorState, pos: number): JumpLocation {
  const bounded = Math.min(Math.max(0, pos), state.doc.length);
  const line = state.doc.lineAt(bounded);
  return { path, line: line.number, column: bounded - line.from };
}

function rememberCaret(path: string, view: EditorView, pos: number): JumpLocation {
  const loc = caretLocationAt(path, view.state, pos);
  noteCaret(loc);
  return loc;
}

function frameworkRangeAt(state: EditorState, pos: number, path: string): { from: number; to: number } | null {
  const line = state.doc.lineAt(pos);
  return frameworkHoverRange(line.text, line.from, pos - line.from, path, get(frameworkPrefs));
}

function hoverRangeAt(state: EditorState, pos: number, path: string): { from: number; to: number } | null {
  return frameworkRangeAt(state, pos, path) ?? wordRangeAt(state, pos);
}

function jumpAt(path: string, view: EditorView, pos: number, onToast: () => ToastHandler | undefined) {
  const from = rememberCaret(path, view, pos);
  const doc = view.state.doc.toString();
  void (async () => {
    try {
      if (await tryFrameworkJump(path, doc, pos, from)) return;
    } catch {
      // A failed framework lookup still falls through to the ordinary definition jump.
    }
    const index = jumpIndexAt(view.state, pos);
    if (index == null) {
      onToast()?.('Определение не найдено');
      return;
    }
    await goToDefinition(path, view, index, index, onToast(), from);
  })();
}

function jumpModifier(event: MouseEvent | KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

export function treeSitterExtension(path: string, onToast: () => ToastHandler | undefined): Extension {
  let modDown = false;
  let hover: { from: number; to: number } | null = null;
  let jumpedAt = 0;

  const showHover = (view: EditorView, pos: number | null) => {
    if (!modDown || pos == null) {
      if (!hover) return;
      hover = null;
      view.dispatch({ effects: setJumpTarget.of(null) });
      return;
    }
    const range = hoverRangeAt(view.state, pos, path);
    if (!range) {
      if (!hover) return;
      hover = null;
      view.dispatch({ effects: setJumpTarget.of(null) });
      return;
    }
    if (hover && hover.from === range.from && hover.to === range.to) return;
    hover = range;
    view.dispatch({ effects: setJumpTarget.of(range) });
  };

  return [
    jumpTarget,
    EditorView.theme({
      '.cm-tree-jumpable': {
        textDecoration: 'underline',
        cursor: 'pointer',
      },
    }),
    keymap.of([
      {
        key: 'F12',
        run: (view) => {
          jumpAt(path, view, view.state.selection.main.head, onToast);
          return true;
        },
      },
      {
        key: 'Mod-b',
        run: (view) => {
          jumpAt(path, view, view.state.selection.main.head, onToast);
          return true;
        },
      },
      {
        key: 'Shift-F12',
        run: (view) => {
          const head = view.state.selection.main.head;
          const index = jumpIndexAt(view.state, head);
          if (index == null) return true;
          const from = rememberCaret(path, view, head);
          void findReferences(path, view, index, onToast(), from);
          return true;
        },
      },
    ]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!jumpModifier(event) || event.button !== 0 || event.altKey) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos == null || hoverRangeAt(view.state, pos, path) == null) return false;
        event.preventDefault();
        jumpedAt = Date.now();
        jumpAt(path, view, pos, onToast);
        return true;
      },
      contextmenu(event, view) {
        if (!jumpModifier(event)) return false;
        event.preventDefault();
        const already = Date.now() - jumpedAt < 500;
        jumpedAt = 0;
        if (!already) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos != null && hoverRangeAt(view.state, pos, path) != null) jumpAt(path, view, pos, onToast);
        }
        return true;
      },
      mousemove(event, view) {
        modDown = jumpModifier(event);
        if (!modDown) {
          showHover(view, null);
          return false;
        }
        showHover(view, view.posAtCoords({ x: event.clientX, y: event.clientY }));
        return false;
      },
      keydown(event, view) {
        if (event.key !== 'Control' && event.key !== 'Meta') return false;
        modDown = true;
        showHover(view, view.state.selection.main.head);
        return false;
      },
      keyup(event, view) {
        if (event.key !== 'Control' && event.key !== 'Meta') return false;
        modDown = event.ctrlKey || event.metaKey;
        if (!modDown) showHover(view, null);
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      const edits: TextEdit[] = [];
      update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        edits.push({ from: fromA, to: toA, insert: inserted.toString() });
      });
      editDocument(path, update.state.doc.toString(), edits);
    }),
  ];
}

export function syncTreeSitterDocument(path: string, content: string) {
  openDocument(path, content);
}
