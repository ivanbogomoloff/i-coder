import { describe, expect, it } from 'vitest';
import { referencePreviewLines } from './reference-preview';

function numbered(count: number): string {
  return Array.from({ length: count }, (_, i) => `line${i + 1}`).join('\n');
}

describe('referencePreviewLines', () => {
  it('returns up to 5 lines around the hit', () => {
    const snip = referencePreviewLines(numbered(10), 5, 5);
    expect(snip.map((row) => row.line)).toEqual([3, 4, 5, 6, 7]);
    expect(snip.filter((row) => row.hit).map((row) => row.line)).toEqual([5]);
    expect(snip[2]?.text).toBe('line5');
  });

  it('pads toward the end when the hit is near the start', () => {
    const snip = referencePreviewLines(['a', 'b', 'c', 'd', 'e', 'f'].join('\n'), 1, 1);
    expect(snip.map((row) => row.line)).toEqual([1, 2, 3, 4, 5]);
    expect(snip[0]?.hit).toBe(true);
    expect(snip[1]?.hit).toBe(false);
  });

  it('pads toward the start when the hit is near the end', () => {
    const snip = referencePreviewLines(['a', 'b', 'c', 'd', 'e', 'f'].join('\n'), 6, 6);
    expect(snip.map((row) => row.line)).toEqual([2, 3, 4, 5, 6]);
    expect(snip.at(-1)?.hit).toBe(true);
  });

  it('extends through a multiline range and caps at 8 lines', () => {
    const content = numbered(20);
    const short = referencePreviewLines(content, 3, 6);
    expect(short.map((row) => row.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(short.filter((row) => row.hit).map((row) => row.line)).toEqual([3, 4, 5, 6]);

    const long = referencePreviewLines(content, 5, 20);
    expect(long).toHaveLength(8);
    expect(long.map((row) => row.line)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(long.filter((row) => row.hit).map((row) => row.line)).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it('keeps the raw line text', () => {
    const snip = referencePreviewLines('  if ($a < $b) {\r\n    return;\r\n  }', 2, 2);
    expect(snip.map((row) => row.text)).toEqual(['  if ($a < $b) {', '    return;', '  }']);
    expect(snip[1]?.hit).toBe(true);
  });

  it('stays inside a short file', () => {
    expect(referencePreviewLines('only', 1, 1)).toEqual([{ line: 1, text: 'only', hit: true }]);
  });

  it('returns nothing when the line is outside the file', () => {
    expect(referencePreviewLines('alpha', 4, 4)).toEqual([]);
    expect(referencePreviewLines('alpha', 0, 1)).toEqual([]);
  });
});
