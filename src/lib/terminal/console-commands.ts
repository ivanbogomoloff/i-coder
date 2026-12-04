import { get } from 'svelte/store';
import { tr } from '../i18n';
import {
  makeAutomationFiles,
  makeAutomationReadFile,
  normalizeAutomationPath,
  type AutomationFileInfo,
} from '../automation/files';
import { getActiveFilePath } from '../fs/editor';
import { getWorkspace, type AnyWorkspaceFs } from '../fs/store';
import type { ProjectFs } from '../fs/workspace';
import {
  blobText,
  branches,
  compareWorktree,
  hasGitStore,
  headOid,
  searchCommits,
} from '../git/repo';
import { unifiedDiff } from '../git/unified-diff';

export type ConsoleCommandBindings = {
  currentDir: string;
  currentFile: string;
  readFile: (filePath: string) => Promise<string>;
  ls: (dirPath?: string) => Promise<string>;
  files: (dirPath?: string) => Promise<AutomationFileInfo[]>;
  cat: (filePath: string) => Promise<string>;
  tail: (filePath: string, lines?: number) => Promise<string>;
  echo: (...args: unknown[]) => string;
  git: (...args: unknown[]) => Promise<string>;
};

const SHELL_COMMANDS = new Set(['ls', 'files', 'cat', 'tail', 'echo', 'git']);

