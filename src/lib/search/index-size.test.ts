import { describe, expect, it } from 'vitest';
import { measureIndex } from './index-size';

describe('measureIndex', () => {
  it('returns zeros for an empty index', () => {
    expect(measureIndex([])).toEqual({ files: 0, bytes: 0 });
  });

  it('counts ASCII path and content as one byte per character', () => {
    // "a.ts" (4) + "abc" (3)
    expect(measureIndex([['a.ts', 'abc']])).toEqual({ files: 1, bytes: 7 });
  });

  it('counts Cyrillic content as two bytes per character in UTF-8', () => {
    // "a.md" (4) + "привет" (6 chars * 2 bytes)
    expect(measureIndex([['a.md', 'привет']])).toEqual({ files: 1, bytes: 16 });
  });

  it('includes the path in the byte total', () => {
    // Cyrillic letters in the path take two bytes each, so bytes exceed the character count.
    const path = 'папка/файл.txt';
    const withPath = measureIndex([[path, '']]).bytes;
    expect(withPath).toBe(new TextEncoder().encode(path).byteLength);
    expect(withPath).toBeGreaterThan(path.length);
  });

  it('sums all entries', () => {
    const stats = measureIndex([
      ['a.ts', 'abc'],
      ['b.ts', 'de'],
    ]);
    expect(stats).toEqual({ files: 2, bytes: 4 + 3 + 4 + 2 });
  });
});
