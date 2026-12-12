import { get, writable } from 'svelte/store';
import { openCommitDiffTab, showTab } from '../fs/editor';
import type { GitBranches, GitFileStat, GitLogEntry } from './backend';
import { COMPARE_TAB } from './compare-id';
import {
  commitDiffs,
  commitLoadCurrent,
  nextCommitLoadToken,
  patchCommitDiff,
  upsertCommitSession,
} from './commit-diff';
import {
  compareKey,
  statsFromFiles,
  type CompareStat,
} from './compare-model';
import { defaultCompareTarget } from './line-diff';
import { resetIsoGitCache } from './iso';
import { branches, compareBranches, compareCommit, compareFileCounts, compareWorktree } from './repo';
import { clearReviewThreads } from './review-threads';

export type { CompareStat } from './compare-model';

export type CompareScope = 'committed' | 'modified' | 'staged';

export type CompareMode =
  | { kind: 'branches'; source: string; target: string }
  | { kind: 'worktree'; scope: 'modified' | 'staged' }
  | { kind: 'commit'; oid: string; parent: string | null; label: string };

/** Пара веток, чтобы вернуться в «Коммиты» после «Изменённые» или «Индекс». */
let rememberedBranches: { source: string; target: string } | null = null;

/** Снимок сравнения. Живёт, пока открыта вкладка «Сравнение». */
export type CompareSnapshot = {
  key: string;
  files: GitFileStat[];
  baseOid: string;
  headOid: string;
  collapseByDefault: boolean;
  loading: boolean;
  error: string;
};

const COUNT_CONCURRENCY = 4;
const COUNT_FLUSH_MS = 60;

export const compareMode = writable<CompareMode | null>(null);
export const compareBranchList = writable<GitBranches | null>(null);
export const compareStats = writable<Record<string, CompareStat>>({});
export const compareSnapshot = writable<CompareSnapshot | null>(null);
/** Явный выбор пользователя: раскрыт файл или свёрнут. Нет ключа — умолчание. */
export const compareOpen = writable<Record<string, boolean>>({});
/** Запрос прокрутить редактор сравнения к файлу. `nonce` нужен, чтобы повторный клик тоже сработал. */
export const compareReveal = writable<{ path: string; nonce: number } | null>(null);
/** Запрос показать файл в дереве сравнения (из заголовка файла). */
export const compareTreeReveal = writable<{ path: string; nonce: number } | null>(null);

/** Увеличивается при каждом новом запросе и при сбросе. Устаревшие ответы игнорируются. */
let loadToken = 0;
let revealNonce = 0;

export function clearCompare() {
  loadToken += 1;
  rememberedBranches = null;
  compareMode.set(null);
  compareBranchList.set(null);
  compareStats.set({});
  compareSnapshot.set(null);
  compareOpen.set({});
  compareReveal.set(null);
  compareTreeReveal.set(null);
  clearReviewThreads();
}

export function setCompareBranches(source: string, target: string) {
  rememberedBranches = { source, target };
  activateCompare({ kind: 'branches', source, target });
}

export function setCompareScope(scope: CompareScope) {
  if (scope === 'committed') {
    const info = get(compareBranchList);
    const names = info?.names ?? [];
    const remembered = rememberedBranches;
    const source =
      remembered && names.includes(remembered.source)
        ? remembered.source
        : info && names.includes(info.current)
          ? info.current
          : names[0] || 'HEAD';
    const target =
      remembered && names.includes(remembered.target)
        ? remembered.target
        : defaultCompareTarget(names, source, info?.defaultBranch) || source;
    setCompareBranches(source, target);
    return;
  }
  activateCompare({ kind: 'worktree', scope });
}

export async function openBranchCompare(): Promise<void> {
  const info = await branches();
  compareBranchList.set(info);
  const fallback = info.names[0] ?? info.current;
  const source = info.names.includes(info.current) ? info.current : fallback || 'HEAD';
  setCompareBranches(source, defaultCompareTarget(info.names, source, info.defaultBranch) || source);
}

/** Свой таб на коммит. Сравнение веток и индекс не трогает. */
export function openCommitCompare(entry: GitLogEntry) {
  const prev = get(commitDiffs)[entry.oid];
  upsertCommitSession(entry);
  openCommitDiffTab(entry.oid);
  if (!prev?.snapshot || prev.snapshot.error) void ensureCommitLoaded(entry.oid);
}

export function refreshCommitDiff(oid: string) {
  if (!get(commitDiffs)[oid]) return;
  resetIsoGitCache();
  void ensureCommitLoaded(oid, true);
}

function activateCompare(mode: CompareMode) {
  compareMode.set(mode);
  showTab(COMPARE_TAB);
  void ensureCompareLoaded(mode);
}

/** Заново читает текущий режим: список, дерево, счётчики и раскрытые диффы. */
export function refreshCompare() {
  const mode = get(compareMode);
  if (!mode) return;
  resetIsoGitCache();
  if (mode.kind === 'branches') {
    const source = mode.source;
    const target = mode.target;
    void branches()
      .then((info) => {
        const current = get(compareMode);
        if (current?.kind !== 'branches' || current.source !== source || current.target !== target) return;
        compareBranchList.set(info);
      })
      .catch(() => {});
  }
  void ensureCompareLoaded(mode, true);
}

