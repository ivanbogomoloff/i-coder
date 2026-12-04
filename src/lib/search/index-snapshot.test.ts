import { beforeEach, describe, expect, it, vi } from 'vitest';

/** In-memory stand-in for the handles key-value store in fs/idb.ts. */
const kv = new Map<string, unknown>();

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async (key: string) => kv.get(key)),
  saveHandleValue: vi.fn(async (key: string, value: unknown) => {
    kv.set(key, value);
  }),
}));

import {
  MAX_SNAPSHOT_CHARS,
  SNAPSHOT_VERSION,
  fileSignature,
  loadSearchSnapshot,
  saveSearchSnapshot,
} from './index-snapshot';

describe('fileSignature', () => {
  it('combines size and mtime', () => {
    expect(fileSignature({ size: 12, mtimeMs: 1_700_000_000_000 })).toBe('12:1700000000000');
  });

  it('returns null without a usable mtime so the file is read again', () => {
    expect(fileSignature({ size: 12, mtimeMs: 0 })).toBeNull();
    expect(fileSignature({ size: 12, mtimeMs: Number.NaN })).toBeNull();
  });
});

describe('search index snapshot', () => {
  beforeEach(() => {
    kv.clear();
  });

  it('round-trips files per project', async () => {
    const files = [
      { path: 'a.ts', sig: '3:10', content: 'const a = 1;' },
      { path: 'docs/readme.md', sig: null, content: '# readme' },
    ];
    await saveSearchSnapshot('project-1', files);

    expect(await loadSearchSnapshot('project-1')).toEqual(files);
    expect(await loadSearchSnapshot('project-2')).toBeNull();
  });

  it('stores under the searchSnapshot key with a version tag', async () => {
    await saveSearchSnapshot('p', []);
    expect(kv.get('searchSnapshot:p')).toEqual({ version: SNAPSHOT_VERSION, files: [] });
  });

  it('ignores a stored value with another version', async () => {
    kv.set('searchSnapshot:p', { version: SNAPSHOT_VERSION + 1, files: [] });
    expect(await loadSearchSnapshot('p')).toBeNull();
  });

  it('ignores a stored value that is not a snapshot', async () => {
    kv.set('searchSnapshot:p', 'garbage');
    expect(await loadSearchSnapshot('p')).toBeNull();
  });

  it('clears the stored snapshot when content is over the cap', async () => {
    const big = 'x'.repeat(MAX_SNAPSHOT_CHARS + 1);
    await saveSearchSnapshot('p', [{ path: 'huge.txt', sig: '1:1', content: big }]);
    expect(kv.get('searchSnapshot:p')).toBeNull();
    expect(await loadSearchSnapshot('p')).toBeNull();
  });
});
