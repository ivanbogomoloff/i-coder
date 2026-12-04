import { describe, expect, it, vi } from 'vitest';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from './workspace';
import { listTreeChildNames, walkVisibleTree } from './visible-tree';

function fsWithList(
  list: (rel: string) => Promise<{ name: string; kind: 'file' | 'directory' }[]>,
): ProjectFs {
  return {
    backend: 'fsa',
    name: 'proj',
    gitignore: emptyGitIgnoreMatcher(),
    setGitIgnore() {},
    listDir: async () => [],
    listChildNames: list,
    walkTree: async () => [],
    readFile: async () => '',
    writeFile: async () => {},
    createFile: async () => {},
    createDirectory: async () => {},
    deleteFile: async () => {},
    deleteEntry: async () => {},
    renameFile: async () => {},
    copyEntry: async () => {},
    moveEntry: async () => {},
    entryKind: async () => 'file',
    exists: async () => false,
    uniqueChildPath: async () => '',
    search: async () => [],
    applyPatch: async () => {},
    listPaths: async () => [],
  };
}

describe('listTreeChildNames', () => {
  it('returns [] when the directory is not readable', async () => {
    const err = new DOMException(
      'An attempt was made to write to a file or directory which could not be modified due to the state of the underlying filesystem.',
      'NoModificationAllowedError',
    );
    const fs = fsWithList(async () => {
      throw err;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(listTreeChildNames(fs, 'api/public/supplier')).resolves.toEqual([]);
    warn.mockRestore();
  });
});

describe('walkVisibleTree', () => {
  it('keeps opening when a child directory cannot be listed', async () => {
    const fs = fsWithList(async (rel) => {
      if (rel === '') {
        return [
          { name: 'readme.md', kind: 'file' },
          { name: 'locked', kind: 'directory' },
        ];
      }
      if (rel === 'locked') {
        throw new DOMException(
          'An attempt was made to write to a file or directory which could not be modified due to the state of the underlying filesystem.',
          'NoModificationAllowedError',
        );
      }
      return [];
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tree = await walkVisibleTree(fs, emptyGitIgnoreMatcher(), 4);
    warn.mockRestore();
    expect(tree.map((n) => n.path)).toEqual(['locked', 'readme.md']);
    expect(tree.find((n) => n.path === 'locked')?.children).toEqual([]);
  });

  it('depth 1 lists only direct children and does not read subdirectories', async () => {
    const listed: string[] = [];
    const fs = fsWithList(async (rel) => {
      listed.push(rel);
      if (rel === '') {
        return [
          { name: 'src', kind: 'directory' },
          { name: 'node_modules', kind: 'directory' },
          { name: 'readme.md', kind: 'file' },
        ];
      }
      return [{ name: 'deep', kind: 'directory' }];
    });
    const tree = await walkVisibleTree(fs, emptyGitIgnoreMatcher(), 1);
    expect(listed).toEqual(['']);
    expect(tree.map((n) => n.path)).toEqual(['node_modules', 'src', 'readme.md']);
    expect(tree.find((n) => n.path === 'src')?.children).toBeUndefined();
    expect(tree.find((n) => n.path === 'node_modules')?.children).toBeUndefined();
  });

  it('depth 1 on a subdirectory lists only its direct children', async () => {
    const listed: string[] = [];
    const fs = fsWithList(async (rel) => {
      listed.push(rel);
      if (rel === 'src') return [{ name: 'lib', kind: 'directory' }];
      return [];
    });
    const tree = await walkVisibleTree(fs, emptyGitIgnoreMatcher(), 1, 'src', 0);
    expect(listed).toEqual(['src']);
    expect(tree.map((n) => n.path)).toEqual(['src/lib']);
    expect(tree[0].children).toBeUndefined();
  });
});
