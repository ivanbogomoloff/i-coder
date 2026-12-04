import { describe, expect, it } from 'vitest';
import { isModifiedRow, isStagedRow } from './status';

describe('isStagedRow', () => {
  it('marks index changes and ignores a clean or unstaged file', () => {
    expect(isStagedRow(1, 1)).toBe(false);
    expect(isStagedRow(1, 1)).toBe(false);
    expect(isStagedRow(0, 0)).toBe(false);
    expect(isStagedRow(1, 2)).toBe(true);
    expect(isStagedRow(0, 2)).toBe(true);
    expect(isStagedRow(1, 3)).toBe(true);
    expect(isStagedRow(1, 0)).toBe(true);
  });
});

describe('isModifiedRow', () => {
  it('marks worktree rows that differ from the index', () => {
    expect(isModifiedRow(0, 0)).toBe(false);
    expect(isModifiedRow(2, 2)).toBe(false);
    expect(isModifiedRow(1, 1)).toBe(false);
    expect(isModifiedRow(2, 0)).toBe(true);
    expect(isModifiedRow(2, 1)).toBe(true);
    expect(isModifiedRow(0, 1)).toBe(true);
    expect(isModifiedRow(2, 3)).toBe(true);
    expect(isModifiedRow(0, 3)).toBe(true);
    expect(isModifiedRow(1, 0)).toBe(true);
    expect(isModifiedRow(1, 3)).toBe(true);
  });
});
