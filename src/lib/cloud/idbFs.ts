import type { GitIgnoreMatcher } from '../llm/gitignore';
import { tr } from '../i18n';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import { isTextLikePath, shouldIgnorePath, shouldSkipDirName } from '../llm/context-filter';
import type { FsNode, ProjectFs } from '../fs/workspace';
import {
  clearCloudProjectFiles,
  listCloudProjectEntries,
  putCloudProjectEntries,
  deleteCloudProjectEntry,
  getCloudProjectMeta,
  setCloudProjectMeta,
  type CloudFileEntry,
} from '../fs/cloudIdb';

/** Cloud workspace: files live in IndexedDB (source of truth for cloud projects). */
export class IdbWorkspaceFs implements ProjectFs {
  readonly backend = 'idb' as const;
  name: string;
  projectId: string;
  gitignore: GitIgnoreMatcher = emptyGitIgnoreMatcher();
  /** In-memory index: path → entry (content loaded for files). */
  private files = new Map<string, CloudFileEntry>();
  dirty = false;

  constructor(projectId: string, name: string, entries: CloudFileEntry[], dirty = false) {
    this.projectId = projectId;
    this.name = name;
    this.dirty = dirty;
    for (const e of entries) {
      this.files.set(normalizePath(e.path), e);
    }
  }

  static async open(projectId: string, name: string): Promise<IdbWorkspaceFs> {
    const meta = await getCloudProjectMeta(projectId);
    const entries = await listCloudProjectEntries(projectId);
    const displayName = meta?.name || name;
    return new IdbWorkspaceFs(projectId, displayName, entries, meta?.dirty ?? false);
  }

  static async createEmpty(projectId: string, name: string): Promise<IdbWorkspaceFs> {
    await clearCloudProjectFiles(projectId);
    await setCloudProjectMeta(projectId, { name, dirty: false, cloudSyncedAt: null });
    return new IdbWorkspaceFs(projectId, name, [], false);
  }

  /** Move IDB rows onto the server project id after the first cloud import. */
  async adoptServerProject(nextId: string): Promise<void> {
    if (!nextId || nextId === this.projectId) return;
    const previous = this.projectId;
    const entries = [...this.files.values()];
    await putCloudProjectEntries(nextId, entries);
    await setCloudProjectMeta(nextId, {
      name: this.name,
      dirty: this.dirty,
      cloudSyncedAt: null,
    });
    this.projectId = nextId;
    await clearCloudProjectFiles(previous);
  }

  setGitIgnore(matcher: GitIgnoreMatcher) {
    this.gitignore = matcher;
  }

  /** Every stored path, including ignored files and raw `.git` bytes. */
  exportEntries(): CloudFileEntry[] {
    return [...this.files.values()].map((entry) => ({
      ...entry,
      bytes: entry.bytes ? entry.bytes.slice() : undefined,
    }));
  }

  /** Rename the in-browser draft before the first cloud upload. */
  async setDisplayName(name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.name = trimmed;
    const meta = await getCloudProjectMeta(this.projectId);
    await setCloudProjectMeta(this.projectId, {
      name: trimmed,
      dirty: this.dirty,
      cloudSyncedAt: meta?.cloudSyncedAt ?? null,
    });
  }

  async markSynced(): Promise<void> {
    this.dirty = false;
    await setCloudProjectMeta(this.projectId, {
      name: this.name,
      dirty: false,
      cloudSyncedAt: new Date().toISOString(),
    });
  }

  async markDirty(): Promise<void> {
    if (this.dirty) return;
    this.dirty = true;
    await setCloudProjectMeta(this.projectId, {
      name: this.name,
      dirty: true,
      cloudSyncedAt: (await getCloudProjectMeta(this.projectId))?.cloudSyncedAt ?? null,
    });
  }

  /** Replace all files (used after unpack). */
  async replaceAll(entries: CloudFileEntry[]): Promise<void> {
    await clearCloudProjectFiles(this.projectId);
    await putCloudProjectEntries(this.projectId, entries);
    this.files.clear();
    for (const e of entries) {
      this.files.set(normalizePath(e.path), e);
    }
    await setCloudProjectMeta(this.projectId, {
      name: this.name,
      dirty: false,
      cloudSyncedAt: new Date().toISOString(),
    });
    this.dirty = false;
  }

  private filePaths(): string[] {
    return [...this.files.keys()].filter((p) => this.files.get(p)?.kind === 'file').sort();
  }

