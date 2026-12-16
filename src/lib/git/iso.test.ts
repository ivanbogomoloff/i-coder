import { add, commit, init } from 'isomorphic-git';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFs } from '../fs/workspace';
import { createFakeRoot, type FakeStats } from '../fs/testing/fake-handles';
import { GIT_WORK_DIR, toGitFs } from './fs';
import { isoGit, resetIsoGitCache } from './iso';

const state = vi.hoisted(() => ({ project: null as unknown }));

// vi.mock is hoisted above the imports, so iso.ts sees the mocked store.
vi.mock('../fs/store', () => ({
  getWorkspace: () => state.project,
}));

describe('isoGit stagedPaths on open', () => {
  let ws: WorkspaceFs;
  let stats: FakeStats;

  beforeEach(async () => {
    const fake = createFakeRoot();
    ws = new WorkspaceFs(fake.root);
    stats = fake.stats;
    state.project = ws;
    resetIsoGitCache();

    await ws.writeFile('a.txt', 'hello\n');
    const fs = toGitFs(ws);
    await init({ fs, dir: GIT_WORK_DIR, defaultBranch: 'main' });
    await add({ fs, dir: GIT_WORK_DIR, filepath: 'a.txt' });
    await commit({
      fs,
      dir: GIT_WORK_DIR,
      message: 'first\n',
      author: { name: 'Test', email: 't@example.com' },
    });
    await ws.writeFile('b.txt', 'unstaged\n');
  });

  it('reads staged paths without opening any writable on disk', async () => {
    const before = stats.createWritableCalls;

    const staged = await isoGit().stagedPaths();

    expect(staged).toEqual([]);
    expect(stats.createWritableCalls).toBe(before);
  });

  it('colors an untracked file as added, an edit as modified, and a missing file as deleted', async () => {
    const git = isoGit();
    const byPath = (paths: { path: string; kind: string }[]) =>
      [...paths].sort((a, b) => a.path.localeCompare(b.path));

    const fresh = await git.statusSnapshot();
    expect(fresh.staged).toEqual([]);
    expect(byPath(fresh.paths)).toEqual([{ path: 'b.txt', kind: 'added' }]);

    await ws.writeFile('a.txt', 'hello\nchanged\n');
    const edited = await git.statusSnapshot();
    expect(byPath(edited.paths)).toEqual([
      { path: 'a.txt', kind: 'modified' },
      { path: 'b.txt', kind: 'added' },
    ]);

    await ws.deleteFile('a.txt');
    const removed = await git.statusSnapshot();
    expect(byPath(removed.paths)).toEqual([
      { path: 'a.txt', kind: 'deleted' },
      { path: 'b.txt', kind: 'added' },
    ]);
  });

  it('lists an untracked file as modified and an added file as staged', async () => {
    const git = isoGit();
    const modified = await git.compareWorktree('modified');
    expect(modified.baseOid).toBe(':index');
    expect(modified.headOid).toBe(':worktree');
    expect(modified.files.map((file) => file.path)).toEqual(['b.txt']);

    const staged = await git.compareWorktree('staged');
    expect(staged.files).toEqual([]);

    const fs = toGitFs(ws);
    await add({ fs, dir: GIT_WORK_DIR, filepath: 'b.txt' });
    const afterAdd = await git.compareWorktree('staged');
    expect(afterAdd.files.map((file) => file.path)).toEqual(['b.txt']);
    expect(afterAdd.headOid).toBe(':index');
    const stillModified = await git.compareWorktree('modified');
    expect(stillModified.files).toEqual([]);

    const index = await git.indexText('b.txt');
    expect(index).toBe('unstaged\n');
  });
});
