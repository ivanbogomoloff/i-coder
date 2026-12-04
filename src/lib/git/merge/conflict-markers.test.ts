import { describe, expect, it } from 'vitest';
import {
  countConflictStartMarkers,
  replaceContainsConflictMarkers,
  validateConflictEdit,
  validateGitMarkers,
} from './conflict-markers';

const CLEAN = `function hi() {
  return 1;
}
`;

const ONE = `before
<<<<<<< HEAD
cur
=======
inc
>>>>>>> feature
after
`;

const TWO = `<<<<<<< HEAD
a
=======
b
>>>>>>> one
<<<<<<< HEAD
c
=======
d
>>>>>>> two
`;

describe('validateGitMarkers', () => {
  it('accepts clean files and well-formed conflicts', () => {
    expect(validateGitMarkers(CLEAN)).toEqual({ isValid: true, error: null });
    expect(validateGitMarkers(ONE).isValid).toBe(true);
    expect(validateGitMarkers(TWO).isValid).toBe(true);
  });

  it('accepts diff3 base markers between start and divider', () => {
    const diff3 = `<<<<<<< HEAD
cur
||||||| base
old
=======
inc
>>>>>>> feature
`;
    expect(validateGitMarkers(diff3).isValid).toBe(true);
  });

  it('rejects nested starts, lone dividers, lone ends, and unfinished blocks', () => {
    expect(validateGitMarkers('<<<<<<< A\n<<<<<<< B\n=======\nx\n>>>>>>> y').isValid).toBe(false);
    expect(validateGitMarkers('=======\n').error).toMatch(/неверном месте/);
    expect(validateGitMarkers('>>>>>>> x\n').error).toMatch(/без пары/);
    expect(validateGitMarkers('<<<<<<< HEAD\ncur\n=======\ninc').error).toMatch(/закончился/);
  });
});

describe('replaceContainsConflictMarkers', () => {
  it('detects copied markers inside REPLACE', () => {
    expect(replaceContainsConflictMarkers('return 1;')).toBe(false);
    expect(replaceContainsConflictMarkers('<<<<<<< HEAD\ncur')).toBe(true);
    expect(replaceContainsConflictMarkers('=======\n')).toBe(true);
    expect(replaceContainsConflictMarkers('>>>>>>> feature')).toBe(true);
  });
});

describe('validateConflictEdit', () => {
  it('skips ordinary edits without conflict markers', () => {
    expect(
      validateConflictEdit({ before: CLEAN, after: CLEAN + '\n', replaceBodies: ['x'] }),
    ).toEqual({ isValid: true, error: null });
  });

  it('rejects REPLACE that still contains markers', () => {
    const r = validateConflictEdit({
      before: ONE,
      after: CLEAN,
      replaceBodies: ['<<<<<<< HEAD\ncur\n=======\ninc\n>>>>>>> feature'],
    });
    expect(r.isValid).toBe(false);
    expect(r.error).toMatch(/REPLACE содержит маркеры/);
  });

  it('rejects when start-marker count does not decrease', () => {
    const r = validateConflictEdit({
      before: ONE,
      after: ONE,
      replaceBodies: ['cur'],
    });
    expect(r.isValid).toBe(false);
    expect(r.error).toMatch(/не уменьшилось/);
  });

  it('allows resolving one of several conflicts', () => {
    const after = `resolved
<<<<<<< HEAD
c
=======
d
>>>>>>> two
`;
    expect(countConflictStartMarkers(TWO)).toBe(2);
    expect(countConflictStartMarkers(after)).toBe(1);
    expect(
      validateConflictEdit({ before: TWO, after, replaceBodies: ['resolved'] }),
    ).toEqual({ isValid: true, error: null });
  });

  it('rejects broken structure after apply', () => {
    const r = validateConflictEdit({
      before: ONE,
      after: '<<<<<<< HEAD\ncur\n=======\ninc',
      replaceBodies: ['x'],
    });
    expect(r.isValid).toBe(false);
    expect(r.error).toMatch(/закончился/);
  });
});
