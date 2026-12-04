import { describe, expect, it } from 'vitest';
import { parseGotoLineQuery } from './goto-line';

describe('parseGotoLineQuery', () => {
  const currentLine = 20;
  const totalLines = 100;

  it('parses a line and defaults the column to 1', () => {
    expect(parseGotoLineQuery('42', currentLine, totalLines)).toEqual({ line: 42, column: 1 });
    expect(parseGotoLineQuery(' 42 ', currentLine, totalLines)).toEqual({ line: 42, column: 1 });
  });

  it('parses a line and column separated by colon, comma, or space', () => {
    expect(parseGotoLineQuery('42:10', currentLine, totalLines)).toEqual({ line: 42, column: 10 });
    expect(parseGotoLineQuery('42,10', currentLine, totalLines)).toEqual({ line: 42, column: 10 });
    expect(parseGotoLineQuery('42 10', currentLine, totalLines)).toEqual({ line: 42, column: 10 });
    expect(parseGotoLineQuery('42 : 10', currentLine, totalLines)).toEqual({ line: 42, column: 10 });
    expect(parseGotoLineQuery('42, 10', currentLine, totalLines)).toEqual({ line: 42, column: 10 });
  });

  it('keeps the current line when only a column is given', () => {
    expect(parseGotoLineQuery(':15', currentLine, totalLines)).toEqual({ line: 20, column: 15 });
  });

  it('applies relative line offsets', () => {
    expect(parseGotoLineQuery('+10', currentLine, totalLines)).toEqual({ line: 30, column: 1 });
    expect(parseGotoLineQuery('-5', currentLine, totalLines)).toEqual({ line: 15, column: 1 });
    expect(parseGotoLineQuery('+10:3', currentLine, totalLines)).toEqual({ line: 30, column: 3 });
    expect(parseGotoLineQuery('-5,2', currentLine, totalLines)).toEqual({ line: 15, column: 2 });
  });

  it('clamps lines and columns to the document', () => {
    expect(parseGotoLineQuery('0', currentLine, totalLines)).toEqual({ line: 1, column: 1 });
    expect(parseGotoLineQuery('999', currentLine, totalLines)).toEqual({ line: 100, column: 1 });
    expect(parseGotoLineQuery('-100', currentLine, totalLines)).toEqual({ line: 1, column: 1 });
    expect(parseGotoLineQuery('+1000', currentLine, totalLines)).toEqual({ line: 100, column: 1 });
    expect(parseGotoLineQuery('5:0', currentLine, totalLines)).toEqual({ line: 5, column: 1 });
    expect(parseGotoLineQuery('5', 1, 0)).toEqual({ line: 1, column: 1 });
  });

  it('rejects empty and malformed input', () => {
    expect(parseGotoLineQuery('', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery('   ', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery('abc', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery('+', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery(':', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery('10%', currentLine, totalLines)).toBeNull();
    expect(parseGotoLineQuery('10:20:30', currentLine, totalLines)).toBeNull();
  });
});
