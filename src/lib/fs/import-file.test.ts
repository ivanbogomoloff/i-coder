import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  writeBytes,
  uniqueChildPath,
  refreshTree,
  revealTreePath,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  getWorkspace,
} = vi.hoisted(() => ({
  writeBytes: vi.fn(async () => undefined),
  uniqueChildPath: vi.fn(async (dir: string, name: string) => (dir ? `${dir}/${name}` : name)),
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

import { importFsBytes, importLocalFiles } from './import-file';

describe('importFsBytes', () => {
  beforeEach(() => {
    writeBytes.mockClear();
    uniqueChildPath.mockClear();
    refreshTree.mockClear();
    revealTreePath.mockClear();
    refreshAfterPersistedFile.mockClear();
    refreshCloudDirtyFlag.mockClear();
    uniqueChildPath.mockImplementation(async (dir: string, name: string) => (dir ? `${dir}/${name}` : name));
    getWorkspace.mockReturnValue({
      backend: 'idb',
      name: 'test',
      writeBytes,
      uniqueChildPath,
    });
  });

  it('writes bytes under the parent and refreshes the tree', async () => {
    const bytes = Uint8Array.from([9, 8, 7]);
    const path = await importFsBytes('assets', 'photo.png', bytes);
    expect(path).toBe('assets/photo.png');
    expect(uniqueChildPath).toHaveBeenCalledWith('assets', 'photo.png');
    expect(writeBytes).toHaveBeenCalledWith('assets/photo.png', bytes);
    expect(refreshAfterPersistedFile).toHaveBeenCalledWith('assets/photo.png');
    expect(refreshTree).toHaveBeenCalled();
    expect(revealTreePath).toHaveBeenCalledWith('assets/photo.png');
    expect(refreshCloudDirtyFlag).toHaveBeenCalled();
  });

  it('keeps only the base name', async () => {
    await importFsBytes('', 'C:\\docs\\a.png', Uint8Array.from([1]));
    expect(uniqueChildPath).toHaveBeenCalledWith('', 'a.png');
    expect(writeBytes).toHaveBeenCalledWith('a.png', Uint8Array.from([1]));
  });

  it('copies picked files into the project', async () => {
    const file = new File([Uint8Array.from([3, 3])], 'shot.png', { type: 'image/png' });
    const paths = await importLocalFiles('', [file]);
    expect(paths).toEqual(['shot.png']);
    expect(writeBytes).toHaveBeenCalledWith('shot.png', Uint8Array.from([3, 3]));
  });
});
