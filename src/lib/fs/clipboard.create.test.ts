import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  createFile,
  exists,
  refreshTree,
  revealTreePath,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  getWorkspace,
} = vi.hoisted(() => ({
  createFile: vi.fn(async () => undefined),
  exists: vi.fn(async () => false),
  refreshTree: vi.fn(async () => undefined),
  revealTreePath: vi.fn(async () => undefined),
  refreshAfterPersistedFile: vi.fn(async () => undefined),
  refreshCloudDirtyFlag: vi.fn(),
  getWorkspace: vi.fn(),
}));

vi.mock('./store', async () => {
  const actual = await vi.importActual<typeof import('./store')>('./store');
  return {
    ...actual,
    getWorkspace,
    refreshTree,
    revealTreePath,
    refreshAfterPersistedFile,
    refreshCloudDirtyFlag,
    withFileBusy: async <T>(work: () => Promise<T>) => work(),
  };
});

import { createFsFile } from './clipboard';

describe('createFsFile nested path', () => {
  beforeEach(() => {
    createFile.mockClear();
    exists.mockReset();
    exists.mockResolvedValue(false);
    refreshTree.mockClear();
    revealTreePath.mockClear();
    refreshAfterPersistedFile.mockClear();
    refreshCloudDirtyFlag.mockClear();
    getWorkspace.mockReturnValue({
      backend: 'idb',
      name: 'test',
      createFile,
      exists,
    });
  });

  it('resolves nested names, creates the file, then refreshes and reveals the tree', async () => {
    const path = await createFsFile('', 'привет/мир/ehlo.json');
    expect(path).toBe('привет/мир/ehlo.json');
    expect(createFile).toHaveBeenCalledWith('привет/мир/ehlo.json', '');
    expect(refreshTree).toHaveBeenCalled();
    expect(revealTreePath).toHaveBeenCalledWith('привет/мир/ehlo.json');
  });

  it('joins nested names under the selected parent directory', async () => {
    const path = await createFsFile('src', 'foo/bar.ts');
    expect(path).toBe('src/foo/bar.ts');
    expect(createFile).toHaveBeenCalledWith('src/foo/bar.ts', '');
    expect(revealTreePath).toHaveBeenCalledWith('src/foo/bar.ts');
  });

  it('rejects invalid nested basenames before writing', async () => {
    await expect(createFsFile('', 'привет/мир/.json')).rejects.toThrow('Enter a name');
    expect(createFile).not.toHaveBeenCalled();
    expect(refreshTree).not.toHaveBeenCalled();
  });
});
