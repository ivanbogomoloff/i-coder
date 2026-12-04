import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import { runJsInMemory } from './js-run';

const emitToast = vi.fn();
const requestOpenChat = vi.fn();
vi.mock('../toast', async () => {
  const actual = await vi.importActual<typeof import('../toast')>('../toast');
  return {
    ...actual,
    emitToast: (...args: unknown[]) => emitToast(...args),
  };
});
vi.mock('../stores/chat-sessions', async () => {
  const actual = await vi.importActual<typeof import('../stores/chat-sessions')>(
    '../stores/chat-sessions',
  );
  return {
    ...actual,
    requestOpenChat: (...args: unknown[]) => requestOpenChat(...args),
  };
});

function fakeFs(
  files: Record<string, string>,
  kind: Record<string, 'file' | 'directory'> = {},
  children: Record<string, { name: string; path: string; kind: 'file' | 'directory' }[]> = {},
): ProjectFs {
  return {
    backend: 'idb',
    name: 'test',
    gitignore: emptyGitIgnoreMatcher(),
    setGitIgnore() {},
    listDir: async (rel = '') => children[rel] ?? [],
    listChildNames: async () => [],
    walkTree: async () => [],
    readFile: async (path) => {
      const text = files[path];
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
      if (files[rel] != null) return 'file';
      throw new Error('missing');
    },
    exists: async () => true,
    uniqueChildPath: async () => '',
    search: async () => [],
    applyPatch: async () => {},
    listPaths: async () => [],
  };
}

describe('runJsInMemory', () => {
  beforeEach(() => {
    emitToast.mockClear();
    requestOpenChat.mockClear();
  });

  it('passes currentDir, currentFile, lazy files and readFile', async () => {
    const listDir = vi.fn(async () => [
      { name: 'a.php', path: 'src/a.php', kind: 'file' as const },
      { name: 'b.txt', path: 'src/b.txt', kind: 'file' as const },
    ]);
    const fs = {
      ...fakeFs(
        { 'src/a.php': '<?php', 'src/b.txt': 'hi' },
        { src: 'directory', 'src/a.php': 'file', 'src/b.txt': 'file' },
      ),
      listDir,
    } as ProjectFs;
    const result = await runJsInMemory({
      fs,
      script: {
        mode: 'inline',
        script:
          'const listed = await files(); const text = await readFile(listed[0].path); return { currentDir, currentFile, currentClass, currentMethod, n: listed.length, text, ext: listed[0].ext }',
        scriptPath: '',
      },
      currentDir: 'src',
      currentFile: 'src/a.php',
      editorContext: {
        currentSelectionText: 'x',
        currentCaretLineText: 'line',
        currentClass: 'Calc',
        currentMethod: 'add',
        caretIndex: 1,
      },
    });
    expect(listDir).toHaveBeenCalledWith('src');
    expect(result.error).toBeNull();
    expect(result.result).toEqual({
      currentDir: 'src',
      currentFile: 'src/a.php',
      currentClass: 'Calc',
      currentMethod: 'add',
      n: 2,
      text: '<?php',
      ext: 'php',
    });
  });

  it('does not list files until files() is called', async () => {
    const listDir = vi.fn(async () => []);
    const fs = {
      ...fakeFs({}, { src: 'directory' }),
      listDir,
    } as ProjectFs;
    const result = await runJsInMemory({
      fs,
      script: {
        mode: 'inline',
        script: 'return { currentDir, currentFile }',
        scriptPath: '',
      },
      currentDir: 'src',
      currentFile: '',
    });
    expect(result.error).toBeNull();
    expect(result.result).toEqual({ currentDir: 'src', currentFile: '' });
    expect(listDir).not.toHaveBeenCalled();
  });

  it('passes empty currentFile for a folder launch', async () => {
    const result = await runJsInMemory({
      fs: fakeFs({}, {}),
      script: {
        mode: 'inline',
        script: 'return { currentDir, currentFile }',
        scriptPath: '',
      },
      currentDir: 'src',
      currentFile: '',
    });
    expect(result.error).toBeNull();
    expect(result.result).toEqual({ currentDir: 'src', currentFile: '' });
  });

  it('captures console.log and exceptions', async () => {
    const ok = await runJsInMemory({
      fs: fakeFs({}, {}),
      script: { mode: 'inline', script: 'console.log("hi"); return 1', scriptPath: '' },
      currentDir: 'x',
      currentFile: '',
    });
    expect(ok.logs.some((l) => l.includes('hi'))).toBe(true);
    expect(ok.result).toBe(1);

    const fail = await runJsInMemory({
      fs: fakeFs({}, {}),
      script: { mode: 'inline', script: 'throw new Error("boom")', scriptPath: '' },
      currentDir: 'x',
      currentFile: '',
    });
    expect(fail.error).toBe('boom');
  });

  it('reads a .js file through ProjectFs and rejects other extensions', async () => {
    const readFile = vi.fn(async () => 'return currentDir');
    const fs = { ...fakeFs({}), readFile } as ProjectFs;
    const ok = await runJsInMemory({
      fs,
      script: { mode: 'file', script: '', scriptPath: 'tools/run.js' },
      currentDir: 'src',
      currentFile: '',
    });
    expect(readFile).toHaveBeenCalledWith('tools/run.js');
    expect(ok.result).toBe('src');

    const bad = await runJsInMemory({
      fs,
      script: { mode: 'file', script: '', scriptPath: 'tools/run.sh' },
      currentDir: 'src',
      currentFile: '',
    });
    expect(bad.error).toMatch(/\.js/);
  });

  it('exposes toast binding', async () => {
    const result = await runJsInMemory({
      fs: fakeFs({}, {}),
      script: {
        mode: 'inline',
        script:
          "toast('ok', { variant: 'error', sticky: true, durationMs: 1000, position: 'top-right' }); return 0",
        scriptPath: '',
      },
      currentDir: 'x',
      currentFile: '',
    });
    expect(result.error).toBeNull();
    expect(emitToast).toHaveBeenCalledWith('ok', {
      variant: 'error',
      sticky: true,
      durationMs: 1000,
      position: 'top-right',
    });
  });

  it('exposes openChat binding', async () => {
    const result = await runJsInMemory({
      fs: fakeFs({}, {}),
      script: {
        mode: 'inline',
        script: "openChat('Сделай рефакторинг', 'Рефакторинг'); return 0",
        scriptPath: '',
      },
      currentDir: 'x',
      currentFile: '',
    });
    expect(result.error).toBeNull();
    expect(requestOpenChat).toHaveBeenCalledWith('Сделай рефакторинг', 'Рефакторинг');
  });
});
