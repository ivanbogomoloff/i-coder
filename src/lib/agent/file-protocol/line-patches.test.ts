import { describe, expect, it, vi } from 'vitest';
import { executeXmlActions, formatReadFileForModel, parseXmlActions } from '../xml-protocol';
import { LINE_PATCH_READ_NOTE, replaceFileLineRange } from './line-patches';

describe('line-based patches', () => {
  it('parses several line ranges and rejects SEARCH/REPLACE', () => {
    const parsed = parseXmlActions(
      `<edit_file path="src/A.php" start_line="2" end_line="3">
new
</edit_file>
<edit_file path="src/B.php" start_line="1" end_line="1">x</edit_file>`,
      { fileProtocol: 'line-patches' },
    );
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      {
        type: 'edit_file',
        path: 'src/A.php',
        hunks: [],
        body: 'new',
        lineRange: { startLine: 2, endLine: 3 },
      },
      {
        type: 'edit_file',
        path: 'src/B.php',
        hunks: [],
        body: 'x',
        lineRange: { startLine: 1, endLine: 1 },
      },
    ]);

    const search = parseXmlActions(
      `<edit_file path="src/A.php" start_line="1" end_line="1">
<<<<<<< SEARCH
a
=======
b
>>>>>>> REPLACE
</edit_file>`,
      { fileProtocol: 'line-patches' },
    );
    expect(search.actions).toEqual([]);
    expect(search.parseErrors[0]?.content).toContain('SEARCH/REPLACE');
  });

  it('keeps create_file and delete_file next to the single edit', () => {
    const parsed = parseXmlActions(
      `<create_file path="src/New.ts">hi</create_file>
<edit_file path="src/A.php" start_line="1" end_line="1">x</edit_file>
<delete_file path="src/Old.ts"/>`,
      { fileProtocol: 'line-patches' },
    );
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions.map((action) => action.type)).toEqual(['create_file', 'edit_file', 'delete_file']);
  });

  it('replaces each inclusive range in one reply', async () => {
    expect(replaceFileLineRange('a\nb\nc\n', 2, 2, 'B')).toEqual({ ok: true, text: 'a\nB\nc\n' });
    const writeFile = vi.fn(async () => {});
    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'a.ts',
          hunks: [],
          body: 'B',
          lineRange: { startLine: 2, endLine: 2 },
        },
        {
          type: 'edit_file',
          path: 'a.ts',
          hunks: [],
          body: 'C',
          lineRange: { startLine: 3, endLine: 3 },
        },
      ],
      {
        fs: {
          exists: vi.fn(async () => true),
          readFile: vi.fn(async () => 'a\nb\nc\n'),
          writeFile,
        } as never,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
        fileProtocol: 'line-patches',
      },
    );
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenNthCalledWith(1, 'a.ts', 'a\nB\nc\n', false);
    expect(writeFile).toHaveBeenNthCalledWith(2, 'a.ts', 'a\nb\nC\n', false);
    expect(results[1]?.content).not.toContain('only one edit_file');
  });

  it('tells the model to copy N| into start_line and end_line', () => {
    const out = formatReadFileForModel('src/a.ts', 'alpha\nbeta\n', undefined, LINE_PATCH_READ_NOTE);
    expect(out).toContain('1|alpha');
    expect(out).toContain('start_line');
    expect(out).not.toContain('SEARCH/REPLACE');
  });
});
