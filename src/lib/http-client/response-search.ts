import { SearchCursor } from '@codemirror/search';
import { EditorState, StateEffect, StateField, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

/** Set the highlight query for the response editor (panel-independent). */
export const setResponseSearch = StateEffect.define<string>();

const matchMark = Decoration.mark({ class: 'cm-http-search-match' });
const selectedMark = Decoration.mark({ class: 'cm-http-search-match cm-http-search-match-current' });

function buildDecorations(doc: Text, query: string, selectedFrom = -1): DecorationSet {
  if (!query) return Decoration.none;
  const marks = [];
  const cursor = new SearchCursor(doc, query, 0, doc.length);
  while (!cursor.next().done) {
    const { from, to } = cursor.value;
    marks.push((from === selectedFrom ? selectedMark : matchMark).range(from, to));
  }
  return Decoration.set(marks, true);
}

type SearchState = { query: string; selectedFrom: number; decorations: DecorationSet };

const responseSearchField = StateField.define<SearchState>({
  create() {
    return { query: '', selectedFrom: -1, decorations: Decoration.none };
  },
  update(value, tr) {
    let query = value.query;
    let selectedFrom = value.selectedFrom;
    let rebuild = tr.docChanged;

    for (const e of tr.effects) {
      if (e.is(setResponseSearch)) {
        query = e.value;
        selectedFrom = -1;
        rebuild = true;
      }
    }

    if (!rebuild) {
      return {
        query,
        selectedFrom,
        decorations: value.decorations.map(tr.changes),
      };
    }

    if (query) {
      const cursor = new SearchCursor(tr.state.doc, query, 0, tr.state.doc.length);
      if (!cursor.next().done) selectedFrom = cursor.value.from;
      else selectedFrom = -1;
    } else {
      selectedFrom = -1;
    }

    return {
      query,
      selectedFrom,
      decorations: buildDecorations(tr.state.doc, query, selectedFrom),
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

export function responseSearchExtension(): Extension {
  return [
    responseSearchField,
    EditorView.baseTheme({
      '.cm-http-search-match': {
        backgroundColor: 'rgba(250, 204, 21, 0.45)',
      },
      '.cm-http-search-match-current': {
        backgroundColor: 'rgba(249, 115, 22, 0.55)',
      },
    }),
  ];
}

export function countResponseMatches(doc: Text, query: string): number {
  if (!query) return 0;
  const cursor = new SearchCursor(doc, query, 0, doc.length);
  let n = 0;
  while (!cursor.next().done) n += 1;
  return n;
}

export function firstResponseMatch(doc: Text, query: string): { from: number; to: number } | null {
  if (!query) return null;
  const cursor = new SearchCursor(doc, query, 0, doc.length);
  if (cursor.next().done) return null;
  return cursor.value;
}

/** How many highlight marks a query produces (for tests). */
export function decorationsForQuery(doc: string, query: string): number {
  let state = EditorState.create({
    doc,
    extensions: [responseSearchExtension()],
  });
  state = state.update({ effects: setResponseSearch.of(query) }).state;
  const field = state.field(responseSearchField);
  let n = 0;
  field.decorations.between(0, state.doc.length, () => {
    n += 1;
  });
  return n;
}
