import { describe, expect, it, vi } from 'vitest';
import type { AnyWorkspaceFs } from '../fs/store';
import type { OpenFile } from '../fs/editor';
import type { GitIgnoreMatcher } from './gitignore';
import { collectSelectiveContext } from './context';

function makeFs(readFile: (path: string) => Promise<string>, gitignore: GitIgnoreMatcher | null = null) {
  return {
    entryKind: vi.fn(async () => 'file' as const),
    readFile: vi.fn(readFile),
    gitignore,
  } as unknown as AnyWorkspaceFs;
}

function openFile(path: string, content: string): OpenFile {
  return { path, content, dirty: false, encoding: 'utf-8', eol: 'lf' };
}

describe('collectSelectiveContext: open editor tabs', () => {
  it('lists open tabs by path only and never reads their bodies', async () => {
    const fs = makeFs(async () => 'SHOULD_NOT_BE_READ');
    const res = await collectSelectiveContext({
      fs,
      openFiles: [openFile('a.ts', 'OPEN_BODY_TOKEN')],
      openTabPaths: ['a.ts'],
      mentions: [],
      gitignore: null,
    });

    expect(res.openFiles).toEqual([{ path: 'a.ts' }]);
    expect(res.attachedFiles).toEqual([]);
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(JSON.stringify(res)).not.toContain('OPEN_BODY_TOKEN');
  });

  it('does not add open tabs to contextItems (panel shows only what is sent with bodies)', async () => {
    const fs = makeFs(async () => 'x');
    const res = await collectSelectiveContext({
      fs,
      openFiles: [openFile('a.ts', 'x')],
      openTabPaths: ['a.ts'],
      mentions: [],
      gitignore: null,
    });

    expect(res.contextItems).toEqual([{ path: '.', kind: 'tree', status: 'ok' }]);
  });

  it('skips non-tab, binary and gitignored open files', async () => {
    const gitignore = { ignores: (p: string) => p === 'ignored.ts' } as unknown as GitIgnoreMatcher;
    const fs = makeFs(async () => 'x', gitignore);
    const res = await collectSelectiveContext({
      fs,
      openFiles: [
        openFile('a.ts', 'x'),
        openFile('closed.ts', 'x'),
        openFile('logo.png', 'x'),
        openFile('ignored.ts', 'x'),
      ],
      openTabPaths: ['a.ts', 'logo.png', 'ignored.ts'],
      mentions: [],
      gitignore,
    });

    expect(res.openFiles).toEqual([{ path: 'a.ts' }]);
  });

  it('a mentioned file is attached with body and not duplicated as an open-tab path', async () => {
    const fs = makeFs(async () => 'MENTION_BODY');
    const res = await collectSelectiveContext({
      fs,
      openFiles: [openFile('a.ts', 'OPEN_BODY')],
      openTabPaths: ['a.ts'],
      mentions: [{ path: 'a.ts' }],
      gitignore: null,
    });

    expect(res.openFiles).toEqual([]);
    expect(res.attachedFiles.map((f) => f.path)).toEqual(['a.ts']);
    expect(res.attachedFiles[0]?.content).toContain('MENTION_BODY');
    expect(fs.readFile).toHaveBeenCalledTimes(1);
  });
});
