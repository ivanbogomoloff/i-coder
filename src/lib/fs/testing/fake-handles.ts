/**
 * In-memory File System Access handles for tests. A file behaves like Chrome's lock:
 * while a writable is open, a second createWritable() throws NoModificationAllowedError.
 */

export type FakeStats = {
  createWritableCalls: number;
  /** createWritable() calls that hit a file which was still locked. */
  lockConflicts: number;
  /** getFileHandle / getDirectoryHandle calls made with { create: true }. */
  createLookups: number;
};

export function newStats(): FakeStats {
  return { createWritableCalls: 0, lockConflicts: 0, createLookups: 0 };
}

function noModification(): DOMException {
  return new DOMException(
    'An attempt was made to write to a file or directory which could not be modified due to the state of the underlying filesystem.',
    'NoModificationAllowedError',
  );
}

export class FakeFileHandle {
  readonly kind = 'file' as const;
  /** Raw bytes, so binary files (like .git/index) survive a round trip. */
  data = new Uint8Array(0);
  /** Время последней записи через writable, как File.lastModified. */
  modified = Date.now();
  locked = false;
  /** The next write() call throws once (simulates a failed write mid-stream). */
  failNextWrite = false;

  constructor(
    readonly name: string,
    private readonly stats: FakeStats,
  ) {}

  get text(): string {
    return new TextDecoder().decode(this.data);
  }

  async getFile() {
    const bytes = this.data.slice();
    return {
      size: bytes.length,
      lastModified: this.modified,
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    };
  }

  async createWritable() {
    this.stats.createWritableCalls += 1;
    if (this.locked) {
      this.stats.lockConflicts += 1;
      throw noModification();
    }
    this.locked = true;
    const chunks: Uint8Array[] = [];
    return {
      write: async (data: string | Uint8Array) => {
        if (this.failNextWrite) {
          this.failNextWrite = false;
          throw new Error('simulated write failure');
        }
        chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data));
      },
      close: async () => {
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const next = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          next.set(c, offset);
          offset += c.length;
        }
        this.data = next;
        this.modified = Date.now();
        this.locked = false;
      },
      abort: async () => {
        this.locked = false;
      },
    };
  }
}

export class FakeDirHandle {
  readonly kind = 'directory' as const;
  readonly children = new Map<string, FakeDirHandle | FakeFileHandle>();

  constructor(
    readonly name: string,
    private readonly stats: FakeStats,
  ) {}

  async getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FakeDirHandle> {
    if (opts?.create) this.stats.createLookups += 1;
    const cur = this.children.get(name);
    if (cur instanceof FakeDirHandle) return cur;
    if (cur) throw new DOMException(`${name} is not a directory`, 'TypeMismatchError');
    if (!opts?.create) throw new DOMException(`${name} not found`, 'NotFoundError');
    const dir = new FakeDirHandle(name, this.stats);
    this.children.set(name, dir);
    return dir;
  }

  async getFileHandle(name: string, opts?: { create?: boolean }): Promise<FakeFileHandle> {
    if (opts?.create) this.stats.createLookups += 1;
    const cur = this.children.get(name);
    if (cur instanceof FakeFileHandle) return cur;
    if (cur) throw new DOMException(`${name} is not a file`, 'TypeMismatchError');
    if (!opts?.create) throw new DOMException(`${name} not found`, 'NotFoundError');
    const file = new FakeFileHandle(name, this.stats);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) throw new DOMException(`${name} not found`, 'NotFoundError');
  }

  async *entries(): AsyncGenerator<[string, FakeDirHandle | FakeFileHandle]> {
    for (const entry of [...this.children.entries()]) yield entry;
  }
}

/** Build a fake project root with a stats recorder. Paths are relative to the root. */
export function createFakeRoot(name = 'project'): {
  root: FileSystemDirectoryHandle;
  stats: FakeStats;
  file(path: string): FakeFileHandle | undefined;
} {
  const stats = newStats();
  const root = new FakeDirHandle(name, stats);
  return {
    root: root as unknown as FileSystemDirectoryHandle,
    stats,
    file(path: string) {
      const parts = path.split('/').filter(Boolean);
      let dir: FakeDirHandle = root;
      for (const part of parts.slice(0, -1)) {
        const next = dir.children.get(part);
        if (!(next instanceof FakeDirHandle)) return undefined;
        dir = next;
      }
      const leaf = dir.children.get(parts[parts.length - 1]);
      return leaf instanceof FakeFileHandle ? leaf : undefined;
    },
  };
}
