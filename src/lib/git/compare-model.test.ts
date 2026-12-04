import { describe, expect, it } from 'vitest';
import {
  COMPARE_HEAVY_LINES,
  buildCompareTree,
  compareKey,
  filterCompareTreeByName,
  isCompareFileOpen,
  isHeavyStat,
  statsFromFiles,
} from './compare-model';

describe('compareKey', () => {
  it('differs by branch pair and keeps the same key for the same pair', () => {
    const a = compareKey({ kind: 'branches', source: 'feat', target: 'main' });
    expect(a).toBe(compareKey({ kind: 'branches', source: 'feat', target: 'main' }));
    expect(a).not.toBe(compareKey({ kind: 'branches', source: 'main', target: 'feat' }));
  });

  it('does not confuse a branch pair with a commit', () => {
    const branches = compareKey({ kind: 'branches', source: 'abc', target: '' });
    const commit = compareKey({ kind: 'commit', oid: 'abc', parent: null });
    expect(branches).not.toBe(commit);
  });

  it('treats a root commit and a commit with a parent as different', () => {
    expect(compareKey({ kind: 'commit', oid: 'x', parent: null })).not.toBe(
      compareKey({ kind: 'commit', oid: 'x', parent: 'p' }),
    );
  });

  it('keeps modified and staged apart from each other and from a branch pair', () => {
    const modified = compareKey({ kind: 'worktree', scope: 'modified' });
    const staged = compareKey({ kind: 'worktree', scope: 'staged' });
    expect(modified).toBe(compareKey({ kind: 'worktree', scope: 'modified' }));
    expect(modified).not.toBe(staged);
    expect(modified).not.toBe(compareKey({ kind: 'branches', source: 'main', target: 'main' }));
  });
});

describe('isCompareFileOpen', () => {
  it('collapses everything by default on web', () => {
    expect(isCompareFileOpen('a.ts', {}, true, { added: 1, deleted: 0 })).toBe(false);
  });

  it('opens small files by default on native', () => {
    expect(isCompareFileOpen('a.ts', {}, false, { added: 1, deleted: 0 })).toBe(true);
  });

  it('keeps large and binary files closed by default on native', () => {
    expect(
      isCompareFileOpen('big.ts', {}, false, { added: COMPARE_HEAVY_LINES, deleted: 1 }),
    ).toBe(false);
    expect(isCompareFileOpen('a.bin', {}, false, { added: 0, deleted: 0, binary: true })).toBe(false);
  });

  it('prefers an explicit user choice over the default', () => {
    expect(isCompareFileOpen('a.ts', { 'a.ts': true }, true, undefined)).toBe(true);
    expect(isCompareFileOpen('a.ts', { 'a.ts': false }, false, { added: 1, deleted: 0 })).toBe(false);
  });

  it('treats files without counts yet as light', () => {
    expect(isHeavyStat(undefined)).toBe(false);
  });
});

describe('statsFromFiles', () => {
  it('skips files whose counts are still pending', () => {
    const stats = statsFromFiles([
      { path: 'a.ts', added: 2, deleted: 1, binary: false },
      { path: 'b.ts', added: 0, deleted: 0, binary: false, pending: true },
    ]);
    expect(stats).toEqual({ 'a.ts': { added: 2, deleted: 1, binary: false } });
  });
});

describe('buildCompareTree', () => {
  it('nests files under directories with directories first and names sorted', () => {
    const tree = buildCompareTree(['src/b.ts', 'README.md', 'src/lib/x.ts', 'src/a.ts']);
    expect(tree.map((node) => `${node.kind}:${node.path}`)).toEqual([
      'directory:src',
      'file:README.md',
    ]);
    const src = tree[0];
    expect(src.children.map((node) => node.path)).toEqual(['src/lib', 'src/a.ts', 'src/b.ts']);
    expect(src.children[0].children.map((node) => node.path)).toEqual(['src/lib/x.ts']);
  });

  it('reuses one directory node for several files in the same folder', () => {
    const tree = buildCompareTree(['d/1.txt', 'd/2.txt', 'd/3.txt']);
    expect(tree).toHaveLength(1);
    expect(tree[0].children).toHaveLength(3);
  });

  it('returns an empty tree for no paths', () => {
    expect(buildCompareTree([])).toEqual([]);
  });

  it('keeps one node when the same path is listed twice', () => {
    const tree = buildCompareTree(['src/Greeter.php', 'src/Greeter.php', 'src/Other.php']);
    expect(tree[0].children.map((node) => node.path)).toEqual(['src/Greeter.php', 'src/Other.php']);
  });
});

describe('filterCompareTreeByName', () => {
  const tree = buildCompareTree(['src/lib/a.ts', 'src/b.ts', 'README.md']);

  it('keeps a matching file and its parent directories', () => {
    const filtered = filterCompareTreeByName(tree, 'a.ts');
    expect(filtered.map((node) => node.path)).toEqual(['src']);
    expect(filtered[0].children.map((node) => node.path)).toEqual(['src/lib']);
    expect(filtered[0].children[0].children.map((node) => node.path)).toEqual(['src/lib/a.ts']);
  });

  it('keeps a directory whose name matches', () => {
    const filtered = filterCompareTreeByName(tree, 'lib');
    expect(filtered[0].children.map((node) => node.path)).toEqual(['src/lib']);
  });

  it('returns the same tree for an empty query', () => {
    expect(filterCompareTreeByName(tree, '  ')).toBe(tree);
  });

  it('matches a case-insensitive substring and drops siblings', () => {
    const filtered = filterCompareTreeByName(tree, 'A.T');
    expect(filtered[0].children[0].children.map((node) => node.path)).toEqual(['src/lib/a.ts']);
    expect(JSON.stringify(filtered)).not.toContain('src/b.ts');
    expect(JSON.stringify(filtered)).not.toContain('README.md');
  });

  it('returns nothing when no name matches', () => {
    expect(filterCompareTreeByName(tree, 'missing')).toEqual([]);
  });

  it('keeps a matched folder but only descendants whose names match', () => {
    const filtered = filterCompareTreeByName(tree, 'src');
    expect(filtered.map((node) => node.path)).toEqual(['src']);
    expect(filtered[0].children).toEqual([]);
  });
});
