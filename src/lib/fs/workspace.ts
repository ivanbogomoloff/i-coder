import { tr } from '../i18n';
import type { GitIgnoreMatcher } from '../llm/gitignore';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import { isTextLikePath, shouldIgnorePath, shouldSkipDirName } from '../llm/context-filter';

export interface FsNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  children?: FsNode[];
  /** Gitignore or a generated directory. The file tree still shows the node. */
  ignored?: boolean;
}

export type FsBackendKind = 'fsa' | 'native' | 'idb' | 'sftp';

/** Shared workspace surface for the browser folder, the Tauri folder, and the cloud IDB copy. */
export interface ProjectFs {
  readonly backend: FsBackendKind;
  /** Absolute OS path. Present for the desktop folder adapter. */
  rootPath?: string;
  name: string;
  gitignore: GitIgnoreMatcher;
  setGitIgnore(matcher: GitIgnoreMatcher): void;
  listDir(relPath?: string): Promise<FsNode[]>;
  listChildNames(relPath?: string): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
  walkTree(maxDepth?: number, relPath?: string, depth?: number): Promise<FsNode[]>;
  readFile(relPath: string, startLine?: number, endLine?: number): Promise<string>;
  readBytes?(relPath: string): Promise<Uint8Array>;
  writeBytes?(relPath: string, data: Uint8Array): Promise<void>;
  fileSize?(relPath: string): Promise<number>;
  fileStat?(relPath: string): Promise<{ size: number; mtimeMs: number }>;
  writeFile(relPath: string, content: string, create?: boolean): Promise<void>;
  createFile(relPath: string, content?: string): Promise<void>;
  createDirectory(relPath: string): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  deleteEntry(relPath: string, opts?: { recursive?: boolean }): Promise<void>;
  renameFile(from: string, to: string): Promise<void>;
  copyEntry(from: string, to: string): Promise<void>;
  moveEntry(from: string, to: string): Promise<void>;
  entryKind(relPath: string): Promise<'file' | 'directory'>;
  exists(relPath: string): Promise<boolean>;
  uniqueChildPath(parentDir: string, baseName: string): Promise<string>;
  search(
    query: string,
    isRegex?: boolean,
    maxResults?: number,
  ): Promise<{ path: string; line: number; text: string }[]>;
  applyPatch(relPath: string, oldText: string, newText: string): Promise<void>;
  listPaths(max?: number): Promise<string[]>;
}

