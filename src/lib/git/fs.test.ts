import { add, checkout, commit, init, log, statusMatrix } from 'isomorphic-git';
import { describe, expect, it } from 'vitest';
import { GIT_WORK_DIR, toGitFs, toRel, type GitDisk } from './fs';

class MemoryDisk implements GitDisk {
  private nodes = new Map<string, { kind: 'file'; data: Uint8Array } | { kind: 'dir' }>();

  constructor() {
    this.nodes.set('', { kind: 'dir' });
  }

  private ensureDir(rel: string) {
    if (!rel) return;
    let acc = '';
    for (const part of rel.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part;
      const cur = this.nodes.get(acc);
      if (!cur) this.nodes.set(acc, { kind: 'dir' });
      else if (cur.kind !== 'dir') throw new Error(`not a directory: ${acc}`);
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const node = this.nodes.get(relPath);
    if (!node || node.kind !== 'file') throw new Error(`missing ${relPath}`);
    return node.data;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const parent = relPath.split('/').slice(0, -1).join('/');
    this.ensureDir(parent);
    this.nodes.set(relPath, { kind: 'file', data: new Uint8Array(data) });
  }

  async listChildNames(relPath = ''): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    const prefix = relPath ? `${relPath}/` : '';
    const out: { name: string; kind: 'file' | 'directory' }[] = [];
    for (const [path, node] of this.nodes) {
      if (path === relPath || !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (!rest || rest.includes('/')) continue;
      out.push({ name: rest, kind: node.kind === 'dir' ? 'directory' : 'file' });
    }
    return out;
  }

  async entryKind(relPath: string): Promise<'file' | 'directory'> {
    if (!relPath) return 'directory';
    const node = this.nodes.get(relPath);
    if (!node) throw new Error(`missing ${relPath}`);
    return node.kind === 'dir' ? 'directory' : 'file';
  }

  async deleteEntry(relPath: string): Promise<void> {
    for (const key of [...this.nodes.keys()]) {
      if (key === relPath || key.startsWith(`${relPath}/`)) this.nodes.delete(key);
    }
  }

  async createDirectory(relPath: string): Promise<void> {
    this.ensureDir(relPath);
  }

  async fileSize(relPath: string): Promise<number> {
    const node = this.nodes.get(relPath);
    if (!node || node.kind !== 'file') throw new Error(`missing ${relPath}`);
    return node.data.byteLength;
  }
}

describe('git fs adapter', () => {
  it('maps the virtual work dir to relative paths', () => {
    expect(toRel('/work')).toBe('');
    expect(toRel('/work/.git/HEAD')).toBe('.git/HEAD');
    expect(toRel('/work/src/main.js')).toBe('src/main.js');
    expect(toRel('/work/.')).toBe('');
  });

  it('init, add, commit, log and checkout a file', async () => {
    const disk = new MemoryDisk();
    const fs = toGitFs(disk);
    await init({ fs, dir: GIT_WORK_DIR, defaultBranch: 'main' });
    await disk.writeBytes('a.txt', new TextEncoder().encode('hello\n'));
    await add({ fs, dir: GIT_WORK_DIR, filepath: 'a.txt' });
    const oid = await commit({
      fs,
      dir: GIT_WORK_DIR,
      message: 'first\n',
      author: { name: 'Test', email: 't@example.com' },
    });
    const rows = await log({ fs, dir: GIT_WORK_DIR, filepath: 'a.txt', depth: 50 });
    expect(rows).toHaveLength(1);
    expect(rows[0].oid).toBe(oid);
    expect(rows[0].commit.message).toBe('first\n');

    await disk.writeBytes('a.txt', new TextEncoder().encode('changed\n'));
    await checkout({
      fs,
      dir: GIT_WORK_DIR,
      ref: 'HEAD',
      filepaths: ['a.txt'],
      force: true,
    });
    expect(new TextDecoder().decode(await disk.readBytes('a.txt'))).toBe('hello\n');
  });

  it('reads status without rewriting the git index', async () => {
    const disk = new MemoryDisk();
    const fs = toGitFs(disk);
    await init({ fs, dir: GIT_WORK_DIR, defaultBranch: 'main' });
    await disk.writeBytes('a.txt', new TextEncoder().encode('hello\n'));
    await add({ fs, dir: GIT_WORK_DIR, filepath: 'a.txt' });
    await commit({
      fs,
      dir: GIT_WORK_DIR,
      message: 'first\n',
      author: { name: 'Test', email: 't@example.com' },
    });
    const before = await disk.readBytes('.git/index');
    await statusMatrix({ fs, dir: GIT_WORK_DIR, cache: {}, refresh: false });
    const after = await disk.readBytes('.git/index');
    expect(Array.from(after)).toEqual(Array.from(before));
  });
});
