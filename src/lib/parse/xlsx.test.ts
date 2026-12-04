import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import { fileLines } from '../agent/file-protocol/text';
import { PARSED_READ_LINE_CAP } from './markdown';
import { parseXlsxToMarkdown } from './xlsx';

function workbookBytes(book: ReturnType<typeof utils.book_new>): Uint8Array {
  const out = write(book, { type: 'array', bookType: 'xlsx' });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

describe('parseXlsxToMarkdown', () => {
  it('turns sheets into markdown tables and skips an empty sheet', async () => {
    const book = utils.book_new();
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet([
        ['name', 'qty'],
        ['a|b', 'line\n2'],
      ]),
      'Data',
    );
    utils.book_append_sheet(book, utils.aoa_to_sheet([]), 'Empty');
    utils.book_append_sheet(book, utils.aoa_to_sheet([['only']]), 'Next');
    const slice = await parseXlsxToMarkdown(workbookBytes(book));
    const lines = fileLines(slice.text);
    expect(lines[0]).toBe('## Лист: Data');
    expect(slice.text).toContain('| a\\|b | line 2 |');
    expect(slice.text).toContain('## Лист: Next');
    expect(slice.text).toContain('| only |');
    expect(slice.text).not.toContain('Empty');
    expect(slice.totalLines).toBe(lines.length);
  });

  it('returns the first 200 lines when no range is given and a later range on request', async () => {
    const rows: string[][] = [['h']];
    for (let i = 1; i <= 250; i++) rows.push([`r${i}`]);
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet(rows), 'Big');
    const bytes = workbookBytes(book);
    const head = await parseXlsxToMarkdown(bytes);
    expect(head.totalLines).toBe(rows.length + 4);
    expect(fileLines(head.text)).toHaveLength(PARSED_READ_LINE_CAP);
    expect(head.text).toContain('| h |');
    expect(head.text).not.toContain('| r250 |');

    const tail = await parseXlsxToMarkdown(bytes, 250, 252);
    expect(tail.startLine).toBe(250);
    expect(tail.totalLines).toBe(head.totalLines);
    expect(fileLines(tail.text)).toEqual(['| r246 |', '| r247 |', '| r248 |']);
  });
});