/** Грузит список только если ключа ещё нет в снимке (или прошлая попытка упала). */
async function ensureCompareLoaded(mode: CompareMode, force = false): Promise<void> {
  const key = compareKey(mode);
  const current = get(compareSnapshot);
  if (!force && current?.key === key && !current.error) return;

  const token = ++loadToken;
  compareStats.set({});
  compareOpen.set({});
  compareSnapshot.set({
    key,
    files: [],
    baseOid: '',
    headOid: '',
    collapseByDefault: false,
    loading: true,
    error: '',
  });
  try {
    const result =
      mode.kind === 'branches'
        ? await compareBranches(mode.source, mode.target)
        : mode.kind === 'worktree'
          ? await compareWorktree(mode.scope)
          : await compareCommit(mode.oid, mode.parent);
    if (token !== loadToken) return;
    compareStats.set(statsFromFiles(result.files));
    compareSnapshot.set({
      key,
      files: result.files,
      baseOid: result.baseOid,
      headOid: result.headOid,
      collapseByDefault: !!result.collapseByDefault,
      loading: false,
      error: '',
    });
    void countPending(token, result.baseOid, result.headOid, result.files);
  } catch (reason) {
    if (token !== loadToken) return;
    compareSnapshot.set({
      key,
      files: [],
      baseOid: '',
      headOid: '',
      collapseByDefault: false,
      loading: false,
      error: reason instanceof Error ? reason.message : String(reason),
    });
  }
}

/**
 * Считает ± для файлов, у которых их ещё нет. Параллельно по нескольку файлов,
 * обновления стора пачками, чтобы дерево не перерисовывалось на каждый файл.
 */
async function countPending(
  token: number,
  baseOid: string,
  headOid: string,
  files: GitFileStat[],
): Promise<void> {
  const queue = files.filter((file) => file.pending).map((file) => file.path);
  if (!queue.length) return;

  let buffer: Record<string, CompareStat> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (token !== loadToken || !Object.keys(buffer).length) return;
    const patch = buffer;
    buffer = {};
    compareStats.update((cur) => ({ ...cur, ...patch }));
  };

  let next = 0;
  const worker = async () => {
    while (next < queue.length && token === loadToken) {
      const path = queue[next];
      next += 1;
      try {
        const stat = await compareFileCounts(baseOid, headOid, path);
        if (token !== loadToken) return;
        buffer[path] = { added: stat.added, deleted: stat.deleted, binary: stat.binary };
        timer ??= setTimeout(flush, COUNT_FLUSH_MS);
      } catch {
        /* Файл не прочитался: убираем «…», чтобы подсчёт в шапке мог закончиться. */
        if (token !== loadToken) return;
        buffer[path] = { added: 0, deleted: 0 };
        timer ??= setTimeout(flush, COUNT_FLUSH_MS);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(COUNT_CONCURRENCY, queue.length) }, worker));
  if (timer) clearTimeout(timer);
  flush();
}

export function setCompareOpen(path: string, open: boolean) {
  compareOpen.update((cur) => ({ ...cur, [path]: open }));
}

/** Из заголовка файла: показать его строку в дереве сравнения. */
export function revealInCompareTree(path: string) {
  compareTreeReveal.set({ path, nonce: ++revealNonce });
}

/** Из дерева: раскрыть файл и прокрутить к нему. */
export function revealCompareFile(path: string) {
  setCompareOpen(path, true);
  compareReveal.set({ path, nonce: ++revealNonce });
}

async function ensureCommitLoaded(oid: string, force = false): Promise<void> {
  const session = get(commitDiffs)[oid];
  if (!session) return;
  const key = compareKey({ kind: 'commit', oid, parent: session.parent });
  if (!force && session.snapshot?.key === key && !session.snapshot.error) return;

  const token = nextCommitLoadToken(oid);
  patchCommitDiff(oid, {
    stats: {},
    open: {},
    snapshot: {
      key,
      files: [],
      baseOid: '',
      headOid: '',
      collapseByDefault: false,
      loading: true,
      error: '',
    },
  });
  try {
    const result = await compareCommit(oid, session.parent);
    if (commitLoadCurrent(oid) !== token) return;
    patchCommitDiff(oid, {
      stats: statsFromFiles(result.files),
      snapshot: {
        key,
        files: result.files,
        baseOid: result.baseOid,
        headOid: result.headOid,
        collapseByDefault: !!result.collapseByDefault,
        loading: false,
        error: '',
      },
    });
    void countCommitPending(oid, token, result.baseOid, result.headOid, result.files);
  } catch (reason) {
    if (commitLoadCurrent(oid) !== token) return;
    patchCommitDiff(oid, {
      snapshot: {
        key,
        files: [],
        baseOid: '',
        headOid: '',
        collapseByDefault: false,
        loading: false,
        error: reason instanceof Error ? reason.message : String(reason),
      },
    });
  }
}

async function countCommitPending(
  oid: string,
  token: number,
  baseOid: string,
  headOid: string,
  files: GitFileStat[],
): Promise<void> {
  const queue = files.filter((file) => file.pending).map((file) => file.path);
  if (!queue.length) return;

  let buffer: Record<string, CompareStat> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (commitLoadCurrent(oid) !== token || !Object.keys(buffer).length) return;
    const patch = buffer;
    buffer = {};
    const session = get(commitDiffs)[oid];
    if (!session) return;
    patchCommitDiff(oid, { stats: { ...session.stats, ...patch } });
  };

  let next = 0;
  const worker = async () => {
    while (next < queue.length && commitLoadCurrent(oid) === token) {
      const path = queue[next];
      next += 1;
      try {
        const stat = await compareFileCounts(baseOid, headOid, path);
        if (commitLoadCurrent(oid) !== token) return;
        buffer[path] = { added: stat.added, deleted: stat.deleted, binary: stat.binary };
        timer ??= setTimeout(flush, COUNT_FLUSH_MS);
      } catch {
        if (commitLoadCurrent(oid) !== token) return;
        buffer[path] = { added: 0, deleted: 0 };
        timer ??= setTimeout(flush, COUNT_FLUSH_MS);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(COUNT_CONCURRENCY, queue.length) }, worker));
  if (timer) clearTimeout(timer);
  flush();
}
