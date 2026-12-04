import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { json } from '@codemirror/lang-json';
import { codeFolding, foldGutter, foldable } from '@codemirror/language';
import {
  countResponseMatches,
  decorationsForQuery,
  firstResponseMatch,
} from './response-search';
import { indentFoldService } from '../editor/fold';

describe('response search highlights', () => {
  it('counts matches and exposes first hit', () => {
    const doc = '{\n  "token": "abc",\n  "token2": 1\n}';
    const state = EditorState.create({ doc });
    expect(countResponseMatches(state.doc, 'token')).toBe(2);
    expect(firstResponseMatch(state.doc, 'token')?.from).toBe(5);
  });

  it('builds decorations without the search panel', () => {
    expect(decorationsForQuery('{"hello":"world","hello2":1}', 'hello')).toBe(2);
    expect(decorationsForQuery('{"hello":"world"}', '')).toBe(0);
  });
});

describe('response json folding', () => {
  it('reports foldable ranges for pretty JSON', () => {
    const doc = JSON.stringify({ a: { b: 1 }, c: [1, 2, 3] }, null, 2);
    const state = EditorState.create({
      doc,
      extensions: [json(), codeFolding(), foldGutter(), indentFoldService()],
    });
    const line1 = state.doc.line(1);
    expect(foldable(state, line1.from, line1.to)).not.toBeNull();
  });
});
