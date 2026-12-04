import { describe, expect, it, vi } from 'vitest';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import type { FsNode } from '../fs/workspace';
import {
  listFilesInDir,
  makeAutomationFiles,
  makeAutomationReadFile,
  resolveAutomationTarget,
  toAutomationFileInfo,
} from './files';

function fakeFs(opts: {
  kind?: Record<string, 'file' | 'directory'>;
  children?: Record<string, FsNode[]>;
  content?: Record<string, string>;
}): ProjectFs {
  const kind = opts.kind ?? {};
  const children = opts.children ?? {};
  const content = opts.content ?? {};
  return {
    backend: 'idb',
    name: 'test',
    gitignore: emptyGitIgnoreMatcher(),
    setGitIgnore() {},
    listDir: async (rel = '') => children[rel] ?? [],
    listChildNames: async () => [],
    walkTree: async () => [],
    readFile: async (path) => {
      const text = content[path];
      if (text == null) throw new Error(`missing ${path}`);
      return text;
    },
    writeFile: async () => {},
    createFile: async () => {},
    createDirectory: async () => {},
    deleteFile: async () => {},
    deleteEntry: async () => {},
    renameFile: async () => {},
    copyEntry: async () => {},
    moveEntry: async () => {},
    entryKind: async (rel) => {
      const k = kind[rel];
      if (!k) throw new Error('missing');
      return k;
    },
    exists: async () => true,
    uniqueChildPath: async () => '',
    search: async () => [],
    applyPatch: async () => {},
    listPaths: async () => [],
  };
}

describe('toAutomationFileInfo', () => {
  it('splits name, path and ext', () => {
    expect(toAutomationFileInfo('src/a.php')).toEqual({
      name: 'a.php',
      path: 'src/a.php',
      ext: 'php',
    });
    expect(toAutomationFileInfo('Makefile')).toEqual({
      name: 'Makefile',
      path: 'Makefile',
      ext: '',
    });
  });
});

describe('resolveAutomationTarget', () => {
  it('keeps directory path and clears currentFile', () => {
    expect(resolveAutomationTarget('tests', 'directory')).toEqual({
      currentDir: 'tests',
      currentFile: '',
    });
    expect(resolveAutomationTarget('', 'directory')).toEqual({
      currentDir: '',
      currentFile: '',
    });
  });

  it('splits a nested file into parent dir and file', () => {
    expect(resolveAutomationTarget('tests/CalculatorTest.php', 'file')).toEqual({
      currentDir: 'tests',
      currentFile: 'tests/CalculatorTest.php',
    });
  });

  it('uses empty currentDir for a root-level file', () => {
    expect(resolveAutomationTarget('composer.json', 'file')).toEqual({
      currentDir: '',
      currentFile: 'composer.json',
    });
  });
});

describe('listFilesInDir', () => {
  it('returns a single file when path is a file', async () => {
    const fs = fakeFs({ kind: { 'src/a.ts': 'file' } });
    expect(await listFilesInDir(fs, 'src/a.ts')).toEqual([
      { name: 'a.ts', path: 'src/a.ts', ext: 'ts' },
    ]);
  });

  it('lists only direct file children, not nested dirs', async () => {
    const listDir = vi.fn(async (rel = '') => {
      if (rel === 'src') {
        return [
          { name: 'a.ts', path: 'src/a.ts', kind: 'file' as const },
          { name: 'nested', path: 'src/nested', kind: 'directory' as const },
        ];
      }
      return [{ name: 'b.js', path: 'src/nested/b.js', kind: 'file' as const }];
    });
    const fs = {
      ...fakeFs({ kind: { src: 'directory' } }),
      listDir,
    } as ProjectFs;
    expect(await listFilesInDir(fs, 'src')).toEqual([
      { name: 'a.ts', path: 'src/a.ts', ext: 'ts' },
    ]);
    expect(listDir).toHaveBeenCalledTimes(1);
    expect(listDir).toHaveBeenCalledWith('src');
  });
});

describe('makeAutomationFiles', () => {
  it('defaults to currentDir and stays lazy until called', async () => {
    const listDir = vi.fn(async () => [
      { name: 'a.ts', path: 'src/a.ts', kind: 'file' as const },
    ]);
    const fs = {
      ...fakeFs({ kind: { src: 'directory' } }),
      listDir,
    } as ProjectFs;
    const files = makeAutomationFiles(fs, 'src');
    expect(listDir).not.toHaveBeenCalled();
    expect(await files()).toEqual([{ name: 'a.ts', path: 'src/a.ts', ext: 'ts' }]);
    expect(listDir).toHaveBeenCalledWith('src');
  });
});

describe('makeAutomationReadFile', () => {
  it('reads via ProjectFs', async () => {
    const fs = fakeFs({ content: { 'a.txt': 'hello' } });
    const readFile = makeAutomationReadFile(fs);
    expect(await readFile('a.txt')).toBe('hello');
  });
});
