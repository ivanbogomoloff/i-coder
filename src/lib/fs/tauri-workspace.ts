import { invoke } from '@tauri-apps/api/core';
import { tr } from '../i18n';
import { open } from '@tauri-apps/plugin-dialog';
import {
  copyFile,
  exists,
  mkdir,
  readDir,
  readFile,
  readTextFile,
  remove,
  rename,
  startAccessingSecurityScopedResource,
  stat,
  writeFile as writeBinaryFile,
  writeTextFile,
} from '@tauri-apps/plugin-fs';
import type { GitIgnoreMatcher } from '../llm/gitignore';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import { isTextLikePath, shouldIgnorePath, shouldSkipDirName } from '../llm/context-filter';
import type { FsNode, ProjectFs } from './workspace';

function pathSep(root: string): '\\' | '/' {
  return root.includes('\\') ? '\\' : '/';
}

function pathBaseName(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function absPath(root: string, relPath: string): string {
  const sep = pathSep(root);
  const parts = relPath.split('/').filter((seg) => seg && seg !== '.');
  if (parts.some((seg) => seg === '..')) {
    throw new Error(`Path must not contain "..": ${relPath}`);
  }
  const base = root.replace(/[\\/]+$/, '');
  if (!parts.length) return base;
  return `${base}${sep}${parts.join(sep)}`;
}

function parentRel(relPath: string): string {
  const parts = relPath.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

/** Grant the FS plugin recursive access to a project directory chosen by the user. */
export async function allowNativeRoot(root: string): Promise<void> {
  await invoke('allow_project_dir', { path: root });
  try {
    await startAccessingSecurityScopedResource(root);
  } catch {
    /* Linux, Windows, and unsigned mac builds have no security-scoped URL. */
  }
}

export async function nativeRootReady(root: string): Promise<boolean> {
  await allowNativeRoot(root);
  return exists(root);
}

function parentDir(abs: string): string {
  const trimmed = abs.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index > 0 ? trimmed.slice(0, index) : '';
}

/** Save dialog, then write text. Returns false when the user cancels. */
export async function saveTextWithDialog(defaultName: string, title: string, content: string): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const { writeTextFile } = await import('@tauri-apps/plugin-fs');
  const dest = await save({ defaultPath: defaultName, title });
  if (typeof dest !== 'string' || !dest) return false;
  const parent = parentDir(dest);
  if (parent) await allowNativeRoot(parent);
  await writeTextFile(dest, content);
  return true;
}

/** Save dialog, then write bytes. Returns false when the user cancels. */
export async function saveBytesWithDialog(defaultName: string, title: string, data: Uint8Array): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  const dest = await save({ defaultPath: defaultName, title });
  if (typeof dest !== 'string' || !dest) return false;
  const parent = parentDir(dest);
  if (parent) await allowNativeRoot(parent);
  await writeFile(dest, data);
  return true;
}

export type StartupProject = { kind: 'folder' | 'cloud'; value: string };

/** Folder or cloud id passed on the command line of this process, if any. */
export async function startupProject(): Promise<StartupProject | null> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<StartupProject | null>('startup_project');
}

/** Launch another app process with this folder or cloud project. */
export async function openProjectInNewWindow(target: StartupProject): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_project_in_new_window', { kind: target.kind, value: target.value });
}

/** Exit this desktop process. Other windows opened as separate processes stay running. */
export async function quitDesktopApp(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('quit_app');
}

/** OS directory picker. Returns null when the user cancels. */
export async function pickNativeDirectory(): Promise<string | null> {
  const picked = await open({
    directory: true,
    multiple: false,
    title: tr('lib.fs.openFolderTitle'),
  });
  if (typeof picked !== 'string' || !picked) return null;
  await allowNativeRoot(picked);
  return picked;
}

/** Local project rooted at an absolute OS path. */
export class TauriWorkspaceFs implements ProjectFs {
  readonly backend = 'native' as const;
  readonly rootPath: string;
  name: string;
  gitignore: GitIgnoreMatcher = emptyGitIgnoreMatcher();

  constructor(rootPath: string) {
    this.rootPath = rootPath;
    this.name = pathBaseName(rootPath);
  }

