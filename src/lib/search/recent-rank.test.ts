import { describe, expect, it } from 'vitest';
import { preferRecent } from './recent-rank';

type Hit = { path: string; score: number };

const pathOf = (hit: Hit) => hit.path;

describe('preferRecent', () => {
  it('puts recent paths first in list order and keeps the rest stable', () => {
    const items: Hit[] = [
      { path: 'a.ts', score: 0.9 },
      { path: 'recent-old.ts', score: 0.2 },
      { path: 'b.ts', score: 0.8 },
      { path: 'recent-new.ts', score: 0.1 },
    ];
    expect(preferRecent(items, pathOf, ['recent-new.ts', 'recent-old.ts']).map((h) => h.path)).toEqual([
      'recent-new.ts',
      'recent-old.ts',
      'a.ts',
      'b.ts',
    ]);
  });

  it('does not insert a recent path that is not in the hits', () => {
    const items: Hit[] = [
      { path: 'a.ts', score: 1 },
      { path: 'b.ts', score: 0 },
    ];
    expect(preferRecent(items, pathOf, ['missing.ts']).map((h) => h.path)).toEqual(['a.ts', 'b.ts']);
  });

  it('returns a copy when nothing is recent or the list is too short to reorder', () => {
    const items: Hit[] = [
      { path: 'a.ts', score: 1 },
      { path: 'b.ts', score: 0 },
    ];
    const same = preferRecent(items, pathOf, []);
    expect(same).toEqual(items);
    expect(same).not.toBe(items);
    expect(preferRecent(items, pathOf, undefined)).toEqual(items);
    expect(preferRecent([{ path: 'only.ts', score: 1 }], pathOf, ['only.ts'])).toEqual([
      { path: 'only.ts', score: 1 },
    ]);
  });

  it('keeps duplicate hits of one recent path in their original order', () => {
    const items: Hit[] = [
      { path: 'other.ts', score: 3 },
      { path: 'recent.ts', score: 1 },
      { path: 'recent.ts', score: 2 },
    ];
    expect(preferRecent(items, pathOf, ['recent.ts'])).toEqual([
      { path: 'recent.ts', score: 1 },
      { path: 'recent.ts', score: 2 },
      { path: 'other.ts', score: 3 },
    ]);
  });
});
