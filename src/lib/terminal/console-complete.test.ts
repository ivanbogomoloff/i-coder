import { describe, expect, it } from 'vitest';
import {
  consoleCompletions,
  memberCompletionContext,
  memberNames,
  pathCompletionContext,
  resolveCompletionBase,
} from './console-complete';

describe('pathCompletionContext', () => {
  it('detects shell path args', () => {
    const ctx = pathCompletionContext('ls src/fo', 9);
    expect(ctx).toMatchObject({
      command: 'ls',
      dirPrefix: 'src/',
      prefix: 'fo',
      listDir: 'src',
    });
  });

  it('detects JS string args', () => {
    const ctx = pathCompletionContext("await cat('src/", 15);
    expect(ctx).toMatchObject({
      command: 'cat',
      dirPrefix: 'src/',
      prefix: '',
      listDir: 'src',
    });
  });

  it('requires git diff for path completion', () => {
    expect(pathCompletionContext('git status', 10)).toBeNull();
    expect(pathCompletionContext('git diff src/', 13)?.listDir).toBe('src');
  });
});

describe('memberCompletionContext', () => {
  it('detects empty and partial member prefixes', () => {
    expect(memberCompletionContext('JSON.', 5)).toEqual({
      base: 'JSON',
      prefix: '',
      from: 5,
      to: 5,
    });
    expect(memberCompletionContext('JSON.par', 8)).toEqual({
      base: 'JSON',
      prefix: 'par',
      from: 5,
      to: 8,
    });
    expect(memberCompletionContext('t2.', 3)?.base).toBe('t2');
  });
});

describe('resolveCompletionBase / memberNames', () => {
  it('resolves safe globals and env objects', () => {
    expect(resolveCompletionBase('JSON')).toBe(JSON);
    expect(memberNames(JSON)).toEqual(expect.arrayContaining(['parse', 'stringify']));
    expect(resolveCompletionBase('t2', { t2: { h: 1, t: 2 } })).toEqual({ h: 1, t: 2 });
    expect(memberNames({ h: 1, t: 2 })).toEqual(['h', 't']);
  });
});

describe('consoleCompletions', () => {
  it('suggests after 3 characters and stays quiet before that', () => {
    expect(consoleCompletions({ value: 't', cursor: 1, hasGit: true })).toEqual([]);
    expect(consoleCompletions({ value: 'gi', cursor: 2, hasGit: true })).toEqual([]);
    const items = consoleCompletions({ value: 'cur', cursor: 3, hasGit: true });
    expect(items.some((i) => i.label === 'currentDir')).toBe(true);
    expect(items.some((i) => i.label === 'currentFile')).toBe(true);
  });

  it('does not open on an empty token after punctuation', () => {
    const value = 'const t = [1,2,3];';
    expect(consoleCompletions({ value, cursor: value.length })).toEqual([]);
  });

  it('suggests members right after a dot without the 3-char threshold', () => {
    const json = consoleCompletions({ value: 'JSON.', cursor: 5 });
    expect(json.map((i) => i.label)).toEqual(expect.arrayContaining(['parse', 'stringify']));

    const filtered = consoleCompletions({ value: 'JSON.par', cursor: 8 });
    expect(filtered.map((i) => i.label)).toEqual(expect.arrayContaining(['parse']));
    expect(filtered.every((i) => i.label.startsWith('par') || i.label.toLowerCase().startsWith('par'))).toBe(
      true,
    );

    const envItems = consoleCompletions({
      value: 't2.',
      cursor: 3,
      env: { t2: { h: 1, t: 2 } },
    });
    expect(envItems.map((i) => i.label).sort()).toEqual(['h', 't']);
  });

  it('suggests env keys from 3 characters', () => {
    expect(
      consoleCompletions({
        value: 'my',
        cursor: 2,
        envKeys: ['myVar'],
      }),
    ).toEqual([]);
    const items = consoleCompletions({
      value: 'myV',
      cursor: 3,
      envKeys: ['myVar'],
    });
    expect(items.some((i) => i.label === 'myVar')).toBe(true);
  });

  it('suggests path entries only from 3 characters of basename', () => {
    expect(
      consoleCompletions({
        value: 'ls ab',
        cursor: 5,
        pathEntries: ['abc.ts', 'app/'],
      }),
    ).toEqual([]);
    expect(
      consoleCompletions({
        value: 'ls app',
        cursor: 6,
        pathEntries: ['abc.ts', 'app/'],
      }).map((i) => i.label),
    ).toEqual(['app/']);
    expect(
      consoleCompletions({ value: 'cat a.php', cursor: 9 }).every(
        (i) => !i.label.startsWith('current'),
      ),
    ).toBe(true);
  });

  it('omits git when hasGit is false', () => {
    const items = consoleCompletions({ value: 'git', cursor: 3, hasGit: false });
    expect(items.some((i) => i.label === 'git')).toBe(false);
  });
});
