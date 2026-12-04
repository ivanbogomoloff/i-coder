import { describe, expect, it } from 'vitest';
import { GIT_WORK_DIR, inoOf, toGitFs, type GitDisk } from './fs';

function diskWith(
  files: Record<string, { size: number; mtimeMs: number }>,
  options: { withFileStat: boolean },
): GitDisk {
  const disk = {
    readBytes: async () => new Uint8Array(),
    writeBytes: async () => undefined,
    listChildNames: async () => [],
    entryKind: async (rel: string) => {
      if (!rel) return 'directory';
      if (files[rel]) return 'file';
      throw new Error(`missing ${rel}`);
    },
    deleteEntry: async () => undefined,
    createDirectory: async () => undefined,
    fileSize: async (rel: string) => files[rel]?.size ?? 0,
    ...(options.withFileStat
      ? {
          fileStat: async (rel: string) => {
            const file = files[rel];
            if (!file) throw new Error(`missing ${rel}`);
            return file;
          },
        }
      : {}),
  };
  return disk as unknown as GitDisk;
}

describe('toGitFs stat', () => {
  it('reports the disk mtime and size so git does not rehash unchanged files', async () => {
    const fs = toGitFs(diskWith({ 'a.txt': { size: 12, mtimeMs: 1_700_000_000_000 } }, { withFileStat: true }));
    const first = await fs.promises.stat(`${GIT_WORK_DIR}/a.txt`);
    const second = await fs.promises.stat(`${GIT_WORK_DIR}/a.txt`);
    expect(first.mtimeMs).toBe(1_700_000_000_000);
    expect(first.size).toBe(12);
    expect(second.mtimeMs).toBe(first.mtimeMs);
    expect(second.ino).toBe(first.ino);
    expect(first.ino).toBe(inoOf('a.txt'));
  });

  it('gives different files different inode numbers', () => {
    expect(inoOf('a.txt')).not.toBe(inoOf('b.txt'));
    expect(inoOf('a.txt')).toBe(inoOf('a.txt'));
  });

  it('falls back to the size only when the disk has no fileStat', async () => {
    const fs = toGitFs(diskWith({ 'a.txt': { size: 7, mtimeMs: 1 } }, { withFileStat: false }));
    const stat = await fs.promises.stat(`${GIT_WORK_DIR}/a.txt`);
    expect(stat.size).toBe(7);
    expect(stat.mtimeMs).toBeGreaterThan(1);
  });
});
