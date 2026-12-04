import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import { activeTerminalId, terminalTabs } from './sessions';
import {
  appendConsoleRun,
  clearConsoleSessions,
  evalConsoleInput,
  extractDeclaredNames,
  getConsoleLines,
  getConsoleScope,
  openConsole,
  rewriteTopLevelDecls,
} from './console';

const workspace = vi.hoisted(() => ({
  fs: null as ProjectFs | null,
}));

vi.mock('../fs/store', () => ({
  getWorkspace: () => workspace.fs,
}));

vi.mock('../fs/editor', () => ({
  getActiveFilePath: () => null,
}));

vi.mock('../automation/editor-context', () => ({
  buildEditorContext: async () => ({
    currentSelectionText: '',
    currentCaretLineText: '',
    currentClass: '',
    currentMethod: '',
    caretIndex: -1,
  }),
}));

vi.mock('../git/repo', async () => {
  const actual = await vi.importActual<typeof import('../git/repo')>('../git/repo');
  return {
    ...actual,
    hasGitStore: { subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
  };
});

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
      if (kind[rel]) return kind[rel];
      if (content[rel] != null) return 'file';
      if (children[rel]) return 'directory';
      throw new Error('missing');
    },
    exists: async () => false,
    uniqueChildPath: async () => '',
    search: async () => [],
    applyPatch: async () => {},
    listPaths: async () => [],
  };
}

beforeEach(() => {
  clearConsoleSessions();
  terminalTabs.set([]);
  activeTerminalId.set(null);
  workspace.fs = null;
});

describe('openConsole', () => {
  it('adds a console tab and selects it', () => {
    const id = openConsole({ title: 'Echo path' });
    const tabs = get(terminalTabs);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.kind).toBe('console');
    expect(tabs[0]?.title).toBe('Echo path');
    expect(get(activeTerminalId)).toBe(id);
    expect(getConsoleLines(id).some((l) => l.kind === 'system')).toBe(true);
  });
});

describe('appendConsoleRun', () => {
  it('keeps currentDir and currentFile in scope and prints result', () => {
    const id = openConsole({ title: 'A' });
    appendConsoleRun(
      id,
      { logs: ['hi', '[warn] careful'], result: { ok: true }, error: null },
      {
        currentDir: 'src',
        currentFile: 'src/a.php',
        currentSelectionText: '',
        currentCaretLineText: '',
        currentClass: '',
        currentMethod: '',
      },
    );
    const scope = getConsoleScope(id);
    expect(scope.currentDir).toBe('src');
    expect(scope.currentFile).toBe('src/a.php');
    const lines = getConsoleLines(id);
    expect(lines.some((l) => l.kind === 'system' && l.text.includes('src/a.php'))).toBe(true);
    expect(lines.some((l) => l.kind === 'log' && l.text === 'hi')).toBe(true);
    expect(lines.some((l) => l.kind === 'warn' && l.text === 'careful')).toBe(true);
    expect(lines.some((l) => l.kind === 'result' && l.text.includes('"ok"'))).toBe(true);
  });

  it('prints errors', () => {
    const id = openConsole();
    appendConsoleRun(
      id,
      { logs: [], result: undefined, error: 'boom' },
      {
        currentDir: 'x',
        currentFile: '',
        currentSelectionText: '',
        currentCaretLineText: '',
        currentClass: '',
        currentMethod: '',
      },
    );
    expect(getConsoleLines(id).some((l) => l.kind === 'error' && l.text === 'boom')).toBe(true);
  });
});

describe('rewrite helpers', () => {
  it('extracts top-level names and leaves for-of alone', () => {
    expect(extractDeclaredNames('const t = 1')).toEqual(['t']);
    expect(extractDeclaredNames('let a = 1\nfunction foo() {}\nclass Bar {}')).toEqual([
      'a',
      'foo',
      'Bar',
    ]);
    expect(extractDeclaredNames('for (const x of [1]) {}')).toEqual([]);
  });

  it('rewrites top-level decls to assignments', () => {
    expect(rewriteTopLevelDecls('const t = 1')).toBe('t = 1');
    expect(rewriteTopLevelDecls('async function foo() {}')).toBe(
      'foo = async function foo() {}',
    );
    expect(rewriteTopLevelDecls('for (const x of [1]) {}')).toBe('for (const x of [1]) {}');
  });
});

