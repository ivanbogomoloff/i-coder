import { describe, expect, it } from 'vitest';
import { formatCompareStructure } from './chat-focus';
import { unifiedDiff } from './unified-diff';

describe('unifiedDiff', () => {
  it('emits a hunk for a changed line', () => {
    const diff = unifiedDiff('src/a.txt', 'one\ntwo\n', 'one\nthree\n');
    expect(diff).toContain('diff --git a/src/a.txt b/src/a.txt');
    expect(diff).toContain('-two');
    expect(diff).toContain('+three');
    expect(diff).not.toContain('one\ntwo');
  });

  it('marks a new file against /dev/null', () => {
    const diff = unifiedDiff('src/new.txt', '', 'hello\n');
    expect(diff).toContain('--- /dev/null');
    expect(diff).toContain('+hello');
  });

  it('does not include a body for binary text', () => {
    const diff = unifiedDiff('pic.bin', 'a\0b', 'a\0c');
    expect(diff).toContain('Бинарный файл');
    expect(diff).not.toContain('+');
  });
});

describe('formatCompareStructure', () => {
  it('lists paths and counts without file bodies', () => {
    const text = formatCompareStructure(
      { kind: 'branches', source: 'feature', target: 'main' },
      {
        'src/b.txt': { added: 2, deleted: 0 },
        'src/a.txt': { added: 1, deleted: 1 },
        'img.png': { added: 0, deleted: 0, binary: true },
      },
    );
    expect(text).toContain('Сравнение: feature → main');
    expect(text.indexOf('src/a.txt')).toBeLessThan(text.indexOf('src/b.txt'));
    expect(text).toContain('src/a.txt  +1 −1');
    expect(text).toContain('img.png  бинарный');
    expect(text).not.toContain('function');
  });

  it('names a worktree compare by scope', () => {
    expect(
      formatCompareStructure({ kind: 'worktree', scope: 'modified' }, { 'a.ts': { added: 1, deleted: 0 } }),
    ).toContain('Сравнение: Изменённые');
    expect(formatCompareStructure({ kind: 'worktree', scope: 'staged' }, {}, false)).toContain('Compare: Staged');
  });
});
