import type { ProjectFs } from '../fs/workspace';

export type AutomationFileInfo = {
  name: string;
  path: string;
  ext: string;
};

/** Normalize a workspace-relative path. */
export function normalizeAutomationPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function fileExt(name: string): string {
  const i = name.lastIndexOf('.');
  if (i <= 0) return '';
  return name.slice(i + 1);
}

export function toAutomationFileInfo(relPath: string): AutomationFileInfo {
  const path = normalizeAutomationPath(relPath);
  const name = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
  return { name, path, ext: fileExt(name) };
}

export type AutomationTarget = {
  /** Directory of the menu node (parent when the node is a file; '' = project root). */
  currentDir: string;
  /** File path when the menu node is a file; otherwise ''. */
  currentFile: string;
};

/**
 * Split a context-menu path into `currentDir` / `currentFile`.
 * Folder (or root): currentDir = path, currentFile = ''.
 * File: currentDir = parent dir, currentFile = path.
 */
export function resolveAutomationTarget(
  menuPath: string,
  kind: 'file' | 'directory',
): AutomationTarget {
  const path = normalizeAutomationPath(menuPath);
  if (kind === 'directory' || !path) {
    return { currentDir: path, currentFile: '' };
  }
  const slash = path.lastIndexOf('/');
  if (slash < 0) return { currentDir: '', currentFile: path };
  return { currentDir: path.slice(0, slash), currentFile: path };
}

/**
 * One-level listing for `files(path)`.
 * Directory → only direct file children. File path → that one entry. Missing → [].
 */
export async function listFilesInDir(
  fs: ProjectFs,
  dirOrFile: string,
): Promise<AutomationFileInfo[]> {
  const rel = normalizeAutomationPath(dirOrFile);
  let kind: 'file' | 'directory';
  try {
    kind = rel ? await fs.entryKind(rel) : 'directory';
  } catch {
    return [];
  }

  if (kind === 'file') return [toAutomationFileInfo(rel)];

  const items = await fs.listDir(rel);
  return items.filter((item) => item.kind === 'file').map((item) => toAutomationFileInfo(item.path));
}

/** Lazy `files(path?)` for in-page JS automations and the console REPL. */
export function makeAutomationFiles(
  fs: ProjectFs,
  defaultDir: string,
): (dirPath?: string) => Promise<AutomationFileInfo[]> {
  return async (dirPath?: string) => {
    const raw = dirPath == null || dirPath === '' ? defaultDir : dirPath;
    return listFilesInDir(fs, raw);
  };
}

/** `readFile` binding for in-page JS automations and the console REPL. */
export function makeAutomationReadFile(
  fs: ProjectFs,
): (filePath: string) => Promise<string> {
  return async (filePath: string) => {
    const path = normalizeAutomationPath(filePath);
    if (!path) throw new Error('Путь пуст');
    return fs.readFile(path);
  };
}