describe('evalConsoleInput', () => {
  it('evaluates JS and workspace helpers against the open project', async () => {
    workspace.fs = fakeFs({
      kind: { '': 'directory', 'demo.http': 'file' },
      children: {
        '': [{ name: 'demo.http', path: 'demo.http', kind: 'file' }],
      },
      content: { 'demo.http': 'content:demo.http' },
    });
    const id = openConsole();
    appendConsoleRun(
      id,
      { logs: [], result: 1, error: null },
      {
        currentDir: '',
        currentFile: 'demo.http',
        currentSelectionText: '',
        currentCaretLineText: '',
        currentClass: '',
        currentMethod: '',
      },
    );
    await evalConsoleInput(id, '1 + 1');
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text === '2')).toBe(true);

    await evalConsoleInput(id, 'currentFile');
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text === 'demo.http')).toBe(true);

    await evalConsoleInput(id, 'await readFile(currentFile)');
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text === 'content:demo.http')).toBe(
      true,
    );
  });

  it('runs shell ls without preloading files', async () => {
    const listDir = vi.fn(async () => [
      { name: 'a.ts', path: 'a.ts', kind: 'file' as const },
    ]);
    workspace.fs = {
      ...fakeFs({ kind: { '': 'directory' } }),
      listDir,
    } as ProjectFs;
    const id = openConsole();
    expect(listDir).not.toHaveBeenCalled();
    await evalConsoleInput(id, 'ls');
    expect(listDir).toHaveBeenCalled();
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text.includes('a.ts'))).toBe(
      true,
    );
  });

  it('prints eval errors', async () => {
    const id = openConsole();
    await evalConsoleInput(id, 'throw new Error("nope")');
    expect(getConsoleLines(id).some((l) => l.kind === 'error' && l.text.includes('nope'))).toBe(true);
  });

  it('captures console.log/warn/error into the panel', async () => {
    const id = openConsole();
    await evalConsoleInput(id, "console.log('hi')");
    expect(getConsoleLines(id).some((l) => l.kind === 'log' && l.text === 'hi')).toBe(true);
    expect(
      getConsoleLines(id).some((l) => l.kind === 'result' && l.text === 'undefined'),
    ).toBe(false);

    await evalConsoleInput(id, "console.warn('x')");
    expect(getConsoleLines(id).some((l) => l.kind === 'warn' && l.text === 'x')).toBe(true);

    await evalConsoleInput(id, "console.error('y')");
    expect(getConsoleLines(id).some((l) => l.kind === 'error' && l.text === 'y')).toBe(true);
  });

  it('does not print undefined result for statement-only console.log', async () => {
    const id = openConsole();
    await evalConsoleInput(id, "console.log('only');");
    const lines = getConsoleLines(id);
    const afterInput = lines.slice(lines.findIndex((l) => l.kind === 'input' && l.text.includes('only')));
    expect(afterInput.some((l) => l.kind === 'log' && l.text === 'only')).toBe(true);
    expect(afterInput.some((l) => l.kind === 'result')).toBe(false);
  });

  it('prints log and result for statement with return', async () => {
    const id = openConsole();
    await evalConsoleInput(id, "console.log('a'); return 42");
    const lines = getConsoleLines(id);
    expect(lines.some((l) => l.kind === 'log' && l.text === 'a')).toBe(true);
    expect(lines.some((l) => l.kind === 'result' && l.text === '42')).toBe(true);
  });

  it('persists const across inputs for console.log and expressions', async () => {
    const id = openConsole();
    await evalConsoleInput(id, 'const t = 1');
    await evalConsoleInput(id, 'console.log(t)');
    expect(getConsoleLines(id).some((l) => l.kind === 'log' && l.text === '1')).toBe(true);

    await evalConsoleInput(id, 't');
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text === '1')).toBe(true);
  });

  it('keeps env after a later error', async () => {
    const id = openConsole();
    await evalConsoleInput(id, 'const t = 1');
    await evalConsoleInput(id, 'throw new Error("nope")');
    await evalConsoleInput(id, 't');
    expect(getConsoleLines(id).some((l) => l.kind === 'result' && l.text === '1')).toBe(true);
  });
});
