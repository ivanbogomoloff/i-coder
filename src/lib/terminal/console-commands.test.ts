import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import {
  consoleCat,
  consoleEcho,
  consoleLs,
  consoleTail,
  isShellCommandLine,
  makeConsoleBindings,
  resolveConsolePath,
  runShellCommandLine,
  splitShellArgs,
} from './console-commands';

function fakeFs(opts: {
  children?: Record<string, { name: string; path: string; kind: 'file' | 'directory' }[]>;
  content?: Record<string, string>;
  kind?: Record<string, 'file' | 'directory'>;
}): ProjectFs {
  const children = opts.children ?? {};
  const content = opts.content ?? {};
  const kind = opts.kind ?? {};
  return {
    backend: 'idb',
    name: 'test',
    gitignore: emptyGitIgnoreMatcher(),
    setGitIgnore() {},
    listDir: async (rel = '') => children[rel] ?? [],
    listChildNames: async (rel = '') =>
      (children[rel] ?? []).map((c) => ({ name: c.name, kind: c.kind })),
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
      if (kind[rel]) return kind[rel];
      if (content[rel] != null) return 'file';
      if (children[rel]) return 'directory';
      throw new Error('missing');
    },
    exists: async (rel) => Boolean(kind[rel] || content[rel] != null || children[rel]),
    uniqueChildPath: async () => '',
    search: async () => [],
    applyPatch: async () => {},
    listPaths: async () => [],
  };
}

describe('isShellCommandLine', () => {
  it('accepts bare workspace commands', () => {
    expect(isShellCommandLine('ls')).toBe(true);
    expect(isShellCommandLine('ls src')).toBe(true);
    expect(isShellCommandLine('files')).toBe(true);
    expect(isShellCommandLine('cat a.ts')).toBe(true);
    expect(isShellCommandLine('tail -n 2 a.ts')).toBe(true);
    expect(isShellCommandLine('echo hi')).toBe(true);
    expect(isShellCommandLine('git status')).toBe(true);
  });

  it('rejects JS expressions', () => {
    expect(isShellCommandLine('ls()')).toBe(false);
    expect(isShellCommandLine('await ls()')).toBe(false);
    expect(isShellCommandLine('const x = 1')).toBe(false);
    expect(isShellCommandLine('1 + 1')).toBe(false);
  });
});

describe('splitShellArgs', () => {
  it('splits quotes', () => {
    expect(splitShellArgs(`echo "a b" 'c d'`)).toEqual(['echo', 'a b', 'c d']);
  });
});

describe('resolveConsolePath', () => {
  it('maps empty and . to currentDir', () => {
    expect(resolveConsolePath('src', '')).toBe('src');
    expect(resolveConsolePath('src', '.')).toBe('src');
  });

  it('keeps workspace-relative paths', () => {
    expect(resolveConsolePath('src', 'client/a.ts')).toBe('client/a.ts');
  });

  it('resolves .. from currentDir and rejects leaving root', () => {
    expect(resolveConsolePath('src/lib', '../x')).toBe('src/x');
    expect(() => resolveConsolePath('', '..')).toThrow(/leaves the project root/);
    expect(() => resolveConsolePath('src', '/abs')).toThrow(/must be relative/);
  });
});

describe('console file commands', () => {
  const fs = fakeFs({
    kind: { src: 'directory', 'src/a.ts': 'file' },
    children: {
      src: [
        { name: 'a.ts', path: 'src/a.ts', kind: 'file' },
        { name: 'nested', path: 'src/nested', kind: 'directory' },
      ],
    },
    content: {
      'src/a.ts': '1\n2\n3\n4\n5\n',
    },
  });

  it('lists names with trailing slash for directories', async () => {
    expect(await consoleLs(fs, '', 'src')).toBe('a.ts\nnested/');
  });

  it('cats and tails a file', async () => {
    expect(await consoleCat(fs, 'src', 'src/a.ts')).toContain('1\n2');
    expect(await consoleTail(fs, '', 'src/a.ts', 2)).toBe('4\n5');
  });

  it('echo joins args', () => {
    expect(consoleEcho('a', 1)).toBe('a 1');
  });

  it('runs shell lines through bindings without listing until called', async () => {
    const listDir = vi.fn(async () => [
      { name: 'a.ts', path: 'src/a.ts', kind: 'file' as const },
    ]);
    const project = { ...fs, listDir } as ProjectFs;
    const bindings = makeConsoleBindings(project, 'src', 'src/a.ts');
    expect(listDir).not.toHaveBeenCalled();
    expect(await runShellCommandLine('ls', bindings)).toBe('a.ts');
    expect(listDir).toHaveBeenCalledWith('src');
  });
});

describe('makeConsoleBindings files', () => {
  beforeEach(() => {});

  it('lists one directory lazily', async () => {
    const listDir = vi.fn(async () => [
      { name: 'a.ts', path: 'src/a.ts', kind: 'file' as const },
      { name: 'nested', path: 'src/nested', kind: 'directory' as const },
    ]);
    const fs = {
      ...fakeFs({ kind: { src: 'directory' } }),
      listDir,
    } as ProjectFs;
    const bindings = makeConsoleBindings(fs, 'src', '');
    expect(listDir).not.toHaveBeenCalled();
    expect(await bindings.files()).toEqual([{ name: 'a.ts', path: 'src/a.ts', ext: 'ts' }]);
    expect(listDir).toHaveBeenCalledTimes(1);
  });
});
