import { describe, expect, it } from 'vitest';
import type { LspLocation } from './definition';
import { filterReferences, groupReferencesByDir, parseExcludePatterns, referenceKey } from './reference-groups';

function loc(path: string, line: number, column = 0): LspLocation {
  return { path, line, column, endLine: line, endColumn: column + 1 };
}

describe('parseExcludePatterns', () => {
  it('splits on commas and whitespace and drops empties', () => {
    expect(parseExcludePatterns('  vendor/**, *.test.php   dist/**  ')).toEqual([
      'vendor/**',
      '*.test.php',
      'dist/**',
    ]);
    expect(parseExcludePatterns('')).toEqual([]);
    expect(parseExcludePatterns('  ,  ')).toEqual([]);
  });
});

describe('filterReferences', () => {
  const items = [
    loc('lib/Asset/Foo.php', 10),
    loc('vendor/pkg/Bar.php', 2),
    loc('tests/Foo.test.php', 4),
  ];

  it('keeps every item when there are no patterns', () => {
    expect(filterReferences(items, [])).toEqual(items);
  });

  it('drops paths that match any glob', () => {
    expect(filterReferences(items, ['vendor/**', '*.test.php']).map((item) => item.path)).toEqual([
      'lib/Asset/Foo.php',
    ]);
  });
});

describe('groupReferencesByDir', () => {
  it('groups by parent directory and sorts dirs and lines', () => {
    const groups = groupReferencesByDir([
      loc('lib/b/Two.php', 8, 2),
      loc('Root.php', 1),
      loc('lib/a/One.php', 4),
      loc('lib/a/One.php', 2, 5),
      loc('lib/a/Zero.php', 2, 1),
    ]);
    expect(groups.map((group) => group.dir)).toEqual(['.', 'lib/a', 'lib/b']);
    expect(groups[0]?.items.map((item) => item.path)).toEqual(['Root.php']);
    expect(groups[1]?.items.map((item) => `${item.path}:${item.line}:${item.column}`)).toEqual([
      'lib/a/Zero.php:2:1',
      'lib/a/One.php:2:5',
      'lib/a/One.php:4:0',
    ]);
  });
});

describe('referenceKey', () => {
  it('includes path and the full range', () => {
    expect(referenceKey(loc('a/b.php', 3, 1))).toBe('a/b.php:3:1:3:2');
  });
});
