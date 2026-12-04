import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import {
  indentConfig,
  insertNewlineKeepingIndent,
  normalizeIndentType,
  normalizeTabSize,
} from './indent';

function pressEnter(doc: string, pos: number, type: 'spaces' | 'tabs' = 'spaces', size = 4) {
  const state = EditorState.create({
    doc,
    selection: { anchor: pos },
    extensions: [indentConfig(type, size)],
  });
  let next = state;
  const handled = insertNewlineKeepingIndent({
    state,
    dispatch(tr) {
      next = tr.state;
    },
  });
  return {
    handled,
    doc: next.doc.toString(),
    cursor: next.selection.main.head,
  };
}

describe('indent settings', () => {
  it('defaults spaces to 4 and clamps the tab size', () => {
    expect(normalizeIndentType(undefined)).toBe('spaces');
    expect(normalizeIndentType('tabs')).toBe('tabs');
    expect(normalizeTabSize(undefined)).toBe(4);
    expect(normalizeTabSize(0)).toBe(1);
    expect(normalizeTabSize(12)).toBe(8);
  });
});

describe('insertNewlineKeepingIndent', () => {
  it('keeps the previous line indent instead of shifting by the language unit', () => {
    const line = '        return $logicalPath;';
    const result = pressEnter(line, line.length);
    expect(result.handled).toBe(true);
    expect(result.doc).toBe('        return $logicalPath;\n        ');
    expect(result.doc.split('\n')[1]).toBe('        ');
    expect(result.cursor).toBe(result.doc.length);
  });

  it('keeps a deeper indent when enter is pressed in the middle of a statement', () => {
    const doc = 'if (true) {\n            $storagePath = ltrim($logicalPath);\n}';
    const lineStart = doc.indexOf('$storagePath');
    const pos = doc.indexOf('ltrim');
    const result = pressEnter(doc, pos);
    const lines = result.doc.split('\n');
    expect(lines[1].startsWith('            ')).toBe(true);
    expect(lines[2].startsWith('            ltrim')).toBe(true);
    expect(lineStart).toBeGreaterThan(0);
  });

  it('opens an adjacent brace pair with one configured indent unit', () => {
    const doc = '    function foo() {}';
    const pos = doc.indexOf('{}') + 1;
    const result = pressEnter(doc, pos, 'spaces', 4);
    expect(result.doc).toBe('    function foo() {\n        \n    }');
    expect(result.cursor).toBe('    function foo() {\n        '.length);
  });

  it('uses a tab character when indentation is set to tabs', () => {
    const doc = '\treturn 1;';
    const result = pressEnter(doc, doc.length, 'tabs', 4);
    expect(result.doc).toBe('\treturn 1;\n\t');
  });
});
