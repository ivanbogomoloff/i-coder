import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import { automationPrefs } from './prefs';
import type { AutomationScript } from './prefs';

const openConsole = vi.fn(() => 'console_1');
const appendConsoleRun = vi.fn();
const ensureUserTerminal = vi.fn(async () => ({ id: 'term_1', created: true }));
const writeTerminal = vi.fn();
const emitToast = vi.fn();
const uiUpdate = vi.fn();

vi.mock('../terminal/console', () => ({
  openConsole: (...args: unknown[]) => openConsole(...args),
  appendConsoleRun: (...args: unknown[]) => appendConsoleRun(...args),
}));

vi.mock('../terminal/sessions', () => ({
  ensureUserTerminal: (...args: unknown[]) => ensureUserTerminal(...args),
  writeTerminal: (...args: unknown[]) => writeTerminal(...args),
}));

vi.mock('../toast', () => ({
  emitToast: (...args: unknown[]) => emitToast(...args),
}));

vi.mock('../stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/app')>();
  return {
    ...actual,
    ui: { ...actual.ui, update: (...args: unknown[]) => uiUpdate(...args) },
  };
});

vi.mock('../platform/detect', () => ({
  isDesktop: () => false,
}));

const fsStub: ProjectFs = {
  backend: 'idb',
  name: 'test',
  gitignore: emptyGitIgnoreMatcher(),
  setGitIgnore() {},
  listDir: async () => [],
  listChildNames: async () => [],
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
  entryKind: async () => 'directory',
  exists: async () => true,
  uniqueChildPath: async () => '',
  search: async () => [],
  applyPatch: async () => {},
  listPaths: async () => [],
};

vi.mock('../fs/store', () => ({
  getWorkspace: () => fsStub,
}));

import { runAutomationScript } from './run';

function jsScript(body: string): AutomationScript {
  return {
    id: '1',
    target: '',
    name: 'Test',
    lang: 'js',
    mode: 'inline',
    script: body,
    scriptPath: '',
    params: [],
    scope: 'off',
    extensions: [],
    showInEditor: false,
    button: false,
  };
}

beforeEach(() => {
  openConsole.mockClear();
  appendConsoleRun.mockClear();
  ensureUserTerminal.mockClear();
  writeTerminal.mockClear();
  emitToast.mockClear();
  uiUpdate.mockClear();
  automationPrefs.set({ enabled: true, scripts: [], aiActions: [], useMakefile: false, useTaskfile: false });
});

describe('runAutomationScript JS console policy', () => {
  it('stays silent when return is not 1', async () => {
    const outcome = await runAutomationScript({
      script: jsScript('return 0'),
      projectDir: '',
    });
    expect(outcome).toEqual({ kind: 'silent' });
    expect(openConsole).not.toHaveBeenCalled();
  });

  it('opens console when script returns 1', async () => {
    const outcome = await runAutomationScript({
      script: jsScript('return 1'),
      projectDir: 'src',
    });
    expect(outcome).toEqual({ kind: 'console', shown: true });
    expect(openConsole).toHaveBeenCalled();
    expect(appendConsoleRun).toHaveBeenCalled();
    const scope = appendConsoleRun.mock.calls[0]?.[2] as {
      currentDir: string;
      currentFile: string;
    };
    expect(scope.currentDir).toBe('src');
    expect(scope.currentFile).toBe('');
  });

  it('sets currentFile when launched on a file', async () => {
    const outcome = await runAutomationScript({
      script: jsScript('return 1'),
      projectDir: 'src/a.php',
      kind: 'file',
    });
    expect(outcome).toEqual({ kind: 'console', shown: true });
    const scope = appendConsoleRun.mock.calls[0]?.[2] as {
      currentDir: string;
      currentFile: string;
    };
    expect(scope.currentDir).toBe('src');
    expect(scope.currentFile).toBe('src/a.php');
  });

  it('toasts errors without opening console', async () => {
    const outcome = await runAutomationScript({
      script: jsScript('throw new Error("boom")'),
      projectDir: '',
    });
    expect(outcome).toEqual({ kind: 'silent' });
    expect(openConsole).not.toHaveBeenCalled();
    expect(emitToast).toHaveBeenCalledWith('boom', { variant: 'error', sticky: true });
  });
});
