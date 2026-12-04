import { describe, expect, it } from 'vitest';
import { compareFindCaseSensitive, findCompareMatches } from './compare-find';

describe('findCompareMatches', () => {
  const files = [
    { path: 'src/App.ts', text: 'export const name = "app"\n' },
    { path: 'src/util.ts', text: 'export function name() {}\nconst Name = 1\n' },
  ];

  it('returns nothing for an empty query', () => {
    expect(findCompareMatches(files, '')).toEqual([]);
  });

  it('walks files in order, path hit before that file body', () => {
    const hits = findCompareMatches(
      [{ path: 'src/util.ts', text: 'export function util() {}\n' }],
      'util',
    );
    expect(hits.map((hit) => `${hit.kind}:${hit.from}`)).toEqual(['path:4', 'text:16']);
  });

  it('ignores case until the query has an uppercase letter', () => {
    expect(compareFindCaseSensitive('name')).toBe(false);
    expect(compareFindCaseSensitive('Name')).toBe(true);
    expect(findCompareMatches(files, 'name').filter((hit) => hit.kind === 'text')).toHaveLength(3);
    expect(findCompareMatches(files, 'Name').filter((hit) => hit.kind === 'text')).toEqual([
      { path: 'src/util.ts', kind: 'text', from: 32, to: 36 },
    ]);
  });
});
