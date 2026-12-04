import type { PromiseFsClient } from 'isomorphic-git';

/** Virtual work tree root passed to isomorphic-git as `dir`. */
export const GIT_WORK_DIR = '/work';

export interface GitDisk {
  readBytes(relPath: string): Promise<Uint8Array>;
  writeBytes(relPath: string, data: Uint8Array): Promise<void>;
  listChildNames(relPath?: string): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
  entryKind(relPath: string): Promise<'file' | 'directory'>;
  deleteEntry(relPath: string, opts?: { recursive?: boolean }): Promise<void>;
  createDirectory(relPath: string): Promise<void>;
  fileSize?(relPath: string): Promise<number>;
  /** Размер и время изменения файла с диска. Нужны, чтобы кеш статуса isomorphic-git работал. */
  fileStat?(relPath: string): Promise<{ size: number; mtimeMs: number }>;
}

function errno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

export function toRel(full: string): string {
  let path = full.replace(/\\/g, '/');
  if (path === GIT_WORK_DIR || path === `${GIT_WORK_DIR}/`) return '';
  const prefix = `${GIT_WORK_DIR}/`;
  if (path.startsWith(prefix)) path = path.slice(prefix.length);
  else if (path.startsWith('/')) path = path.replace(/^\/+/, '');
  path = path.replace(/\/+$/, '');
  if (path === '.' || path === './') return '';
  return path;
}

/** Стабильный номер по пути (FNV-1a). Меняется только при переименовании. */
export function inoOf(rel: string): number {
  let hash = 2166136261;
  for (let i = 0; i < rel.length; i += 1) {
    hash ^= rel.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash || 1;
}

function stats(kind: 'file' | 'directory', size: number, mtimeMs: number, ino: number) {
  return {
    mode: kind === 'directory' ? 0o040755 : 0o100644,
    size,
    mtimeMs,
    ctimeMs: mtimeMs,
    dev: 1,
    ino,
    uid: 0,
    gid: 0,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => false,
  };
}

function encodingOf(opts?: string | { encoding?: string | null }): string | undefined {
  if (!opts) return undefined;
  if (typeof opts === 'string') return opts;
  return opts.encoding ?? undefined;
}

/** Promise fs that isomorphic-git can use on top of a project workspace. */
export function toGitFs(disk: GitDisk): PromiseFsClient {
  async function kindOf(rel: string): Promise<'file' | 'directory'> {
    if (!rel) return 'directory';
    try {
      return await disk.entryKind(rel);
    } catch {
      throw errno('ENOENT', `ENOENT: ${rel}`);
    }
  }

  /**
   * Файл с диска: реальные size и mtime, стабильный ino. Без fileStat у диска
   * mtime остаётся текущим временем: git перехеширует файл, зато не отдаёт устаревший статус.
   */
  async function statOf(rel: string) {
    const kind = await kindOf(rel);
    if (kind === 'directory') return stats(kind, 0, Date.now(), 1);
    if (disk.fileStat) {
      try {
        const { size, mtimeMs } = await disk.fileStat(rel);
        return stats(kind, size, mtimeMs, inoOf(rel));
      } catch {
        /* нет файла на диске: откатываемся к размеру, как раньше */
      }
    }
    const size = disk.fileSize ? await disk.fileSize(rel) : 0;
    return stats(kind, size, Date.now(), inoOf(rel));
  }

  return {
    promises: {
      async readFile(full: string, opts?: string | { encoding?: string | null }) {
        const rel = toRel(full);
        let bytes: Uint8Array;
        try {
          bytes = await disk.readBytes(rel);
        } catch {
          throw errno('ENOENT', `ENOENT: ${full}`);
        }
        const encoding = encodingOf(opts);
        if (encoding === 'utf8' || encoding === 'utf-8') return new TextDecoder().decode(bytes);
        return bytes;
      },
      async writeFile(full: string, data: Uint8Array | string) {
        const rel = toRel(full);
        if (!rel) throw errno('EISDIR', `EISDIR: ${full}`);
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
        await disk.writeBytes(rel, bytes);
      },
      async unlink(full: string) {
        const rel = toRel(full);
        await kindOf(rel);
        await disk.deleteEntry(rel, { recursive: false });
      },
      async readdir(full: string) {
        const rel = toRel(full);
        const kind = await kindOf(rel);
        if (kind !== 'directory') throw errno('ENOTDIR', `ENOTDIR: ${full}`);
        const items = await disk.listChildNames(rel);
        return items.map((item) => item.name);
      },
      async mkdir(full: string) {
        const rel = toRel(full);
        if (!rel) return;
        try {
          const kind = await disk.entryKind(rel);
          if (kind === 'directory') throw errno('EEXIST', `EEXIST: ${full}`);
          throw errno('EEXIST', `EEXIST: ${full}`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
          await disk.createDirectory(rel);
        }
      },
      async rmdir(full: string) {
        const rel = toRel(full);
        await kindOf(rel);
        await disk.deleteEntry(rel, { recursive: false });
      },
      async stat(full: string) {
        return statOf(toRel(full));
      },
      async lstat(full: string) {
        return statOf(toRel(full));
      },
      async chmod() {
        return undefined;
      },
      async readlink(full: string) {
        throw errno('EINVAL', `EINVAL: ${full}`);
      },
      async symlink() {
        throw errno('EPERM', 'symlinks are not supported');
      },
    },
  };
}
