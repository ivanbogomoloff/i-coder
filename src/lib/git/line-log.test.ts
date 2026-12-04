import { describe, expect, it } from 'vitest';
import type { GitLogEntry } from './backend';
import { pushLineCommit, textLineAt, type LineLogAcc } from './line-log';

function entry(oid: string): GitLogEntry {
  return {
    oid,
    author: oid,
    date: new Date(0),
    message: oid,
    parent: null,
  };
}

const empty: LineLogAcc = { entries: [], origin: null, stopped: false };

describe('textLineAt', () => {
  it('uses editor line numbers', () => {
    expect(textLineAt('a\nb', 1)).toBe('a');
    expect(textLineAt('a\nb', 2)).toBe('b');
    expect(textLineAt('a\n', 2)).toBe('');
    expect(textLineAt('a\nb', 3)).toBeNull();
    expect(textLineAt('a\0b', 1)).toBeNull();
  });
});

describe('pushLineCommit', () => {
  it('keeps edits and stops at the commit that added the line', () => {
    const depth = 10;
    let acc = pushLineCommit(empty, entry('new'), 'foo', 'bar', depth);
    acc = pushLineCommit(acc, entry('same'), 'bar', 'bar', depth);
    acc = pushLineCommit(acc, entry('born'), 'bar', null, depth);
    acc = pushLineCommit(acc, entry('older'), 'nope', null, depth);
    expect(acc.entries.map((item) => item.oid)).toEqual(['new', 'born']);
    expect(acc.origin?.oid).toBe('born');
    expect(acc.stopped).toBe(true);
  });

  it('stops when the line number does not exist yet', () => {
    const acc = pushLineCommit(empty, entry('head'), null, null, 10);
    expect(acc.entries).toEqual([]);
    expect(acc.origin).toBeNull();
    expect(acc.stopped).toBe(true);
  });

  it('caps the page but still records the introducing commit', () => {
    let acc = pushLineCommit(empty, entry('c3'), 'c', 'b', 1);
    acc = pushLineCommit(acc, entry('c2'), 'b', 'a', 1);
    acc = pushLineCommit(acc, entry('c1'), 'a', null, 1);
    expect(acc.entries.map((item) => item.oid)).toEqual(['c3']);
    expect(acc.origin?.oid).toBe('c1');
  });
});
