import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./idb', () => ({
  loadHandleValue: vi.fn(async () => []),
  saveHandleValue: vi.fn(async () => {}),
}));

vi.mock('../stores/app', () => ({
  workspaceName: { subscribe: (fn: (v: string | null) => void) => { fn('demo'); return () => {}; } },
}));

vi.mock('../stores/project-history', () => ({
  currentProjectKey: vi.fn(() => 'local:proj-1'),
}));

import { loadHandleValue, saveHandleValue } from './idb';
import {
  MAX_RECENT_FILES,
  normalizeRecentFiles,
  rememberRecentFile,
  refreshRecentFiles,
  recentFiles,
} from './recent-files';

describe('normalizeRecentFiles', () => {
  it('keeps valid entries and drops junk', () => {
    const list = normalizeRecentFiles([
      { path: 'a.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 3 },
      { path: '', projectKey: 'local:1', projectName: 'A', lastEdited: 2 },
      null,
      { path: 'b.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 1 },
    ]);
    expect(list).toEqual([
      { path: 'a.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 3 },
      { path: 'b.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 1 },
    ]);
  });

  it('dedupes by projectKey+path keeping first', () => {
    const list = normalizeRecentFiles([
      { path: 'a.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 5 },
      { path: 'a.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 1 },
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]?.lastEdited).toBe(5);
  });
});

describe('rememberRecentFile', () => {
  beforeEach(() => {
    vi.mocked(loadHandleValue).mockReset();
    vi.mocked(saveHandleValue).mockReset();
    vi.mocked(loadHandleValue).mockResolvedValue([]);
    vi.mocked(saveHandleValue).mockResolvedValue(undefined);
    recentFiles.set([]);
  });

  it('puts the latest edit first and updates the store', async () => {
    vi.mocked(loadHandleValue).mockResolvedValue([
      { path: 'old.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 1 },
    ]);
    await rememberRecentFile('new.ts', 'local:1', 'A', 10);
    expect(saveHandleValue).toHaveBeenCalledWith(
      'recentFiles',
      expect.arrayContaining([
        expect.objectContaining({ path: 'new.ts', lastEdited: 10 }),
        expect.objectContaining({ path: 'old.ts' }),
      ]),
    );
    const saved = vi.mocked(saveHandleValue).mock.calls[0]?.[1] as Array<{ path: string }>;
    expect(saved[0]?.path).toBe('new.ts');
  });

  it('moves an existing file to the top instead of duplicating', async () => {
    vi.mocked(loadHandleValue).mockResolvedValue([
      { path: 'a.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 1 },
      { path: 'b.ts', projectKey: 'local:1', projectName: 'A', lastEdited: 2 },
    ]);
    await rememberRecentFile('a.ts', 'local:1', 'A', 99);
    const saved = vi.mocked(saveHandleValue).mock.calls[0]?.[1] as Array<{ path: string; lastEdited: number }>;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ path: 'a.ts', lastEdited: 99 });
    expect(saved[1]?.path).toBe('b.ts');
  });

  it(`caps the list at ${MAX_RECENT_FILES}`, async () => {
    const existing = Array.from({ length: MAX_RECENT_FILES }, (_, i) => ({
      path: `f${i}.ts`,
      projectKey: 'local:1',
      projectName: 'A',
      lastEdited: i + 1,
    }));
    vi.mocked(loadHandleValue).mockResolvedValue(existing);
    await rememberRecentFile('fresh.ts', 'local:1', 'A', 1000);
    const saved = vi.mocked(saveHandleValue).mock.calls[0]?.[1] as unknown[];
    expect(saved).toHaveLength(MAX_RECENT_FILES);
    expect((saved[0] as { path: string }).path).toBe('fresh.ts');
  });

  it('refreshRecentFiles loads into the store', async () => {
    vi.mocked(loadHandleValue).mockResolvedValue([
      { path: 'x.ts', projectKey: 'cloud:1', projectName: 'C', lastEdited: 5 },
    ]);
    await refreshRecentFiles();
    expect(recentFiles).toBeTruthy();
    let value: unknown;
    const unsub = recentFiles.subscribe((v) => {
      value = v;
    });
    unsub();
    expect(value).toEqual([
      { path: 'x.ts', projectKey: 'cloud:1', projectName: 'C', lastEdited: 5 },
    ]);
  });
});