  private buildChildren(prefix: string): FsNode[] {
    const dirs = new Map<string, FsNode>();
    const files: FsNode[] = [];
    const pref = prefix ? prefix + '/' : '';
    for (const [path, entry] of this.files) {
      if (prefix && path !== prefix && !path.startsWith(pref)) continue;
      const rest = prefix ? path.slice(pref.length) : path;
      if (!rest) continue;
      const slash = rest.indexOf('/');
      if (slash === -1) {
        if (entry.kind === 'file') {
          files.push({ name: rest, path, kind: 'file' });
        } else {
          dirs.set(path, { name: rest, path, kind: 'directory', children: [] });
        }
      } else {
        const name = rest.slice(0, slash);
        const dirPath = prefix ? `${prefix}/${name}` : name;
        if (!dirs.has(dirPath)) {
          dirs.set(dirPath, { name, path: dirPath, kind: 'directory', children: [] });
        }
      }
    }
    // Also imply dirs from file paths
    for (const path of this.filePaths()) {
      if (prefix && !path.startsWith(pref)) continue;
      const rest = prefix ? path.slice(pref.length) : path;
      const slash = rest.indexOf('/');
      if (slash === -1) continue;
      const name = rest.slice(0, slash);
      const dirPath = prefix ? `${prefix}/${name}` : name;
      if (!dirs.has(dirPath)) {
        dirs.set(dirPath, { name, path: dirPath, kind: 'directory', children: [] });
      }
    }
    const dirNodes = [...dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirNodes) {
      d.children = this.buildChildren(d.path);
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return [...dirNodes, ...files];
  }

  async listDir(relPath = ''): Promise<FsNode[]> {
    const items = this.buildChildren(relPath);
    return items.filter((item) => {
      if (shouldIgnorePath(item.path, item.kind === 'directory', this.gitignore)) return false;
      return true;
    });
  }

  /** Directory listing without ignore filtering (rule discovery). */
  async listChildNames(relPath = ''): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    return this.buildChildren(relPath).map((n) => ({ name: n.name, kind: n.kind }));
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
    const path = normalizePath(relPath);
    const entry = this.files.get(path);
    if (!entry || entry.kind !== 'file') throw new Error(tr('lib.cloud.fileNotFound', { path: relPath }));
    if (entry.bytes) return entry.bytes;
    return new TextEncoder().encode(entry.content ?? '');
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const path = normalizePath(relPath);
    await this.ensureParentDirs(path);
    const entry: CloudFileEntry = { path, kind: 'file', bytes: new Uint8Array(data), mtimeMs: Date.now() };
    this.files.set(path, entry);
    await putCloudProjectEntries(this.projectId, [entry]);
    await this.markDirty();
  }

  async fileSize(relPath: string): Promise<number> {
    const path = normalizePath(relPath);
    const entry = this.files.get(path);
    if (!entry || entry.kind !== 'file') throw new Error(tr('lib.cloud.fileNotFound', { path: relPath }));
    if (entry.bytes) return entry.bytes.byteLength;
    return new TextEncoder().encode(entry.content ?? '').byteLength;
  }

  /** `mtimeMs` is 0 for rows that carry no write time (archive unpack, older data). */
  async fileStat(relPath: string): Promise<{ size: number; mtimeMs: number }> {
    const size = await this.fileSize(relPath);
    const entry = this.files.get(normalizePath(relPath));
    return { size, mtimeMs: entry?.mtimeMs ?? 0 };
  }

  async readFile(relPath: string, startLine?: number, endLine?: number): Promise<string> {
    const path = normalizePath(relPath);
    const entry = this.files.get(path);
    if (!entry || entry.kind !== 'file') throw new Error(tr('lib.cloud.fileNotFound', { path: relPath }));
    const text = entry.content ?? (entry.bytes ? new TextDecoder().decode(entry.bytes) : '');
    if (startLine == null && endLine == null) return text;
    const lines = text.split('\n');
    const s = Math.max(1, startLine ?? 1) - 1;
    const e = Math.min(lines.length, endLine ?? lines.length);
    return lines.slice(s, e).join('\n');
  }

  private async ensureParentDirs(path: string): Promise<void> {
    const parts = path.split('/');
    const batch: CloudFileEntry[] = [];
    for (let i = 1; i < parts.length; i++) {
      const dirPath = parts.slice(0, i).join('/');
      if (!this.files.has(dirPath)) {
        const dirEntry: CloudFileEntry = { path: dirPath, kind: 'directory' };
        this.files.set(dirPath, dirEntry);
        batch.push(dirEntry);
      }
    }
    if (batch.length) await putCloudProjectEntries(this.projectId, batch);
  }

