import { get } from 'svelte/store';
import { getWorkspace } from '../fs/store';
import { isDesktop } from '../platform/detect';
import { currentBranchStore, hasGitStore, refreshStagedPaths, setCurrentBranch } from './repo';

const INTERVAL_MS = 1000;

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let generation = 0;

type HeadSource = {
  readFile(relPath: string): Promise<string>;
  rootPath?: string;
};

/** `ref: refs/heads/…` → имя ветки. Сырой oid (detached) → `HEAD`, как `rev-parse --abbrev-ref`. */
export function branchNameFromHead(head: string): string | null {
  const line = head.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!line) return null;
  const ref = /^ref:\s+refs\/heads\/(.+)$/.exec(line);
  if (ref) {
    const name = ref[1].trim();
    return name || null;
  }
  if (/^[0-9a-f]{40}$/i.test(line)) return 'HEAD';
  return null;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(path);
}

function pathSep(path: string): '\\' | '/' {
  return path.includes('\\') ? '\\' : '/';
}

/** Абсолютный gitdir из строки `gitdir:` (абсолютной или относительно корня проекта). */
export function resolveGitdir(root: string, gitdir: string): string {
  const trimmed = gitdir.trim();
  if (!trimmed) return '';
  if (isAbsolutePath(trimmed)) return trimmed.replace(/[\\/]+$/, '');
  if (!root) return '';
  const sep = pathSep(root);
  const rootParts = root.split(/[\\/]/).filter((part, index) => part !== '' || index === 0);
  const stack = rootParts.slice();
  for (const part of trimmed.split(/[\\/]/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    stack.push(part);
  }
  if (stack[0] === '') return `/${stack.slice(1).join('/')}`;
  return stack.join(sep);
}

async function readGitHead(fs: HeadSource): Promise<string> {
  try {
    return await fs.readFile('.git/HEAD');
  } catch {
    const pointer = await fs.readFile('.git');
    const match = /^gitdir:\s*(.+)\s*$/m.exec(pointer);
    if (!match) throw new Error('gitdir');
    const gitdir = resolveGitdir(fs.rootPath ?? '', match[1]);
    if (!gitdir) throw new Error('gitdir');
    const { allowNativeRoot } = await import('../fs/tauri-workspace');
    await allowNativeRoot(gitdir);
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    return readTextFile(`${gitdir}${pathSep(gitdir)}HEAD`);
  }
}

/** Один проход: прочитать HEAD и, если ветка другая, обновить подпись. */
export async function pollBranchHead(): Promise<void> {
  if (ticking) return;
  if (!isDesktop()) return;
  const fs = getWorkspace();
  if (!fs || fs.backend !== 'native') return;
  ticking = true;
  const gen = generation;
  try {
    const head = await readGitHead(fs);
    if (gen !== generation) return;
    if (!get(hasGitStore)) return;
    const name = branchNameFromHead(head);
    if (name == null || name === get(currentBranchStore)) return;
    setCurrentBranch(name);
    if (gen !== generation) return;
    await refreshStagedPaths();
  } catch {
    /* Файл на миг недоступен: следующий тик прочитает снова. */
  } finally {
    if (gen === generation) ticking = false;
  }
}

/** Опрос `.git/HEAD` раз в секунду. Повторный вызов таймер не перезапускает. */
export function startBranchWatch(): void {
  if (timer != null) return;
  if (!isDesktop()) return;
  const fs = getWorkspace();
  if (!fs || fs.backend !== 'native') return;
  timer = setInterval(() => {
    void pollBranchHead();
  }, INTERVAL_MS);
}

export function stopBranchWatch(): void {
  generation += 1;
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  ticking = false;
}
