import { describe, expect, it } from 'vitest';
import { isModifiedRow, isStagedRow, pathKind } from './status';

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

describe('pathKind', () => {
  it('marks untracked and added files as new', () => {
    expect(pathKind(0, 2, 0)).toBe('added');
    expect(pathKind(0, 2, 2)).toBe('added');
    expect(pathKind(0, 2, 3)).toBe('added');
  });

  it('marks content changes as modified', () => {
    expect(pathKind(1, 2, 1)).toBe('modified');
    expect(pathKind(1, 2, 2)).toBe('modified');
    expect(pathKind(1, 2, 3)).toBe('modified');
    expect(pathKind(1, 1, 3)).toBe('modified');
  });

  it('lets a deletion win over an add or an edit', () => {
    expect(pathKind(1, 0, 1)).toBe('deleted');
    expect(pathKind(1, 0, 0)).toBe('deleted');
    expect(pathKind(1, 1, 0)).toBe('deleted');
    expect(pathKind(1, 0, 3)).toBe('deleted');
    expect(pathKind(0, 0, 2)).toBe('deleted');
    expect(pathKind(0, 0, 3)).toBe('deleted');
  });

  it('ignores a clean row', () => {
    expect(pathKind(1, 1, 1)).toBeNull();
    expect(pathKind(0, 0, 0)).toBeNull();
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
