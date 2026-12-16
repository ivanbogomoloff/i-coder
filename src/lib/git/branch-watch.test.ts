import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { fsStore, type AnyWorkspaceFs } from '../fs/store';
import {
  currentBranchStore,
  gitBaselineRevision,
  hasGitStore,
} from './repo';
import {
  branchNameFromHead,
  pollBranchHead,
  resolveGitdir,
  startBranchWatch,
  stopBranchWatch,
} from './branch-watch';

const flags = vi.hoisted(() => ({ desktop: true }));
const outside = vi.hoisted(() => ({
  allow: vi.fn(async (_dir: string) => {}),
  read: vi.fn(async (_path: string) => ''),
}));

vi.mock('../platform/detect', () => ({
  isDesktop: () => flags.desktop,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.reject(new Error('no tauri')),
}));

vi.mock('../fs/tauri-workspace', () => ({
  allowNativeRoot: (dir: string) => outside.allow(dir),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: (path: string) => outside.read(path),
}));

const disk = new Map<string, string>();
let reads = 0;

const workspace = {
  backend: 'native' as const,
  name: 'proj',
  rootPath: '/tmp/proj',
  async readFile(path: string) {
    reads += 1;
    const text = disk.get(path);
    if (text == null) throw new Error('missing');
    return text;
  },
};

function useWorkspace(backend: 'native' | 'idb' = 'native') {
  fsStore.set({ ...workspace, backend } as unknown as AnyWorkspaceFs);
}

describe('branchNameFromHead', () => {
  it('reads a branch ref and a detached oid', () => {
    expect(branchNameFromHead('ref: refs/heads/develop\n')).toBe('develop');
    expect(branchNameFromHead('ref: refs/heads/feature/foo\n')).toBe('feature/foo');
    expect(branchNameFromHead('0123456789abcdef0123456789abcdef01234567')).toBe('HEAD');
    expect(branchNameFromHead('ref: refs/tags/v1\n')).toBeNull();
    expect(branchNameFromHead('')).toBeNull();
  });
});

describe('resolveGitdir', () => {
  it('keeps an absolute gitdir and resolves a relative one from the project root', () => {
    expect(resolveGitdir('/tmp/proj', '/other/repo/.git/worktrees/proj')).toBe(
      '/other/repo/.git/worktrees/proj',
    );
    expect(resolveGitdir('/tmp/proj', '../main/.git/worktrees/proj')).toBe(
      '/tmp/main/.git/worktrees/proj',
    );
  });
});

describe('pollBranchHead', () => {
  beforeEach(() => {
    flags.desktop = true;
    disk.clear();
    reads = 0;
    outside.allow.mockClear();
    outside.read.mockReset();
    useWorkspace();
    hasGitStore.set(true);
    currentBranchStore.set('develop');
  });

  afterEach(() => {
    stopBranchWatch();
    vi.useRealTimers();
    hasGitStore.set(false);
    currentBranchStore.set(null);
    fsStore.set(null);
  });

  it('leaves the store alone when HEAD still names the same branch', async () => {
    disk.set('.git/HEAD', 'ref: refs/heads/develop\n');
    const baseline = get(gitBaselineRevision);
    let writes = 0;
    const unsub = currentBranchStore.subscribe(() => {
      writes += 1;
    });
    writes = 0;

    await pollBranchHead();

    expect(get(currentBranchStore)).toBe('develop');
    expect(writes).toBe(0);
    expect(get(gitBaselineRevision)).toBe(baseline);
    expect(reads).toBe(1);
    unsub();
  });

  it('updates the store when HEAD names another branch', async () => {
    disk.set('.git/HEAD', 'ref: refs/heads/feature/foo\n');
    const baseline = get(gitBaselineRevision);

    await pollBranchHead();

    expect(get(currentBranchStore)).toBe('feature/foo');
    expect(get(gitBaselineRevision)).toBe(baseline + 1);
  });

  it('shows HEAD when the checkout is detached', async () => {
    disk.set('.git/HEAD', '0123456789abcdef0123456789abcdef01234567\n');

    await pollBranchHead();

    expect(get(currentBranchStore)).toBe('HEAD');
  });

  it('reads a worktree gitdir outside the project', async () => {
    disk.set('.git', 'gitdir: /other/repo/.git/worktrees/proj\n');
    outside.read.mockResolvedValue('ref: refs/heads/topic\n');

    await pollBranchHead();

    expect(outside.allow).toHaveBeenCalledWith('/other/repo/.git/worktrees/proj');
    expect(outside.read).toHaveBeenCalledWith('/other/repo/.git/worktrees/proj/HEAD');
    expect(get(currentBranchStore)).toBe('topic');
  });

  it('does not read HEAD outside the desktop native folder', async () => {
    disk.set('.git/HEAD', 'ref: refs/heads/feature/foo\n');

    flags.desktop = false;
    await pollBranchHead();
    expect(reads).toBe(0);
    expect(get(currentBranchStore)).toBe('develop');

    flags.desktop = true;
    useWorkspace('idb');
    await pollBranchHead();
    expect(reads).toBe(0);
    expect(get(currentBranchStore)).toBe('develop');
  });

  it('does not stack a second timer', async () => {
    disk.set('.git/HEAD', 'ref: refs/heads/develop\n');
    vi.useFakeTimers();

    startBranchWatch();
    startBranchWatch();
    await vi.advanceTimersByTimeAsync(1000);

    expect(reads).toBe(1);
    stopBranchWatch();
    await vi.advanceTimersByTimeAsync(3000);
    expect(reads).toBe(1);
  });
});
