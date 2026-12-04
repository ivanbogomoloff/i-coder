import { describe, expect, it } from 'vitest';
import { countConflicts, parseConflicts, resolveAllConflicts, resolveConflict } from './conflict-parse';

const simple = [
  'a',
  '<<<<<<< HEAD',
  'mine 1',
  'mine 2',
  '=======',
  'theirs 1',
  '>>>>>>> feature',
  'b',
].join('\n');

describe('parseConflicts', () => {
  it('returns no blocks for text without markers', () => {
    expect(parseConflicts('const a = 1;\n')).toEqual([]);
    expect(countConflicts('')).toBe(0);
  });

  it('finds marker lines and labels', () => {
    expect(parseConflicts(simple)).toEqual([
      {
        startLine: 2,
        baseLine: null,
        separatorLine: 5,
        endLine: 7,
        currentLabel: 'HEAD',
        incomingLabel: 'feature',
      },
    ]);
  });

  it('reads diff3 base section', () => {
    const text = ['<<<<<<< HEAD', 'mine', '||||||| base', 'orig', '=======', 'theirs', '>>>>>>> dev'].join('\n');
    const [block] = parseConflicts(text);
    expect(block).toMatchObject({ startLine: 1, baseLine: 3, separatorLine: 5, endLine: 7 });
  });

  it('finds several blocks in one file', () => {
    const text = `${simple}\n${simple}`;
    expect(countConflicts(text)).toBe(2);
    expect(parseConflicts(text)[1].startLine).toBe(10);
  });

  it('handles CRLF line endings', () => {
    const text = simple.replace(/\n/g, '\r\n');
    expect(countConflicts(text)).toBe(1);
  });

  it('skips an unterminated block', () => {
    const text = ['<<<<<<< HEAD', 'mine', '=======', 'theirs'].join('\n');
    expect(countConflicts(text)).toBe(0);
  });

  it('restarts when a new start marker appears before the end', () => {
    const text = ['<<<<<<< HEAD', 'x', '<<<<<<< HEAD', 'y', '=======', 'z', '>>>>>>> dev'].join('\n');
    const blocks = parseConflicts(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].startLine).toBe(3);
  });

  it('ignores a plain line of seven equals signs inside text that is not a marker', () => {
    expect(countConflicts('=======\nfoo')).toBe(0);
  });
});

describe('resolveConflict', () => {
  const [block] = parseConflicts(simple);

  it('accepts current side', () => {
    expect(resolveConflict(simple, block, 'current')).toBe(['a', 'mine 1', 'mine 2', 'b'].join('\n'));
  });

  it('accepts incoming side', () => {
    expect(resolveConflict(simple, block, 'incoming')).toBe(['a', 'theirs 1', 'b'].join('\n'));
  });

  it('accepts both, current first', () => {
    expect(resolveConflict(simple, block, 'both')).toBe(
      ['a', 'mine 1', 'mine 2', 'theirs 1', 'b'].join('\n'),
    );
  });

  it('drops the diff3 base section on accept', () => {
    const text = ['<<<<<<< HEAD', 'mine', '||||||| base', 'orig', '=======', 'theirs', '>>>>>>> dev', 'end'].join(
      '\n',
    );
    const [b] = parseConflicts(text);
    expect(resolveConflict(text, b, 'current')).toBe(['mine', 'end'].join('\n'));
    expect(resolveConflict(text, b, 'both')).toBe(['mine', 'theirs', 'end'].join('\n'));
  });

  it('keeps other blocks untouched when resolving one of several', () => {
    const text = `${simple}\n${simple}`;
    const blocks = parseConflicts(text);
    const once = resolveConflict(text, blocks[0], 'incoming');
    expect(countConflicts(once)).toBe(1);
    expect(parseConflicts(once)[0].startLine).toBe(blocks[1].startLine - (blocks[0].endLine - blocks[0].startLine));
  });

  it('handles an empty side', () => {
    const text = ['<<<<<<< HEAD', '=======', 'theirs', '>>>>>>> dev'].join('\n');
    const [b] = parseConflicts(text);
    expect(resolveConflict(text, b, 'current')).toBe('');
    expect(resolveConflict(text, b, 'incoming')).toBe('theirs');
  });
});

describe('resolveAllConflicts', () => {
  it('returns text unchanged when there are no conflicts', () => {
    expect(resolveAllConflicts('plain\n', 'current')).toBe('plain\n');
  });

  it('accepts current for every block', () => {
    const text = `${simple}\n${simple}`;
    expect(resolveAllConflicts(text, 'current')).toBe(
      ['a', 'mine 1', 'mine 2', 'b', 'a', 'mine 1', 'mine 2', 'b'].join('\n'),
    );
    expect(countConflicts(resolveAllConflicts(text, 'current'))).toBe(0);
  });

  it('accepts incoming for every block', () => {
    const text = `${simple}\n${simple}`;
    expect(resolveAllConflicts(text, 'incoming')).toBe(
      ['a', 'theirs 1', 'b', 'a', 'theirs 1', 'b'].join('\n'),
    );
  });
});
