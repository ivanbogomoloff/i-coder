import { describe, expect, it } from 'vitest';
import { formatRequestKind, parseFormattingEdits } from './format';
import { applyLspTextEdits } from './rename';

describe('formatRequestKind', () => {
  const both = { documentFormattingProvider: true, documentRangeFormattingProvider: true };

  it('formats a selection when the server can format a range', () => {
    expect(formatRequestKind(both, { from: 1, to: 4 })).toBe('range');
  });

  it('formats the whole file when nothing is selected', () => {
    expect(formatRequestKind(both, { from: 2, to: 2 })).toBe('document');
  });

  it('formats the file when the server has no range formatter', () => {
    expect(formatRequestKind({ documentFormattingProvider: true }, { from: 1, to: 8 })).toBe('document');
  });

  it('uses range formatting for the whole file when that is all the server offers', () => {
    expect(formatRequestKind({ documentRangeFormattingProvider: true }, { from: 3, to: 3 })).toBe('range');
  });

  it('is unavailable when the server cannot format', () => {
    expect(formatRequestKind(null, { from: 0, to: 1 })).toBeNull();
    expect(formatRequestKind({}, { from: 0, to: 4 })).toBeNull();
    expect(
      formatRequestKind({ documentFormattingProvider: false, documentRangeFormattingProvider: false }, { from: 0, to: 2 }),
    ).toBeNull();
  });
});

describe('parseFormattingEdits', () => {
  it('applies the returned text edits', () => {
    const text = 'a\nb';
    const edits = parseFormattingEdits([
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'A' },
      { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } }, newText: 'B' },
    ]);
    expect(applyLspTextEdits(text, edits)).toBe('A\nB');
  });

  it('ignores a null or empty response', () => {
    expect(parseFormattingEdits(null)).toEqual([]);
    expect(parseFormattingEdits({})).toEqual([]);
  });
});
