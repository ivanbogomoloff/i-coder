import { describe, expect, it } from 'vitest';
import type { FsNode } from './workspace';
import { filterTreeByName, filterTreeByPaths } from './tree-filter';
import { isTreeIgnored } from './visible-tree';
import { createGitIgnoreMatcher, parseGitignore } from '../llm/gitignore';

const tree: FsNode[] = [
  {
    name: 'src',
    path: 'src',
    kind: 'directory',
    children: [
      { name: 'a.ts', path: 'src/a.ts', kind: 'file' },
      { name: 'b.ts', path: 'src/b.ts', kind: 'file' },
    ],
  },
  { name: 'readme.md', path: 'readme.md', kind: 'file' },
];

describe('filterTreeByPaths', () => {
  it('keeps ancestor directories of changed files', () => {
    const filtered = filterTreeByPaths(tree, new Set(['src/b.ts']));
    expect(filtered.map((n) => n.path)).toEqual(['src']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['src/b.ts']);
  });

  it('adds a changed path that is not loaded in the tree', () => {
    const filtered = filterTreeByPaths(tree, new Set(['vendor/lib.js']));
    expect(filtered.some((n) => n.path === 'vendor')).toBe(true);
    const vendor = filtered.find((n) => n.path === 'vendor');
    expect(vendor?.children?.map((n) => n.path)).toEqual(['vendor/lib.js']);
  });
});

describe('filterTreeByName', () => {
  it('returns the same tree for a blank query', () => {
    expect(filterTreeByName(tree, '  ')).toBe(tree);
  });

  it('matches file names case-insensitively and is not whole-word', () => {
    expect(filterTreeByName(tree, 'README').map((n) => n.path)).toEqual(['readme.md']);
    expect(filterTreeByName(tree, 'ead').map((n) => n.path)).toEqual(['readme.md']);
  });

  it('keeps ancestor directories of a matching file and drops siblings', () => {
    const filtered = filterTreeByName(tree, 'b.ts');
    expect(filtered.map((n) => n.path)).toEqual(['src']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['src/b.ts']);
  });

  it('keeps a matching directory and still filters its children', () => {
    const nodes: FsNode[] = [
      {
        name: 'vendor',
        path: 'vendor',
        kind: 'directory',
        children: [
          { name: 'lib.js', path: 'vendor/lib.js', kind: 'file' },
          { name: 'vendor-map.json', path: 'vendor/vendor-map.json', kind: 'file' },
        ],
      },
      {
        name: 'src',
        path: 'src',
        kind: 'directory',
        children: [{ name: 'a.ts', path: 'src/a.ts', kind: 'file' }],
      },
    ];
    const filtered = filterTreeByName(nodes, 'vendor');
    expect(filtered.map((n) => n.path)).toEqual(['vendor']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['vendor/vendor-map.json']);
  });

  it('shows an unloaded directory only when its own name matches', () => {
    const nodes: FsNode[] = [
      { name: 'Vendor', path: 'Vendor', kind: 'directory' },
      { name: 'src', path: 'src', kind: 'directory' },
    ];
    expect(filterTreeByName(nodes, 'vend').map((n) => n.path)).toEqual(['Vendor']);
  });
});

describe('isTreeIgnored', () => {
  const matcher = createGitIgnoreMatcher(parseGitignore('*.log\n'), true);

  it('dims gitignore matches, .git and node_modules', () => {
    expect(isTreeIgnored('notes.log', false, matcher)).toBe(true);
    expect(isTreeIgnored('src/a.ts', false, matcher)).toBe(false);
    expect(isTreeIgnored('.git', true, matcher)).toBe(true);
    expect(isTreeIgnored('.git/HEAD', false, matcher)).toBe(true);
    expect(isTreeIgnored('node_modules/leftpad', true, matcher)).toBe(true);
  });
});