/** True when the whole line is a shell-style command, not JS. */
export function isShellCommandLine(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed) return false;
  // Parentheses / decls / await mean a JS expression or statement.
  if (/[()=`{};]|=>|\breturn\b|\bconst\b|\blet\b|\bvar\b|\bawait\b|\bfunction\b|\bclass\b/.test(trimmed)) {
    return false;
  }
  const first = splitShellArgs(trimmed)[0];
  return Boolean(first && SHELL_COMMANDS.has(first));
}

/** Split a shell-like line into words (supports single/double quotes). */
export function splitShellArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Resolve a workspace-relative path.
 * Empty / `.` → currentDir. Paths with `..` are resolved from currentDir.
 * Other paths are relative to the project root. Absolute / `~` are rejected.
 */
export function resolveConsolePath(currentDir: string, raw: string | undefined | null): string {
  const base = normalizeAutomationPath(currentDir);
  const input = (raw ?? '').trim();
  if (!input || input === '.') return base;
  if (input.startsWith('/') || /^[A-Za-z]:[\\/]/.test(input) || input.startsWith('~')) {
    throw new Error(tr('modules.console.pathRelative'));
  }
  const normalizedInput = normalizeAutomationPath(input.replace(/^\.\//, ''));
  if (normalizedInput === '..' || normalizedInput.startsWith('../') || normalizedInput.includes('/../')) {
    return normalizeSegments([...baseSegments(base), ...normalizedInput.split('/')].join('/'));
  }
  return normalizeSegments(normalizedInput);
}

function baseSegments(base: string): string[] {
  return base ? base.split('/') : [];
}

function normalizeSegments(path: string): string {
  const parts: string[] = [];
  for (const part of normalizeAutomationPath(path).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) throw new Error(tr('modules.console.pathOutside'));
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function requireFs(): ProjectFs {
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('modules.common.openProjectFirst'));
  return fs;
}

function defaultDirOf(currentDir: string, dirPath?: string): string {
  if (dirPath == null || dirPath === '' || dirPath === '.') return currentDir;
  return resolveConsolePath(currentDir, dirPath);
}

export async function consoleLs(fs: ProjectFs, currentDir: string, dirPath?: string): Promise<string> {
  const dir = defaultDirOf(currentDir, dirPath);
  const items = await fs.listDir(dir);
  return items.map((item) => (item.kind === 'directory' ? `${item.name}/` : item.name)).join('\n');
}

export async function consoleCat(fs: ProjectFs, currentDir: string, filePath: string): Promise<string> {
  const path = resolveConsolePath(currentDir, filePath);
  if (!path) throw new Error(tr('modules.console.specifyFile'));
  return fs.readFile(path);
}

export async function consoleTail(
  fs: ProjectFs,
  currentDir: string,
  filePath: string,
  lines = 10,
): Promise<string> {
  const n = Number.isFinite(lines) && lines > 0 ? Math.floor(lines) : 10;
  const text = await consoleCat(fs, currentDir, filePath);
  const all = text.split('\n');
  if (all.length && all[all.length - 1] === '') all.pop();
  return all.slice(-n).join('\n');
}

export function consoleEcho(...args: unknown[]): string {
  return args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
}

export async function consoleGit(args: string[]): Promise<string> {
  if (!get(hasGitStore)) {
    const fs = getWorkspace();
    if (!fs || !(await fs.exists('.git'))) {
      throw new Error(tr('modules.console.noGit'));
    }
  }
  const sub = (args[0] ?? '').trim();
  if (!sub) {
    return tr('modules.console.gitUsage');
  }
  if (sub === 'status') {
    const [modified, staged] = await Promise.all([
      compareWorktree('modified'),
      compareWorktree('staged'),
    ]);
    const lines: string[] = [];
    if (staged.files.length) {
      lines.push(tr('modules.console.staged'));
      for (const f of staged.files) lines.push(`  ${f.path}`);
    }
    if (modified.files.length) {
      lines.push(tr('modules.console.modified'));
      for (const f of modified.files) lines.push(`  ${f.path}`);
    }
    return lines.length ? lines.join('\n') : tr('modules.console.clean');
  }
  if (sub === 'log') {
    let depth = 20;
    const nIdx = args.indexOf('-n');
    if (nIdx >= 0 && args[nIdx + 1]) {
      const parsed = Number(args[nIdx + 1]);
      if (Number.isFinite(parsed) && parsed > 0) depth = Math.floor(parsed);
    }
    const entries = await searchCommits('', depth);
    return entries
      .map((e) => `${e.oid.slice(0, 7)} ${e.message.trim().split('\n')[0] ?? ''}`)
      .join('\n');
  }
  if (sub === 'branch') {
    const info = await branches();
    return info.names
      .map((name) => (name === info.current ? `* ${name}` : `  ${name}`))
      .join('\n');
  }
  if (sub === 'diff') {
    const path = args[1]?.trim();
    if (!path) {
      const modified = await compareWorktree('modified');
      return modified.files.length
        ? modified.files.map((f) => f.path).join('\n')
        : tr('modules.common.noChanges');
    }
    const rel = normalizeAutomationPath(path);
    const oid = await headOid();
    const [before, after] = await Promise.all([
      blobText(oid, rel),
      requireFs().readFile(rel).catch(() => ''),
    ]);
    return unifiedDiff(rel, before, after);
  }
  throw new Error(tr('modules.console.unknownGit', { sub }));
}

export function makeConsoleBindings(
  fs: ProjectFs,
  currentDir: string,
  currentFile: string,
): ConsoleCommandBindings {
  const files = makeAutomationFiles(fs, currentDir);
  const readFile = makeAutomationReadFile(fs);
  return {
    currentDir,
    currentFile,
    readFile,
    ls: (dirPath?: string) => consoleLs(fs, currentDir, dirPath),
    files: (dirPath?: string) => {
      if (dirPath == null || dirPath === '' || dirPath === '.') return files();
      return files(resolveConsolePath(currentDir, dirPath));
    },
    cat: (filePath: string) => consoleCat(fs, currentDir, filePath),
    tail: (filePath: string, lines?: number) => consoleTail(fs, currentDir, filePath, lines),
    echo: (...args: unknown[]) => consoleEcho(...args),
    git: async (...raw: unknown[]) => {
      const args = raw.map((a) => String(a));
      return consoleGit(args);
    },
  };
}

/** Run a shell-style console line. Returns stdout text. */
export async function runShellCommandLine(
  source: string,
  bindings: ConsoleCommandBindings,
): Promise<string> {
  const args = splitShellArgs(source.trim());
  const cmd = args[0];
  if (!cmd || !SHELL_COMMANDS.has(cmd)) {
    throw new Error(tr('modules.console.unknownCmd', { cmd: cmd ?? '' }));
  }
  if (cmd === 'ls') return bindings.ls(args[1]);
  if (cmd === 'files') {
    const listed = await bindings.files(args[1]);
    return JSON.stringify(listed, null, 2);
  }
  if (cmd === 'cat') {
    if (!args[1]) throw new Error(tr('modules.console.specifyFile'));
    return bindings.cat(args[1]);
  }
  if (cmd === 'tail') {
    let lines = 10;
    let file = args[1];
    if (args[1] === '-n') {
      const parsed = Number(args[2]);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(tr('modules.console.badN'));
      lines = Math.floor(parsed);
      file = args[3];
    }
    if (!file) throw new Error(tr('modules.console.specifyFile'));
    return bindings.tail(file, lines);
  }
  if (cmd === 'echo') return bindings.echo(...args.slice(1));
  return bindings.git(...args.slice(1));
}

/** Active editor file → currentFile / currentDir for the console. */
export function editorPathsForConsole(fs: AnyWorkspaceFs | null = getWorkspace()): {
  currentDir: string;
  currentFile: string;
} {
  if (!fs) return { currentDir: '', currentFile: '' };
  const active = getActiveFilePath();
  if (!active) return { currentDir: '', currentFile: '' };
  const path = normalizeAutomationPath(active);
  const slash = path.lastIndexOf('/');
  if (slash < 0) return { currentDir: '', currentFile: path };
  return { currentDir: path.slice(0, slash), currentFile: path };
}
