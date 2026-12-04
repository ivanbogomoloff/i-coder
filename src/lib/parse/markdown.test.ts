import { describe, expect, it } from 'vitest';
import { fileLines } from '../agent/file-protocol/text';
import { linePatchesProtocol } from '../agent/file-protocol/line-patches';
import { searchReplaceProtocol } from '../agent/file-protocol/search-replace';
import {
  parsedDocumentReadHint,
  PARSED_READ_LINE_CAP,
  PDF_NO_TEXT_NOTE,
  assemblePdfMarkdown,
  linesToBody,
  parsedDocumentKind,
  renderXlsxSlice,
  type SheetSource,
} from './markdown';

function sheet(rows: number, cols = 1, name = 'Data'): SheetSource & { reads: number[] } {
  const reads: number[] = [];
  return {
    name,
    rows,
    cols,
    reads,
    cell: (row) => {
      reads.push(row);
      return row === 0 ? 'HEADER' : `r${row}`;
    },
  };
}

describe('parsed document markdown', () => {
  it('round-trips a trailing blank line through fileLines', () => {
    const lines = ['## Лист: Data', '', '| a |', ''];
    expect(fileLines(linesToBody(lines))).toEqual(lines);
  });

  it('recognizes xlsx and pdf extensions only', () => {
    expect(parsedDocumentKind('dir/Book.XLSX')).toBe('xlsx');
    expect(parsedDocumentKind('scan.pdf')).toBe('pdf');
    expect(parsedDocumentKind('data.csv')).toBeNull();
    expect(parsedDocumentKind('legacy.xls')).toBeNull();
  });

  it('reads only cells inside the default 200-line window', () => {
    const src = sheet(300);
    const slice = renderXlsxSlice([src]);
    expect(slice.totalLines).toBe(304);
    expect(slice.startLine).toBe(1);
    expect(fileLines(slice.text)).toHaveLength(PARSED_READ_LINE_CAP);
    expect(src.reads[0]).toBe(0);
    expect(src.reads.at(-1)).toBe(196);
    expect(src.reads).not.toContain(197);
    expect(slice.text).toContain('HEADER');
    expect(slice.text).not.toContain('r299');
  });

  it('returns an absolute middle window and skips the header row', () => {
    const src = sheet(300);
    const slice = renderXlsxSlice([src], 250, 252);
    expect(slice.startLine).toBe(250);
    expect(slice.totalLines).toBe(304);
    expect(fileLines(slice.text)).toEqual(['| r246 |', '| r247 |', '| r248 |']);
    expect(src.reads).toEqual([246, 247, 248]);
  });

  it('escapes pipes and newlines in cells', () => {
    const slice = renderXlsxSlice([
      {
        name: 'Data',
        rows: 2,
        cols: 2,
        cell: (row, col) => (row === 0 ? (col === 0 ? 'a|b' : 'c') : 'line\n2'),
      },
    ]);
    expect(slice.text).toContain('| a\\|b | c |');
    expect(slice.text).toContain('| line 2 | line 2 |');
  });

  it('groups PDF items into lines by Y and orders words by X', () => {
    const slice = assemblePdfMarkdown([
      [
        { str: 'world', x: 40, y: 100 },
        { str: 'Hello', x: 10, y: 102 },
        { str: 'next', x: 10, y: 80 },
      ],
    ]);
    expect(fileLines(slice.text)).toEqual(['## Страница 1', '', 'Hello world', 'next', '']);
  });

  it('replaces a PDF without a text layer with a short note', () => {
    const slice = assemblePdfMarkdown([[{ str: '   ', x: 0, y: 0 }], []]);
    expect(slice).toEqual({ text: PDF_NO_TEXT_NOTE, totalLines: 1, startLine: 1 });
  });

  it('counts PDF lines past the window without keeping them', () => {
    const pages = Array.from({ length: 80 }, (_, page) => [
      { str: `p${page}`, x: 0, y: 100 },
    ]);
    const slice = assemblePdfMarkdown(pages);
    expect(slice.totalLines).toBe(80 * 4);
    expect(fileLines(slice.text)).toHaveLength(PARSED_READ_LINE_CAP);
    expect(slice.text).not.toContain('p79');
  });

  it('tells every read_file instruction that xlsx and pdf are read-only markdown', () => {
    for (const protocol of [linePatchesProtocol, searchReplaceProtocol]) {
      for (const scope of ['agent', 'plan', 'ask', 'terminal'] as const) {
        expect(protocol.ops.read_file.instruction(scope)).toContain(
          parsedDocumentReadHint(scope === 'ask' ? 'ask' : 'write'),
        );
      }
    }
  });
});
