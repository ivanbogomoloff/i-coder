import { describe, expect, it } from 'vitest';
import { defaultCompareTarget, firstChangedLine, lineChangeCounts } from './line-diff';

describe('lineChangeCounts', () => {
  it('counts inserted and deleted lines', () => {
    expect(lineChangeCounts('a\nb\nc\n', 'a\nx\nc\n')).toEqual({ added: 1, deleted: 1, binary: false });
  });

  it('treats a new file as additions', () => {
    expect(lineChangeCounts('', 'a\nb\n')).toEqual({ added: 2, deleted: 0, binary: false });
  });

  it('marks a NUL payload as binary', () => {
    expect(lineChangeCounts('a', 'a\0b').binary).toBe(true);
  });
});

describe('firstChangedLine', () => {
  it('lands on the first line that differs in the new text', () => {
    expect(firstChangedLine('a\nb\nc\n', 'a\nx\nc\n')).toBe(2);
    expect(firstChangedLine('', 'hello\n')).toBe(1);
    expect(firstChangedLine('a\nb\n', 'a\nb\nc\n')).toBe(3);
  });

  it('lands on the last remaining line when the tail was deleted', () => {
    expect(firstChangedLine('a\nb\nc\n', 'a\nb\n')).toBe(2);
  });

  it('returns null for identical or binary text', () => {
    expect(firstChangedLine('a\n', 'a\n')).toBeNull();
    expect(firstChangedLine('a', 'a\0b')).toBeNull();
  });
});

describe('defaultCompareTarget', () => {
  it('prefers the remote base branch, then main, then master, then any other branch', () => {
    expect(defaultCompareTarget(['develop', 'main', 'master'], 'develop')).toBe('main');
    expect(defaultCompareTarget(['develop', 'master'], 'develop')).toBe('master');
    expect(defaultCompareTarget(['develop', 'feature'], 'develop')).toBe('feature');
    expect(defaultCompareTarget(['main'], 'main')).toBe('main');
    expect(defaultCompareTarget(['develop', 'main', 'trunk'], 'develop', 'trunk')).toBe('trunk');
    expect(defaultCompareTarget(['develop', 'main'], 'develop', 'missing')).toBe('main');
    expect(defaultCompareTarget(['develop', 'main'], 'main', 'main')).toBe('develop');
  });
});