  setGitIgnore(matcher: GitIgnoreMatcher) {
    this.gitignore = matcher;
  }

  private abs(relPath: string): string {
    return absPath(this.rootPath, relPath);
  }

  async listDir(relPath = ''): Promise<FsNode[]> {
    const entries = await readDir(this.abs(relPath));
    const items: FsNode[] = [];
    for (const entry of entries) {
      if (!entry.name || entry.name === '.' || entry.name === '..') continue;
      const kind = entry.isDirectory ? 'directory' : 'file';
      if (!entry.isDirectory && !entry.isFile && !entry.isSymlink) continue;
      const path = relPath ? `${relPath}/${entry.name}` : entry.name;
      if (shouldIgnorePath(path, kind === 'directory', this.gitignore)) continue;
      items.push({ name: entry.name, path, kind });
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return items;
  }

  async listChildNames(relPath = ''): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    const entries = await readDir(this.abs(relPath));
    const items: { name: string; kind: 'file' | 'directory' }[] = [];
    for (const entry of entries) {
      if (!entry.name || entry.name === '.' || entry.name === '..') continue;
      if (!entry.isDirectory && !entry.isFile && !entry.isSymlink) continue;
      items.push({ name: entry.name, kind: entry.isDirectory ? 'directory' : 'file' });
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
        if (depth + 1 >= maxDepth) continue;
        item.children = await this.walkTree(maxDepth, item.path, depth + 1);
      }
    }
    return items;
  }

  async readBytes(relPath: string): Promise<Uint8Array> {
    return readFile(this.abs(relPath));
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const abs = this.abs(relPath);
    await mkdir(absPath(this.rootPath, parentRel(relPath) || ''), { recursive: true });
    await writeBinaryFile(abs, new Uint8Array(data));
  }

  async fileSize(relPath: string): Promise<number> {
    const info = await stat(this.abs(relPath));
    return info.size;
  }

  /** `mtimeMs` is 0 when the OS reports no modification time. */
  async fileStat(relPath: string): Promise<{ size: number; mtimeMs: number }> {
    const info = await stat(this.abs(relPath));
    return { size: info.size, mtimeMs: info.mtime?.getTime() ?? 0 };
  }

  async readFile(relPath: string, startLine?: number, endLine?: number): Promise<string> {
    const text = await readTextFile(this.abs(relPath));
    if (startLine == null && endLine == null) return text;
    const lines = text.split('\n');
    const start = Math.max(1, startLine ?? 1) - 1;
    const end = Math.min(lines.length, endLine ?? lines.length);
    return lines.slice(start, end).join('\n');
  }

  async writeFile(relPath: string, content: string, create = true): Promise<void> {
    const abs = this.abs(relPath);
    if (create) await mkdir(absPath(this.rootPath, parentRel(relPath) || ''), { recursive: true });
    await writeTextFile(abs, content);
  }

  async createFile(relPath: string, content = ''): Promise<void> {
    await this.writeFile(relPath, content, true);
  }

  async createDirectory(relPath: string): Promise<void> {
    await mkdir(this.abs(relPath), { recursive: true });
  }

  async deleteFile(relPath: string): Promise<void> {
    await this.deleteEntry(relPath);
  }

  async deleteEntry(relPath: string, opts?: { recursive?: boolean }): Promise<void> {
    await remove(this.abs(relPath), { recursive: opts?.recursive ?? true });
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
      const parent = parentRel(to);
      if (parent) await this.createDirectory(parent);
      await copyFile(this.abs(from), this.abs(to));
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
    const parent = parentRel(to);
    if (parent) await this.createDirectory(parent);
    await rename(this.abs(from), this.abs(to));
  }

  async entryKind(relPath: string): Promise<'file' | 'directory'> {
    const info = await stat(this.abs(relPath));
    if (info.isDirectory) return 'directory';
    return 'file';
  }

  async exists(relPath: string): Promise<boolean> {
    if (!relPath) return exists(this.rootPath);
    return exists(this.abs(relPath));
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
        if (item.kind === 'directory') await walk(item.path, depth + 1);
      }
    };
    await walk();
    return out;
  }
}
