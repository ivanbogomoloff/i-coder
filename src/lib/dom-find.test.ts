import { describe, expect, it } from 'vitest';
import { findTextRanges } from './dom-find';

describe('findTextRanges', () => {
  it('finds case-insensitive non-overlapping matches', () => {
    expect(findTextRanges('Ab ab AB', 'ab')).toEqual([
      { from: 0, to: 2 },
      { from: 3, to: 5 },
      { from: 6, to: 8 },
    ]);
  });

  it('returns nothing for an empty needle', () => {
    expect(findTextRanges('abc', '  ')).toEqual([]);
    expect(findTextRanges('abc', '')).toEqual([]);
  });
});
