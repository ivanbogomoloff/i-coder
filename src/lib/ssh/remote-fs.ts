import { tr } from '../i18n';
import { emptyGitIgnoreMatcher, type GitIgnoreMatcher } from '../llm/gitignore';
import type { FsNode, ProjectFs } from '../fs/workspace';
import { sshList, sshMkdir, sshRead, sshRemove, sshRename, sshStat, sshWrite } from './api';
import { base64ToBytes, bytesToBase64 } from './codec';
import { connectSsh } from './session';
import { sshConnections } from './connections';
import { get } from 'svelte/store';
import { normalizeRelPath } from './paths';
import type { SshConnection } from './types';

const connected = new Set<string>();

export async function ensureRemoteSession(connectionId: string): Promise<SshConnection> {
  const conn = get(sshConnections).find((item) => item.id === connectionId);
  if (!conn) throw new Error(tr('modules.ssh.connectionMissing'));
  if (!connected.has(connectionId)) {
    await connectSsh(conn);
    connected.add(connectionId);
  }
  return conn;
}

export function forgetRemoteSession(connectionId: string): void {
  connected.delete(connectionId);
}

export function forgetAllRemoteSessions(): void {
  connected.clear();
}

export class RemoteSftpFs implements ProjectFs {
  readonly backend = 'sftp' as const;
  name: string;
  gitignore: GitIgnoreMatcher = emptyGitIgnoreMatcher();
  readonly connectionId: string;

  constructor(conn: SshConnection) {
    this.connectionId = conn.id;
    this.name = conn.name;
  }

  setGitIgnore(matcher: GitIgnoreMatcher) {
    this.gitignore = matcher;
  }

  private rel(path: string): string {
    return normalizeRelPath(path);
  }

  async listDir(relPath = ''): Promise<FsNode[]> {
    const names = await this.listChildNames(relPath);
    return names.map((item) => ({
      name: item.name,
      path: relPath ? `${this.rel(relPath)}/${item.name}` : item.name,
      kind: item.kind,
    }));
  }

  async listChildNames(relPath = ''): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    await ensureRemoteSession(this.connectionId);
    return sshList(this.connectionId, this.rel(relPath));
  }

  async walkTree(): Promise<FsNode[]> {
    return this.listDir('');
  }

  async readFile(relPath: string): Promise<string> {
    const bytes = await this.readBytes(relPath);
    return new TextDecoder().decode(bytes);
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    await ensureRemoteSession(this.connectionId);
    return base64ToBytes(await sshRead(this.connectionId, this.rel(relPath)));
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    await ensureRemoteSession(this.connectionId);
    await sshWrite(this.connectionId, this.rel(relPath), bytesToBase64(data), true);
  }

  async fileSize(relPath: string): Promise<number> {
    return (await this.fileStat(relPath)).size;
  }

  async fileStat(relPath: string): Promise<{ size: number; mtimeMs: number }> {
    await ensureRemoteSession(this.connectionId);
    const stat = await sshStat(this.connectionId, this.rel(relPath));
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  }

  async writeFile(relPath: string, content: string, create = true): Promise<void> {
    await this.writeBytes(relPath, new TextEncoder().encode(content));
    void create;
  }

  async createFile(relPath: string, content = ''): Promise<void> {
    if (await this.exists(relPath)) throw new Error(tr('lib.fs.alreadyExists'));
    await this.writeFile(relPath, content, true);
  }

  async createDirectory(relPath: string): Promise<void> {
    await ensureRemoteSession(this.connectionId);
    await sshMkdir(this.connectionId, this.rel(relPath));
  }

  async deleteFile(relPath: string): Promise<void> {
    await this.deleteEntry(relPath);
  }

  async deleteEntry(relPath: string, opts?: { recursive?: boolean }): Promise<void> {
    await ensureRemoteSession(this.connectionId);
    await sshRemove(this.connectionId, this.rel(relPath), opts?.recursive === true);
  }

  async renameFile(from: string, to: string): Promise<void> {
    await this.moveEntry(from, to);
  }

  async copyEntry(from: string, to: string): Promise<void> {
    const kind = await this.entryKind(from);
    if (kind === 'directory') {
      await this.createDirectory(to);
      for (const child of await this.listChildNames(from)) {
        const src = `${this.rel(from)}/${child.name}`;
        const dest = `${this.rel(to)}/${child.name}`;
        await this.copyEntry(src, dest);
      }
      return;
    }
    await this.writeBytes(to, await this.readBytes(from));
  }

  async moveEntry(from: string, to: string): Promise<void> {
    await ensureRemoteSession(this.connectionId);
    await sshRename(this.connectionId, this.rel(from), this.rel(to));
  }

  async entryKind(relPath: string): Promise<'file' | 'directory'> {
    await ensureRemoteSession(this.connectionId);
    return (await sshStat(this.connectionId, this.rel(relPath))).kind;
  }

  async exists(relPath: string): Promise<boolean> {
    try {
      await this.entryKind(relPath);
      return true;
    } catch {
      return false;
    }
  }

  async uniqueChildPath(parentDir: string, baseName: string): Promise<string> {
    const parent = this.rel(parentDir);
    let candidate = parent ? `${parent}/${baseName}` : baseName;
    if (!(await this.exists(candidate))) return candidate;
    const dot = baseName.lastIndexOf('.');
    const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
    const ext = dot > 0 ? baseName.slice(dot) : '';
    let n = 2;
    while (await this.exists(parent ? `${parent}/${stem} ${n}${ext}` : `${stem} ${n}${ext}`)) n += 1;
    return parent ? `${parent}/${stem} ${n}${ext}` : `${stem} ${n}${ext}`;
  }

  async search(): Promise<{ path: string; line: number; text: string }[]> {
    return [];
  }

  async applyPatch(relPath: string, oldText: string, newText: string): Promise<void> {
    const current = await this.readFile(relPath);
    if (!current.includes(oldText)) throw new Error(tr('modules.ssh.patchMiss'));
    await this.writeFile(relPath, current.replace(oldText, newText), false);
  }

  async listPaths(): Promise<string[]> {
    return [];
  }
}

const adapters = new Map<string, RemoteSftpFs>();

export function remoteFsFor(connectionId: string): RemoteSftpFs {
  const conn = get(sshConnections).find((item) => item.id === connectionId);
  if (!conn) throw new Error(tr('modules.ssh.connectionMissing'));
  const existing = adapters.get(connectionId);
  if (existing && existing.name === conn.name) return existing;
  const next = new RemoteSftpFs(conn);
  adapters.set(connectionId, next);
  return next;
}

export function resetRemoteFsAdapters(): void {
  adapters.clear();
  forgetAllRemoteSessions();
}
