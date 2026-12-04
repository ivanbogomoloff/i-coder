import { describe, expect, it } from 'vitest';
import { createGitIgnoreMatcher, emptyGitIgnoreMatcher, parseGitignore } from '../llm/gitignore';
import type { FsNode } from './workspace';
import { mergeListedChildren, omitTreeChild, replaceTreeNode, rewriteMovedNode } from './tree-patch';

const gitignore = emptyGitIgnoreMatcher();

function dir(name: string, path: string, children: FsNode[] | undefined): FsNode {
  return { name, path, kind: 'directory', children };
}

describe('mergeListedChildren', () => {
  const existing: FsNode[] = [
    dir('src', 'src', [{ name: 'a.ts', path: 'src/a.ts', kind: 'file' }]),
    { name: 'old.txt', path: 'old.txt', kind: 'file' },
  ];

  it('adds a file and drops a removed name without walking siblings', () => {
    const merged = mergeListedChildren(
      existing,
      [
        { name: 'src', kind: 'directory' },
        { name: 'b.txt', kind: 'file' },
      ],
      '',
      gitignore,
    );
    expect(merged.map((node) => node.path)).toEqual(['src', 'b.txt']);
    expect(merged[0].children).toEqual([{ name: 'a.ts', path: 'src/a.ts', kind: 'file' }]);
  });

  it('gives a new directory empty children and leaves shallow dirs unloaded', () => {
    const merged = mergeListedChildren(
      [],
      [
        { name: 'lib', kind: 'directory' },
        { name: 'node_modules', kind: 'directory' },
      ],
      '',
      gitignore,
    );
    expect(merged.find((node) => node.name === 'lib')?.children).toEqual([]);
    expect(merged.find((node) => node.name === 'node_modules')?.children).toBeUndefined();
  });

  it('marks gitignored names', () => {
    const matcher = createGitIgnoreMatcher(parseGitignore('*.log\n'), true);
    const merged = mergeListedChildren([], [{ name: 'debug.log', kind: 'file' }], 'src', matcher);
    expect(merged[0]).toMatchObject({ path: 'src/debug.log', ignored: true });
  });
});

describe('omitTreeChild', () => {
  it('removes a nested file and keeps the rest of the branch', () => {
    const tree: FsNode[] = [
      dir('src', 'src', [
        { name: 'a.ts', path: 'src/a.ts', kind: 'file' },
        { name: 'b.ts', path: 'src/b.ts', kind: 'file' },
      ]),
    ];
    const next = omitTreeChild(tree, 'src', 'a.ts');
    expect(next[0].children?.map((node) => node.path)).toEqual(['src/b.ts']);
  });
});

describe('rewriteMovedNode', () => {
  it('rewrites a directory and its loaded descendants', () => {
    const node = dir('lib', 'src/lib', [{ name: 'a.ts', path: 'src/lib/a.ts', kind: 'file' }]);
    const moved = rewriteMovedNode(node, 'pkg/lib', gitignore);
    expect(moved.path).toBe('pkg/lib');
    expect(moved.children?.[0].path).toBe('pkg/lib/a.ts');
  });

  it('replaces the moved node without dropping a sibling branch', () => {
    const tree: FsNode[] = [
      dir('pkg', 'pkg', [dir('lib', 'pkg/lib', [])]),
      dir('src', 'src', [
        dir('lib', 'src/lib', [{ name: 'a.ts', path: 'src/lib/a.ts', kind: 'file' }]),
        { name: 'keep.ts', path: 'src/keep.ts', kind: 'file' },
      ]),
    ];
    const moved = rewriteMovedNode(tree[1].children![0], 'pkg/lib', gitignore);
    const next = replaceTreeNode(omitTreeChild(tree, 'src', 'lib'), 'pkg/lib', moved);
    expect(next.find((node) => node.path === 'src')?.children?.map((node) => node.path)).toEqual(['src/keep.ts']);
    expect(next.find((node) => node.path === 'pkg')?.children?.[0].children?.[0].path).toBe('pkg/lib/a.ts');
  });
});