export class WorkspaceFs implements ProjectFs {
  readonly backend = 'fsa' as const;
  root: FileSystemDirectoryHandle;
  name: string;
  /** Active .gitignore matcher (updated by store on open/refresh). */
  gitignore: GitIgnoreMatcher = emptyGitIgnoreMatcher();
  /** Tail promise of the write queue per relative path. */
  private writeTails = new Map<string, Promise<void>>();

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
    this.name = root.name;
  }

  setGitIgnore(matcher: GitIgnoreMatcher) {
    this.gitignore = matcher;
  }

  async listDir(relPath = ''): Promise<FsNode[]> {
    const dir = await this.getDir(relPath, false);
    const items: FsNode[] = [];
    for await (const [name, handle] of dir.entries()) {
      const path = relPath ? `${relPath}/${name}` : name;
      const kind = handle.kind as 'file' | 'directory';
      if (shouldIgnorePath(path, kind === 'directory', this.gitignore)) continue;
      items.push({
        name,
        path,
        kind,
      });
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return items;
  }

  /** Directory listing without ignore filtering (rule discovery). */
  async listChildNames(relPath = ''): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    const dir = await this.getDir(relPath, false);
    const items: { name: string; kind: 'file' | 'directory' }[] = [];
    for await (const [name, handle] of dir.entries()) {
      items.push({ name, kind: handle.kind as 'file' | 'directory' });
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    return items;
  }

  async walkTree(maxDepth = 12, relPath = '', depth = 0): Promise<FsNode[]> {
    if (depth >= maxDepth) return [];
    const items = await this.listDir(relPath);
    for (const item of items) {
      if (item.kind === 'directory') {
        if (shouldSkipDirName(item.name) || shouldIgnorePath(item.path, true, this.gitignore)) {
          item.children = [];
          continue;
        }
        // Leave children undefined at the depth limit so the UI can lazy-load.
        if (depth + 1 >= maxDepth) continue;
        item.children = await this.walkTree(maxDepth, item.path, depth + 1);
      }
    }
    return items;
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    const file = await (await this.fileHandle(relPath)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    await this.writeContent(relPath, new Uint8Array(data));
  }

  async fileSize(relPath: string): Promise<number> {
    const file = await (await this.fileHandle(relPath)).getFile();
    return file.size;
  }

  async fileStat(relPath: string): Promise<{ size: number; mtimeMs: number }> {
    const file = await (await this.fileHandle(relPath)).getFile();
    return { size: file.size, mtimeMs: file.lastModified };
  }

  async readFile(relPath: string, startLine?: number, endLine?: number): Promise<string> {
    const fileHandle = await this.getFile(relPath, false);
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (startLine == null && endLine == null) return text;
    const lines = text.split('\n');
    const s = Math.max(1, startLine ?? 1) - 1;
    const e = Math.min(lines.length, endLine ?? lines.length);
    return lines.slice(s, e).join('\n');
  }

  async writeFile(relPath: string, content: string, create = true): Promise<void> {
    await this.writeContent(relPath, content, create);
  }

  async createFile(relPath: string, content = ''): Promise<void> {
    await this.writeFile(relPath, content, true);
  }

  async createDirectory(relPath: string): Promise<void> {
    await runFsWrite('createDirectory', relPath, () => this.getDir(relPath, true).then(() => undefined));
  }

  /**
   * One writable at a time per path. Chrome takes a file lock on createWritable(); two overlapping
   * writers to the same file make the second one fail with NoModificationAllowedError.
   */
  private writeContent(relPath: string, payload: FileSystemWriteChunkType, create = true): Promise<void> {
    const key = normalizeRel(relPath);
    const tail = this.writeTails.get(key) ?? Promise.resolve();
    const run = tail.then(() =>
      runFsWrite('write', relPath, async () => {
        const fileHandle = await this.getFile(relPath, create);
        let writable: FileSystemWritableFileStream | null = null;
        try {
          writable = await fileHandle.createWritable();
          await writable.write(payload);
          await writable.close();
        } catch (err) {
          // Without abort() the lock stays held and every later write to this file fails too.
          if (writable) await writable.abort().catch(() => undefined);
          throw err;
        }
      }),
    );
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.writeTails.set(key, settled);
    void settled.then(() => {
      if (this.writeTails.get(key) === settled) this.writeTails.delete(key);
    });
    return run;
  }

  async deleteFile(relPath: string): Promise<void> {
    await this.deleteEntry(relPath);
  }

  async deleteEntry(relPath: string, opts?: { recursive?: boolean }): Promise<void> {
    const { parent, name } = split(relPath);
    const dir = await this.getDir(parent, false);
    const recursive = opts?.recursive ?? true;
    await dir.removeEntry(name, { recursive });
  }

  async renameFile(from: string, to: string): Promise<void> {
    await this.moveEntry(from, to);
  }

  async copyEntry(from: string, to: string): Promise<void> {
    if (from === to || to === from || to.startsWith(`${from}/`)) {
      throw new Error(tr('lib.fs.copyIntoSelf'));
    }
    const kind = await this.entryKind(from);
    if (kind === 'file') {
      const content = await this.readFile(from);
      await this.writeFile(to, content, true);
      return;
    }
    await this.createDirectory(to);
    const children = await this.listDir(from);
    for (const child of children) {
      await this.copyEntry(child.path, `${to}/${child.name}`);
    }
  }

  async moveEntry(from: string, to: string): Promise<void> {
    if (from === to) return;
    if (to.startsWith(`${from}/`)) {
      throw new Error(tr('lib.fs.moveIntoSelf'));
    }
    await this.copyEntry(from, to);
    await this.deleteEntry(from, { recursive: true });
  }

  async entryKind(relPath: string): Promise<'file' | 'directory'> {
    const { parent, name } = split(relPath);
    const dir = await this.getDir(parent, false);
    try {
      await dir.getDirectoryHandle(name);
      return 'directory';
    } catch {
      await dir.getFileHandle(name);
      return 'file';
    }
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
    const join = (name: string) => (parentDir ? `${parentDir}/${name}` : name);
    if (!(await this.exists(join(baseName)))) return join(baseName);
    const dot = baseName.lastIndexOf('.');
    const hasExt = dot > 0;
    const stem = hasExt ? baseName.slice(0, dot) : baseName;
    const ext = hasExt ? baseName.slice(dot) : '';
    for (let i = 1; i < 1000; i++) {
      const candidate = `${stem} copy${i > 1 ? ` ${i}` : ''}${ext}`;
      if (!(await this.exists(join(candidate)))) return join(candidate);
    }
    throw new Error(tr('lib.fs.uniqueNameFailed'));
  }

  async search(query: string, isRegex = false, maxResults = 50): Promise<{ path: string; line: number; text: string }[]> {
    const results: { path: string; line: number; text: string }[] = [];
    const re = isRegex ? new RegExp(query, 'i') : null;
    const needle = query.toLowerCase();

    const walk = async (rel = '') => {
      if (results.length >= maxResults) return;
      const items = await this.listDir(rel);
      for (const item of items) {
        if (results.length >= maxResults) break;
        if (item.kind === 'directory') {
          if (shouldIgnorePath(item.path, true, this.gitignore)) continue;
          await walk(item.path);
        } else {
          if (!isTextLikePath(item.path) || shouldIgnorePath(item.path, false, this.gitignore)) continue;
          try {
            const text = await this.readFile(item.path);
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              const hit = re ? re.test(line) : line.toLowerCase().includes(needle);
              if (hit) {
                results.push({ path: item.path, line: i + 1, text: line.slice(0, 240) });
                if (results.length >= maxResults) break;
              }
            }
          } catch {
            /* binary / unreadable */
          }
        }
      }
    };

    await walk();
    return results;
  }

  async applyPatch(relPath: string, oldText: string, newText: string): Promise<void> {
    const content = await this.readFile(relPath);
    if (!content.includes(oldText)) {
      throw new Error(`apply_patch: old_text not found in ${relPath}`);
    }
    const next = content.replace(oldText, newText);
    await this.writeFile(relPath, next, false);
  }

  async listPaths(max = 400): Promise<string[]> {
    const out: string[] = [];
    const walk = async (rel = '', depth = 0) => {
      if (out.length >= max || depth > 8) return;
      const items = await this.listDir(rel);
      for (const item of items) {
        if (out.length >= max) break;
        out.push(item.path + (item.kind === 'directory' ? '/' : ''));
        if (item.kind === 'directory') {
          await walk(item.path, depth + 1);
        }
      }
    };
    await walk();
    return out;
  }

  private async getDir(relPath: string, create: boolean): Promise<FileSystemDirectoryHandle> {
    if (!relPath) return this.root;
    const parts = relPath.split('/').filter((seg) => seg && seg !== '.');
    if (!parts.length) return this.root;
    let dir = this.root;
    for (const part of parts) {
      if (part === '..') throw new Error(`Path must not contain "..": ${relPath}`);
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return dir;
  }

  fileHandle(relPath: string): Promise<FileSystemFileHandle> {
    return this.getFile(relPath, false);
  }

  private async getFile(relPath: string, create: boolean): Promise<FileSystemFileHandle> {
    const { parent, name } = split(relPath);
    const dir = await this.getDir(parent, create);
    return dir.getFileHandle(name, { create });
  }
}

function split(relPath: string): { parent: string; name: string } {
  const parts = relPath.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error('Invalid path');
  return { parent: parts.join('/'), name };
}

function normalizeRel(relPath: string): string {
  return relPath.split('/').filter((seg) => seg && seg !== '.').join('/');
}

function isNoModificationError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'NoModificationAllowedError';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run one disk write. A NoModificationAllowedError gets one short retry (the previous lock can
 * still be releasing), then a message with the path. Every failure is logged with its stack.
 */
async function runFsWrite(op: string, relPath: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
    return;
  } catch (err) {
    if (!isNoModificationError(err)) {
      console.error(`[fs] ${op} failed: ${relPath}`, err);
      throw err;
    }
    await sleep(150);
    try {
      await action();
      return;
    } catch (retryErr) {
      console.error(`[fs] ${op} failed after retry: ${relPath}`, retryErr);
      const message = tr('lib.fs.writeDenied', { path: relPath });
      const wrapped = new Error(message) as Error & { cause?: unknown };
      wrapped.name = 'NoModificationAllowedError';
      wrapped.cause = retryErr;
      throw wrapped;
    }
  }
}

export async function pickDirectory(): Promise<FileSystemDirectoryHandle> {
  const w = window as Window & {
    showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  };
  if (!w.showDirectoryPicker) {
    throw new Error(tr('lib.fs.fsaUnavailable'));
  }
  return await w.showDirectoryPicker({ mode: 'readwrite' });
}
