import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../fs/editor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../fs/editor')>();
  return { ...actual, setOpenFileContent: vi.fn(), closePathsUnder: vi.fn(), remapOpenPaths: vi.fn() };
});

vi.mock('../embedding/agent-scope', () => ({
  noteAgentWrite: vi.fn(),
  noteAgentDelete: vi.fn(),
}));

import { setOpenFileContent } from '../fs/editor';
import { noteAgentDelete, noteAgentWrite } from '../embedding/agent-scope';
import { executeXmlActions } from './xml-protocol';

function makeFs(body = 'hello\n') {
  return {
    createFile: vi.fn(async () => {}),
    readFile: vi.fn(async () => body),
    writeFile: vi.fn(async () => {}),
    exists: vi.fn(async () => true),
    deleteFile: vi.fn(async () => {}),
    deleteEntry: vi.fn(async () => {}),
    renameFile: vi.fn(async () => {}),
  } as unknown as any;
}

function ctxFor(fs: any, sessionId?: string) {
  return {
    fs,
    mode: 'agent' as const,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
    sessionId,
  };
}

describe('agent writes are deferred to the end of the run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('create_file in a run skips the immediate index and records the write', async () => {
    const fs = makeFs();
    await executeXmlActions(
      [{ type: 'create_file', path: 'src/a.ts', content: 'hello\n' }],
      ctxFor(fs, 'run-1'),
    );

    expect(setOpenFileContent).toHaveBeenCalledWith('src/a.ts', 'hello\n', { deferIndex: true });
    expect(noteAgentWrite).toHaveBeenCalledWith('run-1', fs, 'src/a.ts');
  });

  it('edit_file in a run defers the index and records the write', async () => {
    const fs = makeFs('const a = 1;\n');
    await executeXmlActions(
      [{ type: 'edit_file', path: 'src/a.ts', body: '', hunks: [{ search: 'const a = 1;', replace: 'const a = 2;' }] }],
      ctxFor(fs, 'run-2'),
    );

    expect(setOpenFileContent).toHaveBeenCalledWith('src/a.ts', 'const a = 1;\n', { deferIndex: true });
    expect(noteAgentWrite).toHaveBeenCalledWith('run-2', fs, 'src/a.ts');
  });

  it('delete_file in a run records a delete instead of removing the index right away', async () => {
    const fs = makeFs();
    await executeXmlActions([{ type: 'delete_file', path: 'src/a.ts' }], ctxFor(fs, 'run-3'));

    expect(noteAgentDelete).toHaveBeenCalledWith('run-3', fs, 'src/a.ts');
  });

  it('rename_file records a delete for the old path and a write for the new one', async () => {
    const fs = makeFs();
    await executeXmlActions([{ type: 'rename_file', from: 'a.ts', to: 'b.ts' }], ctxFor(fs, 'run-4'));

    expect(noteAgentDelete).toHaveBeenCalledWith('run-4', fs, 'a.ts');
    expect(noteAgentWrite).toHaveBeenCalledWith('run-4', fs, 'b.ts');
  });

  it('without a run id the write indexes immediately as before', async () => {
    const fs = makeFs('x\n');
    await executeXmlActions([{ type: 'create_file', path: 'src/a.ts', content: 'x\n' }], ctxFor(fs));

    expect(setOpenFileContent).toHaveBeenCalledWith('src/a.ts', 'x\n', { deferIndex: false });
    expect(noteAgentWrite).not.toHaveBeenCalled();
  });
});
