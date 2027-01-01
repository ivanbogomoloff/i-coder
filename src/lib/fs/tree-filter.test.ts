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

  it('returns the same tree for a slash-only query', () => {
    expect(filterTreeByName(tree, '/')).toBe(tree);
    expect(filterTreeByName(tree, '  /  ')).toBe(tree);
  });

  it('with a trailing slash keeps a matching directory and all of its files', () => {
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
      { name: 'readme.md', path: 'readme.md', kind: 'file' },
    ];
    const filtered = filterTreeByName(nodes, 'vendor/');
    expect(filtered.map((n) => n.path)).toEqual(['vendor']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['vendor/lib.js', 'vendor/vendor-map.json']);
  });

  it('with a trailing slash hides root files and files of unmatched parents', () => {
    const nodes: FsNode[] = [
      {
        name: 'src',
        path: 'src',
        kind: 'directory',
        children: [
          { name: 'keep.ts', path: 'src/keep.ts', kind: 'file' },
          {
            name: 'vendor',
            path: 'src/vendor',
            kind: 'directory',
            children: [{ name: 'c.ts', path: 'src/vendor/c.ts', kind: 'file' }],
          },
        ],
      },
      { name: 'readme.md', path: 'readme.md', kind: 'file' },
    ];
    const filtered = filterTreeByName(nodes, 'VENDOR/');
    expect(filtered.map((n) => n.path)).toEqual(['src']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['src/vendor']);
    expect(filtered[0].children?.[0].children?.map((n) => n.path)).toEqual(['src/vendor/c.ts']);
  });

  it('with a trailing slash keeps the whole subtree of a matching directory', () => {
    const nodes: FsNode[] = [
      {
        name: 'vendor',
        path: 'vendor',
        kind: 'directory',
        children: [
          { name: 'lib.js', path: 'vendor/lib.js', kind: 'file' },
          {
            name: 'nested',
            path: 'vendor/nested',
            kind: 'directory',
            children: [{ name: 'a.ts', path: 'vendor/nested/a.ts', kind: 'file' }],
          },
          {
            name: 'vendor-old',
            path: 'vendor/vendor-old',
            kind: 'directory',
            children: [{ name: 'b.ts', path: 'vendor/vendor-old/b.ts', kind: 'file' }],
          },
        ],
      },
      {
        name: 'other',
        path: 'other',
        kind: 'directory',
        children: [{ name: 'note.md', path: 'other/note.md', kind: 'file' }],
      },
    ];
    const filtered = filterTreeByName(nodes, 'vendor/');
    expect(filtered.map((n) => n.path)).toEqual(['vendor']);
    expect(filtered[0]).toBe(nodes[0]);
    expect(filtered[0].children?.map((n) => n.path)).toEqual([
      'vendor/lib.js',
      'vendor/nested',
      'vendor/vendor-old',
    ]);
    expect(filtered[0].children?.[1].children?.map((n) => n.path)).toEqual(['vendor/nested/a.ts']);
  });

  it('with a trailing slash keeps an unloaded matching directory without children', () => {
    const nodes: FsNode[] = [
      { name: 'Vendor', path: 'Vendor', kind: 'directory' },
      { name: 'src', path: 'src', kind: 'directory' },
    ];
    const filtered = filterTreeByName(nodes, 'vend/');
    expect(filtered.map((n) => n.path)).toEqual(['Vendor']);
    expect(filtered[0].children).toBeUndefined();
  });

  const globTree: FsNode[] = [
    {
      name: 'app',
      path: 'app',
      kind: 'directory',
      children: [
        { name: 'User.php', path: 'app/User.php', kind: 'file' },
        { name: 'test.md', path: 'app/test.md', kind: 'file' },
        {
          name: 'Http',
          path: 'app/Http',
          kind: 'directory',
          children: [{ name: 'Kernel.php', path: 'app/Http/Kernel.php', kind: 'file' }],
        },
      ],
    },
    {
      name: 'lib',
      path: 'lib',
      kind: 'directory',
      children: [{ name: 'helpers.php', path: 'lib/helpers.php', kind: 'file' }],
    },
    { name: 'readme.md', path: 'readme.md', kind: 'file' },
  ];

  it('matches only direct php files for app/*.php', () => {
    const filtered = filterTreeByName(globTree, 'app/*.php');
    expect(filtered.map((n) => n.path)).toEqual(['app']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['app/User.php']);
  });

  it('matches nested php files for app/**/*.php', () => {
    const filtered = filterTreeByName(globTree, 'app/**/*.php');
    expect(filtered.map((n) => n.path)).toEqual(['app']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['app/User.php', 'app/Http']);
    expect(filtered[0].children?.[1].children?.map((n) => n.path)).toEqual(['app/Http/Kernel.php']);
  });

  it('matches php files in any folder for *.php', () => {
    const filtered = filterTreeByName(globTree, '*.php');
    expect(filtered.map((n) => n.path)).toEqual(['app', 'lib']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['app/User.php', 'app/Http']);
    expect(filtered[1].children?.map((n) => n.path)).toEqual(['lib/helpers.php']);
  });

  it('matches globs case-insensitively', () => {
    const filtered = filterTreeByName(globTree, 'APP/*.PHP');
    expect(filtered.map((n) => n.path)).toEqual(['app']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['app/User.php']);
  });

  const nestedAppTree: FsNode[] = [
    {
      name: 'laravel-demo-tmp',
      path: 'laravel-demo-tmp',
      kind: 'directory',
      children: [
        {
          name: 'app',
          path: 'laravel-demo-tmp/app',
          kind: 'directory',
          children: [
            { name: 'User.php', path: 'laravel-demo-tmp/app/User.php', kind: 'file' },
            { name: 'test.md', path: 'laravel-demo-tmp/app/test.md', kind: 'file' },
            {
              name: 'Actions',
              path: 'laravel-demo-tmp/app/Actions',
              kind: 'directory',
              children: [
                {
                  name: 'Fortify',
                  path: 'laravel-demo-tmp/app/Actions/Fortify',
                  kind: 'directory',
                  children: [
                    {
                      name: 'CreateNewUser.php',
                      path: 'laravel-demo-tmp/app/Actions/Fortify/CreateNewUser.php',
                      kind: 'file',
                    },
                    {
                      name: 'ResetUserPassword.php',
                      path: 'laravel-demo-tmp/app/Actions/Fortify/ResetUserPassword.php',
                      kind: 'file',
                    },
                  ],
                },
                {
                  name: 'Concerns',
                  path: 'laravel-demo-tmp/app/Actions/Concerns',
                  kind: 'directory',
                  children: [
                    {
                      name: 'PasswordValidationRules.php',
                      path: 'laravel-demo-tmp/app/Actions/Concerns/PasswordValidationRules.php',
                      kind: 'file',
                    },
                  ],
                },
              ],
            },
            {
              name: 'Http',
              path: 'laravel-demo-tmp/app/Http',
              kind: 'directory',
              children: [{ name: 'Kernel.php', path: 'laravel-demo-tmp/app/Http/Kernel.php', kind: 'file' }],
            },
          ],
        },
      ],
    },
    { name: 'readme.md', path: 'readme.md', kind: 'file' },
  ];

  it('with a trailing path slash keeps the whole subtree of a nested directory', () => {
    const filtered = filterTreeByName(nestedAppTree, 'app/Actions/');
    expect(filtered.map((n) => n.path)).toEqual(['laravel-demo-tmp']);
    expect(filtered[0].children?.map((n) => n.path)).toEqual(['laravel-demo-tmp/app']);
    const actions = filtered[0].children?.[0].children?.[0];
    expect(actions?.path).toBe('laravel-demo-tmp/app/Actions');
    expect(actions).toBe(nestedAppTree[0].children?.[0].children?.[2]);
    expect(actions?.children?.map((n) => n.path)).toEqual([
      'laravel-demo-tmp/app/Actions/Fortify',
      'laravel-demo-tmp/app/Actions/Concerns',
    ]);
    expect(actions?.children?.[0].children?.map((n) => n.path)).toEqual([
      'laravel-demo-tmp/app/Actions/Fortify/CreateNewUser.php',
      'laravel-demo-tmp/app/Actions/Fortify/ResetUserPassword.php',
    ]);
  });

  it('with a trailing path slash keeps a nested Fortify subtree', () => {
    const filtered = filterTreeByName(nestedAppTree, 'app/Actions/Fortify/');
    const fortify = filtered[0].children?.[0].children?.[0].children?.[0];
    expect(filtered[0].children?.[0].children?.map((n) => n.path)).toEqual(['laravel-demo-tmp/app/Actions']);
    expect(fortify?.path).toBe('laravel-demo-tmp/app/Actions/Fortify');
    expect(fortify?.children?.map((n) => n.path)).toEqual([
      'laravel-demo-tmp/app/Actions/Fortify/CreateNewUser.php',
      'laravel-demo-tmp/app/Actions/Fortify/ResetUserPassword.php',
    ]);
  });

  it('matches direct children of a nested folder for app/Actions/*', () => {
    const filtered = filterTreeByName(nestedAppTree, 'app/Actions/*');
    const actions = filtered[0].children?.[0].children?.[0];
    expect(actions?.path).toBe('laravel-demo-tmp/app/Actions');
    expect(actions?.children?.map((n) => n.path)).toEqual([
      'laravel-demo-tmp/app/Actions/Fortify',
      'laravel-demo-tmp/app/Actions/Concerns',
    ]);
    expect(actions?.children?.[0].children).toEqual([]);
    expect(actions?.children?.[1].children).toEqual([]);
  });

  it('matches php files in a nested app folder for app/*.php', () => {
    const filtered = filterTreeByName(nestedAppTree, 'app/*.php');
    expect(filtered.map((n) => n.path)).toEqual(['laravel-demo-tmp']);
    expect(filtered[0].children?.[0].children?.map((n) => n.path)).toEqual(['laravel-demo-tmp/app/User.php']);
  });

  it('matches a path substring for app/Actions', () => {
    const filtered = filterTreeByName(nestedAppTree, 'app/Actions');
    const actions = filtered[0].children?.[0].children?.[0];
    expect(actions?.path).toBe('laravel-demo-tmp/app/Actions');
    expect(actions?.children?.map((n) => n.path)).toEqual([
      'laravel-demo-tmp/app/Actions/Fortify',
      'laravel-demo-tmp/app/Actions/Concerns',
    ]);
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