  async writeFile(relPath: string, content: string, _create = true): Promise<void> {
    const path = normalizePath(relPath);
    await this.ensureParentDirs(path);
    const entry: CloudFileEntry = { path, kind: 'file', content, mtimeMs: Date.now() };
    this.files.set(path, entry);
    await putCloudProjectEntries(this.projectId, [entry]);
    await this.markDirty();
  }

  async createFile(relPath: string, content = ''): Promise<void> {
    await this.writeFile(relPath, content, true);
  }

  async createDirectory(relPath: string): Promise<void> {
    const path = normalizePath(relPath);
    if (!path) return;
    const parts = path.split('/');
    const batch: CloudFileEntry[] = [];
    for (let i = 1; i <= parts.length; i++) {
      const dirPath = parts.slice(0, i).join('/');
      if (!this.files.has(dirPath)) {
        const entry: CloudFileEntry = { path: dirPath, kind: 'directory' };
        this.files.set(dirPath, entry);
        batch.push(entry);
      }
    }
    if (batch.length) {
      await putCloudProjectEntries(this.projectId, batch);
      await this.markDirty();
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    await this.deleteEntry(relPath);
  }

  async deleteEntry(relPath: string, _opts?: { recursive?: boolean }): Promise<void> {
    const path = normalizePath(relPath);
    const prefix = path + '/';
    const toDelete: string[] = [];
    for (const p of this.files.keys()) {
      if (p === path || p.startsWith(prefix)) toDelete.push(p);
    }
    for (const p of toDelete) {
      this.files.delete(p);
      await deleteCloudProjectEntry(this.projectId, p);
    }
    await this.markDirty();
  }

  async renameFile(from: string, to: string): Promise<void> {
    await this.moveEntry(from, to);
  }

  async copyEntry(from: string, to: string): Promise<void> {
    if (from === to || to.startsWith(`${from}/`)) {
      throw new Error(tr('lib.fs.copyIntoSelf'));
    }
    const kind = await this.entryKind(from);
    if (kind === 'file') {
      const src = this.files.get(normalizePath(from));
      if (src?.bytes && src.content == null) {
        await this.writeBytes(to, src.bytes);
        return;
      }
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
    await this.deleteEntry(from);
  }

  async entryKind(relPath: string): Promise<'file' | 'directory'> {
    const path = normalizePath(relPath);
    const entry = this.files.get(path);
    if (entry) return entry.kind;
    const pref = path + '/';
    if ([...this.files.keys()].some((p) => p.startsWith(pref))) return 'directory';
    throw new Error(tr('lib.cloud.entryNotFound', { path: relPath }));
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

  async search(
    query: string,
    isRegex = false,
    maxResults = 50,
  ): Promise<{ path: string; line: number; text: string }[]> {
    const results: { path: string; line: number; text: string }[] = [];
    const re = isRegex ? new RegExp(query, 'i') : null;
    const needle = query.toLowerCase();
    for (const path of this.filePaths()) {
      if (results.length >= maxResults) break;
      if (!isTextLikePath(path) || shouldIgnorePath(path, false, this.gitignore)) continue;
      try {
        const text = await this.readFile(path);
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const hit = re ? re.test(line) : line.toLowerCase().includes(needle);
          if (hit) {
            results.push({ path, line: i + 1, text: line.slice(0, 240) });
            if (results.length >= maxResults) break;
          }
        }
      } catch {
        /* skip */
      }
    }
    return results;
  }

  async applyPatch(relPath: string, oldText: string, newText: string): Promise<void> {
    const content = await this.readFile(relPath);
    if (!content.includes(oldText)) {
      throw new Error(`apply_patch: old_text not found in ${relPath}`);
    }
    await this.writeFile(relPath, content.replace(oldText, newText), false);
  }

  async listPaths(max = 400): Promise<string[]> {
    const out: string[] = [];
    for (const [path, entry] of [...this.files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (out.length >= max) break;
      out.push(path + (entry.kind === 'directory' ? '/' : ''));
    }
    return out;
  }

  /** All file contents for packing. Stored `bytes` win over text; `.git` is never gitignored out. */
  collectFiles(): { path: string; data: Uint8Array }[] {
    const out: { path: string; data: Uint8Array }[] = [];
    for (const [path, entry] of this.files) {
      if (entry.kind !== 'file') continue;
      const underGit = path === '.git' || path.startsWith('.git/');
      if (!underGit && shouldIgnorePath(path, false, this.gitignore)) continue;
      const data = entry.bytes ?? new TextEncoder().encode(entry.content ?? '');
      out.push({ path, data });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}
