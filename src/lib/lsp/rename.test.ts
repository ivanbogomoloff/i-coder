import { describe, expect, it } from 'vitest';
import { applyLspTextEdits, editsInside, identifierEdit, offsetAt, parseWorkspaceEdit, type LspTextEdit } from './rename';

function edit(startLine: number, startChar: number, endLine: number, endChar: number, newText: string): LspTextEdit {
  return {
    range: {
      start: { line: startLine, character: startChar },
      end: { line: endLine, character: endChar },
    },
    newText,
  };
}

describe('offsetAt', () => {
  it('counts a column after a non-ascii character and skips CRLF', () => {
    const text = 'й value\r\nvalue';
    expect(offsetAt(text, { line: 0, character: 0 })).toBe(0);
    expect(offsetAt(text, { line: 0, character: 2 })).toBe(2);
    expect(text[offsetAt(text, { line: 0, character: 2 })]).toBe('v');
    expect(offsetAt(text, { line: 1, character: 0 })).toBe(text.lastIndexOf('value'));
    expect(text[offsetAt(text, { line: 1, character: 0 })]).toBe('v');
  });
});

describe('applyLspTextEdits', () => {
  it('keeps a dollar the server included and one it left outside the range', () => {
    const text = '$finder = $finder;';
    const second = text.lastIndexOf('$finder');
    const next = applyLspTextEdits(text, [
      edit(0, 0, 0, '$finder'.length, 'finderNow'),
      edit(0, second + 1, 0, second + '$finder'.length, 'finderNow'),
    ]);
    expect(next).toBe('$finderNow = $finderNow;');
  });

  it('drops a dollar the server added in front of a bare name', () => {
    expect(applyLspTextEdits('$finder;', [edit(0, 1, 0, '$finder'.length, '$finderNow')])).toBe('$finderNow;');
  });

  it('applies edits that arrive out of order', () => {
    const text = 'й value\nvalue';
    const next = applyLspTextEdits(text, [
      edit(1, 0, 1, 5, 'other'),
      edit(0, 2, 0, 7, 'name'),
    ]);
    expect(next).toBe('й name\nother');
  });
});

describe('identifierEdit', () => {
  it('renames a call and a declaration, and skips a range that is not the name', () => {
    const call = '$repo->findLatest($page, $tag2)';
    const arrow = call.indexOf('->findLatest');
    const callEdit = identifierEdit(
      call,
      {
        start: { line: 0, character: arrow },
        end: { line: 0, character: arrow + '->findLatest'.length },
      },
      'findLatest',
      'findPosts',
    );
    expect(callEdit?.range.start.character).toBe(call.indexOf('findLatest'));
    expect(applyLspTextEdits(call, [callEdit!])).toBe('$repo->findPosts($page, $tag2)');

    const decl = 'public function findLatest(int $page = 1)';
    const nameAt = decl.indexOf('findLatest');
    const declEdit = identifierEdit(
      decl,
      {
        start: { line: 0, character: nameAt },
        end: { line: 0, character: nameAt + 'findLatest'.length },
      },
      'findLatest',
      'findPosts',
    );
    expect(applyLspTextEdits(decl, [declEdit!])).toBe('public function findPosts(int $page = 1)');

    expect(
      identifierEdit(
        'return $tag2;',
        { start: { line: 0, character: 'return '.length }, end: { line: 0, character: 'return $tag2'.length } },
        'findLatest',
        'findPosts',
      ),
    ).toBeNull();
    expect(
      identifierEdit(
        'notfindLatest',
        { start: { line: 0, character: 0 }, end: { line: 0, character: 'notfindLatest'.length } },
        'findLatest',
        'findPosts',
      ),
    ).toBeNull();
  });
});

describe('editsInside', () => {
  it('keeps an edit inside the range and drops one past it', () => {
    const text = 'function f() {\n  const value = 1;\n}\nconst value = 2;\n';
    const inside = edit(1, 8, 1, 13, 'name');
    const outside = edit(3, 6, 3, 11, 'name');
    const from = text.indexOf('function f');
    const to = text.indexOf('}\n') + 1;
    expect(editsInside(text, [inside, outside], from, to)).toEqual([inside]);
    expect(editsInside(text, [inside], to, from)).toEqual([]);
  });
});

describe('parseWorkspaceEdit', () => {
  it('reads changes for two files', () => {
    const parsed = parseWorkspaceEdit({
      changes: {
        'file:///proj/a.ts': [edit(0, 0, 0, 3, 'bar')],
        'file:///proj/b.ts': [edit(1, 0, 1, 3, 'baz')],
      },
    });
    expect(parsed.skippedResources).toBe(0);
    expect(parsed.files.map((file) => file.uri)).toEqual(['file:///proj/a.ts', 'file:///proj/b.ts']);
    expect(applyLspTextEdits('foo\n', parsed.files[0].edits)).toBe('bar\n');
  });

  it('prefers documentChanges and skips file operations', () => {
    const parsed = parseWorkspaceEdit({
      changes: {
        'file:///proj/a.ts': [edit(0, 0, 0, 3, 'wrong')],
      },
      documentChanges: [
        { textDocument: { uri: 'file:///proj/a.ts', version: 1 }, edits: [edit(0, 0, 0, 3, 'right')] },
        { kind: 'rename', oldUri: 'file:///proj/a.ts', newUri: 'file:///proj/b.ts' },
      ],
    });
    expect(parsed.skippedResources).toBe(1);
    expect(parsed.files).toHaveLength(1);
    expect(applyLspTextEdits('foo', parsed.files[0].edits)).toBe('right');
  });
});
