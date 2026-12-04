import { get, writable } from 'svelte/store';
import { openFiles, setOpenFileContent } from '../../fs/editor';
import { getWorkspace, gitignoreStore } from '../../fs/store';
import { isDesktop } from '../../platform/detect';
import { looksBinaryContent, MAX_INDEX_FILE_BYTES } from '../../search/search-filter';
import { useNativeGit } from '../backend';
import { countConflicts, resolveAllConflicts, type ConflictAction } from './conflict-parse';

/** Предел на число файлов при скане. Защита от очень больших деревьев. */
const MAX_SCAN_FILES = 20_000;
const SCAN_CONCURRENCY = 4;
const REFRESH_DEBOUNCE_MS = 200;

/** Режим «Разрешить конфликты» включён: в левой панели вместо обычного дерева. */
export const conflictMode = writable(false);
/** Файлы, в которых на момент скана нашлись маркеры. Список не сокращается до выхода из режима. */
export const conflictFiles = writable<string[]>([]);
/** Число блоков конфликта по файлу. 0 значит файл разрешён. */
export const conflictCounts = writable<Record<string, number>>({});
export const conflictScanning = writable(false);

let scanToken = 0;
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

type ConflictWalkFs = {
  listChildNames(relPath?: string): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
};

/**
 * Файлы проекта, кроме `.git` и путей из `.gitignore`.
 * Поисковый фильтр (junk, text-like) не применяется: конфликт может быть в lock-файле.
 */
export async function listConflictCandidates(fs: ConflictWalkFs): Promise<string[]> {
  const ignore = get(gitignoreStore);
  const out: string[] = [];
  const walk = async (rel = ''): Promise<void> => {
    if (out.length >= MAX_SCAN_FILES) return;
    let items: { name: string; kind: 'file' | 'directory' }[];
    try {
      items = await fs.listChildNames(rel);
    } catch {
      return;
    }
    for (const item of items) {
      if (out.length >= MAX_SCAN_FILES) return;
      if (item.name === '.git') continue;
      const path = rel ? `${rel}/${item.name}` : item.name;
      if (ignore.ignores(path, item.kind === 'directory')) continue;
      if (item.kind === 'directory') {
        await walk(path);
        continue;
      }
      out.push(path);
    }
  };
  await walk('');
  return out;
}

/** Несохранённый буфер git не видит. Игнорируемый открытый файл в список не входит. */
function withOpenMarkers(paths: string[]): string[] {
  const ignore = get(gitignoreStore);
  const seen = new Set(paths);
  for (const file of get(openFiles)) {
    if (seen.has(file.path) || ignore.ignores(file.path, false)) continue;
    if (!file.content.includes('<<<<<<<')) continue;
    seen.add(file.path);
  }
  return [...seen];
}

/** Десктоп с системным git: один `git grep`. Иначе null — обход дерева. */
async function desktopConflictPaths(): Promise<string[] | null> {
  const fs = getWorkspace();
  const root = fs && 'rootPath' in fs && typeof fs.rootPath === 'string' ? fs.rootPath : '';
  const desktop = isDesktop();
  const gitAvailable =
    desktop && fs?.backend === 'native' && root ? await (await import('../native')).nativeGitAvailable() : false;
  if (!fs || !useNativeGit({ desktop, backend: fs.backend, rootPath: root, gitAvailable }) || !root) {
    return null;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const paths = await invoke<string[]>('git_conflict_paths', { dir: root });
  return withOpenMarkers(paths);
}

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await worker(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

/**
 * Скан проекта на маркеры конфликта. На десктопе список даёт `git grep`
 * (он применяет `.gitignore`). Иначе обход пропускает игнорируемые пути.
 * Открытые файлы читаются из редактора, остальные — с диска.
 * Бинарники и файлы больше `MAX_INDEX_FILE_BYTES` пропускаются.
 */
export async function scanConflicts(): Promise<void> {
  const token = ++scanToken;
  conflictScanning.set(true);
  try {
    const fs = getWorkspace();
    if (!fs) {
      conflictFiles.set([]);
      conflictCounts.set({});
      return;
    }
    const native = await desktopConflictPaths();
    if (token !== scanToken) return;
    const candidates = native ?? (await listConflictCandidates(fs));
    if (token !== scanToken) return;

    const open = get(openFiles);
    const found: Record<string, number> = {};
    await runPool(candidates, SCAN_CONCURRENCY, async (path) => {
      if (token !== scanToken) return;
      const openFile = open.find((f) => f.path === path);
      let text: string;
      try {
        if (openFile) {
          text = openFile.content;
        } else {
          if (fs.fileStat) {
            const stat = await fs.fileStat(path).catch(() => null);
            if (stat && stat.size > MAX_INDEX_FILE_BYTES) return;
          }
          text = await fs.readFile(path);
        }
      } catch {
        return;
      }
      if (looksBinaryContent(text)) return;
      const n = countConflicts(text);
      if (n > 0) found[path] = n;
    });
    if (token !== scanToken) return;

    const paths = Object.keys(found).sort();
    conflictFiles.set(paths);
    conflictCounts.set(found);
  } finally {
    if (token === scanToken) conflictScanning.set(false);
  }
}

/** Вход в режим: включить и просканировать проект. Пункт меню Git. */
export async function openMergeResolver(): Promise<void> {
  conflictMode.set(true);
  await scanConflicts();
}

/** Выход из режима. Отменяет идущий скан и сбрасывает счётчики. */
export function closeMergeResolver(): void {
  scanToken += 1;
  for (const timer of refreshTimers.values()) clearTimeout(timer);
  refreshTimers.clear();
  conflictMode.set(false);
  conflictScanning.set(false);
  conflictFiles.set([]);
  conflictCounts.set({});
}

function applyConflictCount(path: string, count: number): void {
  conflictCounts.update((cur) => {
    if (count === 0 && !(path in cur)) return cur;
    return { ...cur, [path]: count };
  });
  if (count > 0) {
    conflictFiles.update((list) => (list.includes(path) ? list : [...list, path].sort()));
  }
}

/**
 * Пересчёт счётчика файла при правке. Вызывается из `updateFileContent` на каждое изменение,
 * поэтому с debounce. Вне режима ничего не делает.
 */
export function scheduleConflictRefresh(path: string, text: string): void {
  if (!get(conflictMode)) return;
  const pending = refreshTimers.get(path);
  if (pending) clearTimeout(pending);
  refreshTimers.set(
    path,
    setTimeout(() => {
      refreshTimers.delete(path);
      if (!get(conflictMode)) return;
      applyConflictCount(path, countConflicts(text));
    }, REFRESH_DEBOUNCE_MS),
  );
}

/**
 * Принять все конфликты файла одной стороной и сразу записать на диск.
 * Открытая вкладка синхронизируется через `setOpenFileContent` (без dirty).
 */
export async function acceptAllFileConflicts(
  path: string,
  action: Extract<ConflictAction, 'current' | 'incoming'>,
): Promise<void> {
  const fs = getWorkspace();
  if (!fs) throw new Error('Проект не открыт');

  const open = get(openFiles).find((f) => f.path === path);
  const text = open ? open.content : await fs.readFile(path);
  const resolved = resolveAllConflicts(text, action);

  await fs.writeFile(path, resolved, false);
  if (get(openFiles).some((f) => f.path === path)) {
    setOpenFileContent(path, resolved);
  } else {
    applyConflictCount(path, countConflicts(resolved));
  }
}
