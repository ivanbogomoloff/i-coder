import { get, writable } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { tr } from '../i18n';
import type { ProjectFs } from '../fs/workspace';
import { isRootIgnoreFile } from '../llm/gitignore';
import { getWorkspace, gitignoreStore } from '../fs/store';
import { currentProjectKey } from '../stores/project-history';
import { isDesktop } from '../platform/detect';
import { refreshPhpProject } from '../php/project';
import { isSearchExcluded } from './exclude-prefs';
import {
  beginSearchIndexJob,
  countIndexed,
  countScanned,
  endSearchIndexJob,
  resetSearchIndexControl,
  searchIndexStatus,
  setSearchIndexCurrent,
  waitIfPaused,
} from './index-control';
import { fileSignature, loadSearchSnapshot, saveSearchSnapshot, type SnapshotFile } from './index-snapshot';
import { createCoalescedRunner } from './reindex-queue';
import ProjectSearchWorker from './project-search.worker.ts?worker';
import {
  createSearchFilter,
  looksBinaryContent,
  MAX_INDEX_FILE_BYTES,
  rulesReincludeVendor,
  withVendorLast,
  type SearchFilter,
} from './search-filter';
import { maybeAppendPhpRules, searchRules } from './rules';
import { preferRecent } from './recent-rank';
import type {
  IndexFile,
  SearchHit,
  SearchWorkerRequest,
  SearchWorkerResponse,
  TextSearchResult,
} from './types';

const MAX_FILES = 40_000;
const MAX_CONTENT_BYTES = 256 * 1024;
const BATCH_SIZE = 50;
const UPSERT_DEBOUNCE_MS = 100;

let worker: Worker | null = null;
let workerFailed = false;
let indexGen = 0;

const pendingUpserts = new Map<string, string>();
let upsertTimer: ReturnType<typeof setTimeout> | null = null;

type SearchWaiter = {
  id: number;
  resolve: (items: SearchHit[]) => void;
  reject: (err: Error) => void;
};
const waiters = new Map<number, SearchWaiter>();

type TextWaiter = {
  id: number;
  resolve: (result: TextSearchResult) => void;
  reject: (err: Error) => void;
};
const textWaiters = new Map<number, TextWaiter>();

type StatWaiter = {
  resolve: (stats: { files: number; bytes: number }) => void;
  reject: (err: Error) => void;
};
const statWaiters = new Map<number, StatWaiter>();
let searchSeq = 0;

export type SearchPrompt = {
  query: string;
  strict?: boolean;
  token: number;
};

let promptToken = 0;

/** One-shot request for the header search box to run a query (for example from the editor menu). */
export const searchPrompt = writable<SearchPrompt | null>(null);

export function openSearchWithPrompt(query: string, strict = false) {
  const q = query.trim();
  if (!q) return;
  searchPrompt.set({ query: q, strict, token: ++promptToken });
}

function isSearchEnabled(): boolean {
  return get(searchRules).enabled !== false;
}

/** Local desktop folder: search the disk, do not build the in-memory index. */
export function usesLiveSearch(): boolean {
  if (!isDesktop()) return false;
  const fs = getWorkspace();
  return !!fs && fs.backend === 'native' && typeof fs.rootPath === 'string' && fs.rootPath.trim() !== '';
}

function liveSearchRoot(): string | null {
  const fs = getWorkspace();
  if (!fs || fs.backend !== 'native' || typeof fs.rootPath !== 'string') return null;
  const root = fs.rootPath.trim();
  return root || null;
}

function ensureWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new ProjectSearchWorker();
    worker.onmessage = (e: MessageEvent<SearchWorkerResponse>) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'results') {
        const w = waiters.get(msg.id);
        if (w) {
          waiters.delete(msg.id);
          w.resolve(msg.items);
        }
      } else if (msg.type === 'textResults') {
        const w = textWaiters.get(msg.id);
        if (w) {
          textWaiters.delete(msg.id);
          w.resolve(msg.result);
        }
      } else if (msg.type === 'stats') {
        const w = statWaiters.get(msg.id);
        if (w) {
          statWaiters.delete(msg.id);
          w.resolve({ files: msg.files, bytes: msg.bytes });
        }
      }
    };
    worker.onerror = () => {
      workerFailed = true;
      terminateWorker();
    };
    return worker;
  } catch {
    workerFailed = true;
    worker = null;
    return null;
  }
}

function post(msg: SearchWorkerRequest) {
  const w = ensureWorker();
  if (!w) return;
  w.postMessage(msg);
}

export function terminateWorker() {
  if (upsertTimer) {
    clearTimeout(upsertTimer);
    upsertTimer = null;
  }
  pendingUpserts.clear();
  for (const w of waiters.values()) w.reject(new Error('search worker stopped'));
  waiters.clear();
  for (const w of textWaiters.values()) w.reject(new Error('search worker stopped'));
  textWaiters.clear();
  for (const w of statWaiters.values()) w.reject(new Error('search worker stopped'));
  statWaiters.clear();
  worker?.terminate();
  worker = null;
}

export function stopProjectSearch() {
  indexGen += 1;
  terminateWorker();
  workerFailed = false;
  resetSearchIndexControl();
}

function flushUpserts() {
  upsertTimer = null;
  if (!isSearchEnabled() || pendingUpserts.size === 0) {
    pendingUpserts.clear();
    return;
  }
  const files: IndexFile[] = [];
  for (const [path, content] of pendingUpserts) {
    files.push({ path, content });
  }
  pendingUpserts.clear();
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    post({ type: 'upsertBatch', files: files.slice(i, i + BATCH_SIZE) });
  }
}

function scheduleFlushUpserts() {
  if (upsertTimer) clearTimeout(upsertTimer);
  upsertTimer = setTimeout(flushUpserts, UPSERT_DEBOUNCE_MS);
}

function truncateContent(content: string): string {
  if (content.length <= MAX_CONTENT_BYTES) return content;
  return content.slice(0, MAX_CONTENT_BYTES);
}

function shouldIndexPath(path: string, isDirectory: boolean, filter: SearchFilter): boolean {
  if (isSearchExcluded(path)) return false;
  return isDirectory ? filter.allowsDir(path) : filter.allowsFile(path);
}

type ListItem = { name: string; path: string; kind: 'file' | 'directory' };

type FileStat = { size: number; mtimeMs: number };

/**
 * Size and mtime of a file. Falls back to size only (mtime 0 means "no signature"),
 * and returns null when the file system cannot stat the path at all.
 */
async function statOrNull(fs: ProjectFs, relPath: string): Promise<FileStat | null> {
  try {
    if (fs.fileStat) return await fs.fileStat(relPath);
    if (fs.fileSize) return { size: await fs.fileSize(relPath), mtimeMs: 0 };
    return null;
  } catch {
    return null;
  }
}

async function loadPreviousSnapshot(projectKey: string | null): Promise<SnapshotFile[] | null> {
  if (!projectKey) return null;
  try {
    return await loadSearchSnapshot(projectKey);
  } catch {
    return null;
  }
}

/**
 * Walks the workspace and feeds the worker.
 * With a stored snapshot the worker is restored from it first, so search works at once.
 * Files whose signature (size + mtime) still matches are not read again. Snapshot entries
 * that are no longer walked (deleted or newly ignored) are removed from the index.
 */
async function walkAndIndex(gen: number): Promise<void> {
  const fs = getWorkspace();
  if (!fs) return;
  const projectKey = currentProjectKey();
  const rules = get(searchRules).text;
  const filter = createSearchFilter({
    root: get(gitignoreStore),
    readText: (relPath) => fs.readFile(relPath),
    rules,
  });
  const job = beginSearchIndexJob();
  let counted = 0;
  const batch: IndexFile[] = [];
  const seen = new Map<string, SnapshotFile>();

  const stopped = () => gen !== indexGen || !isSearchEnabled();

  const flush = () => {
    if (!batch.length) return;
    post({ type: 'upsertBatch', files: batch.splice(0, batch.length) });
  };

  try {
    const previous = await loadPreviousSnapshot(projectKey);
    if (stopped()) return;
    const cached = new Map<string, SnapshotFile>();
    for (const file of previous ?? []) cached.set(file.path, file);

    if (previous) {
      post({
        type: 'restore',
        files: previous.map((file) => ({ path: file.path, content: file.content })),
      });
    } else {
      post({ type: 'reset' });
    }

    const walk = async (rel = '') => {
      if (stopped() || counted >= MAX_FILES) return;
      await waitIfPaused();
      if (stopped() || counted >= MAX_FILES) return;
      setSearchIndexCurrent(rel);
      let items: ListItem[];
      try {
        // listDir drops gitignored names. Rules such as !vendor/**/*.php must see them first.
        const names = await fs.listChildNames(rel);
        items = names.map((item) => ({
          name: item.name,
          path: rel ? `${rel}/${item.name}` : item.name,
          kind: item.kind,
        }));
      } catch {
        return;
      }
      await filter.enterDir(rel, items);
      for (const item of withVendorLast(rel, items, rulesReincludeVendor(rules))) {
        if (stopped() || counted >= MAX_FILES) return;
        await waitIfPaused();
        if (stopped()) return;
        countScanned();
        if (item.kind === 'directory') {
          if (!shouldIndexPath(item.path, true, filter)) continue;
          await walk(item.path);
          continue;
        }
        if (!shouldIndexPath(item.path, false, filter)) continue;
        try {
          const stat = await statOrNull(fs, item.path);
          if (stat && stat.size > MAX_INDEX_FILE_BYTES) continue;
          const sig = stat ? fileSignature(stat) : null;
          const hit = sig ? cached.get(item.path) : undefined;
          if (hit && hit.sig === sig) {
            // Unchanged on disk: the restore already put this content into the worker.
            seen.set(item.path, hit);
            counted += 1;
            countIndexed();
            continue;
          }
          const raw = await fs.readFile(item.path);
          if (looksBinaryContent(raw)) continue;
          const content = truncateContent(raw);
          seen.set(item.path, { path: item.path, sig, content });
          batch.push({ path: item.path, content });
          counted += 1;
          countIndexed();
          if (batch.length >= BATCH_SIZE) flush();
        } catch {
          /* unreadable */
        }
      }
    };

    await walk('');
    if (stopped()) return;
    flush();
    if (previous) {
      const stale = previous.filter((file) => !seen.has(file.path)).map((file) => file.path);
      if (stale.length) post({ type: 'removeMany', paths: stale });
    }
    if (projectKey) {
      saveSearchSnapshot(projectKey, [...seen.values()]).catch(() => undefined);
    }
  } finally {
    endSearchIndexJob(job);
  }
}

async function runReindexPass(): Promise<void> {
  void import('../treesitter/service').then((m) => m.reindexWorkspace());
  if (!isSearchEnabled()) {
    stopProjectSearch();
    return;
  }
  const detected = await refreshPhpProject();
  await maybeAppendPhpRules(currentProjectKey(), detected.composer);
  // A local folder is searched on disk. Cloud and memory projects still use the index.
  if (usesLiveSearch()) {
    stopProjectSearch();
    return;
  }
  ensureWorker();
  await walkAndIndex(indexGen);
}

const reindexQueue = createCoalescedRunner(runReindexPass);

/**
 * Full rebuild of the in-memory search index (no-op when search disabled).
 * Calls made during a rebuild share one trailing rebuild instead of starting parallel walks.
 */
export function reindexProjectSearch(): Promise<void> {
  // A walk that is still running is stale now; it stops at its next check.
  ++indexGen;
  return reindexQueue();
}

/** Enable search and rebuild; used when toggling the setting on. */
export async function enableProjectSearch(): Promise<void> {
  workerFailed = false;
  await reindexProjectSearch();
}

export function upsertProjectSearchFile(path: string, content: string) {
  if (!isSearchEnabled() || usesLiveSearch()) return;
  // A root ignore file changes the walk filter. The full reindex runs once after the save
  // (see refreshAfterPersistedFile), not on every keystroke here.
  if (isRootIgnoreFile(path)) return;
  // Nested .gitignore scopes come from the last walk; a save keeps only root rules and heuristics.
  const filter = createSearchFilter({
    root: get(gitignoreStore),
    rules: get(searchRules).text,
  });
  if (!shouldIndexPath(path, false, filter) || content.length > MAX_INDEX_FILE_BYTES || looksBinaryContent(content)) {
    removeProjectSearchPath(path);
    return;
  }
  pendingUpserts.set(path, truncateContent(content));
  scheduleFlushUpserts();
}

export function removeProjectSearchPath(path: string) {
  if (!path) return;
  pendingUpserts.delete(path);
  for (const p of [...pendingUpserts.keys()]) {
    if (p.startsWith(`${path}/`)) pendingUpserts.delete(p);
  }
  if (usesLiveSearch() || (!isSearchEnabled() && !worker)) {
    void import('../treesitter/service').then((m) => m.removePath(path));
    return;
  }
  post({ type: 'remove', path });
  void import('../treesitter/service').then((m) => m.removePath(path));
}

export function remapProjectSearchPath(from: string, to: string) {
  if (!from || from === to) return;
  const remapped: [string, string][] = [];
  for (const [path, content] of pendingUpserts) {
    if (path === from || path.startsWith(`${from}/`)) {
      remapped.push([
        path === from ? to : `${to}${path.slice(from.length)}`,
        content,
      ]);
      pendingUpserts.delete(path);
    }
  }
  for (const [p, c] of remapped) pendingUpserts.set(p, c);

  removeProjectSearchPath(from);
  void import('../treesitter/service').then((m) => m.remapPath(from, to));
  void (async () => {
    if (!isSearchEnabled() || usesLiveSearch()) return;
    const fs = getWorkspace();
    if (!fs) return;
    try {
      const content = truncateContent(await fs.readFile(to));
      upsertProjectSearchFile(to, content);
    } catch {
      await reindexProjectSearch();
    }
  })();
}

export function isProjectSearchAvailable(): boolean {
  if (!isSearchEnabled()) return false;
  if (usesLiveSearch()) return true;
  return ensureWorker() != null;
}

function rankHits(items: SearchHit[], recentPaths?: string[]): SearchHit[] {
  const files = preferRecent(
    items.filter((hit) => hit.kind === 'file'),
    (hit) => hit.path,
    recentPaths,
  );
  const content = preferRecent(
    items.filter((hit) => hit.kind === 'content'),
    (hit) => hit.path,
    recentPaths,
  );
  return [...files, ...content];
}

export function searchProject(
  query: string,
  limit = 20,
  scope?: string,
  strict = false,
  regex = false,
  recentPaths?: string[],
): Promise<SearchHit[]> {
  if (!isSearchEnabled()) return Promise.resolve([]);
  const q = query.trim();
  if (!q) return Promise.resolve([]);
  const root = usesLiveSearch() ? liveSearchRoot() : null;
  if (root) {
    return invoke<SearchHit[]>('project_search', {
      root,
      query: q,
      scope: scope || null,
      limit,
      strict,
      regex,
      rules: get(searchRules).text,
    })
      .then((items) => rankHits(items, recentPaths).slice(0, limit));
  }
  const w = ensureWorker();
  if (!w) return Promise.resolve([]);

  const id = ++searchSeq;
  return new Promise<SearchHit[]>((resolve, reject) => {
    waiters.set(id, { id, resolve, reject });
    w.postMessage({
      type: 'search',
      id,
      query: q,
      limit,
      scope,
      strict,
      regex,
      recentPaths: recentPaths?.length ? recentPaths : undefined,
    } satisfies SearchWorkerRequest);
    setTimeout(() => {
      if (waiters.has(id)) {
        waiters.delete(id);
        resolve([]);
      }
    }, 3_000);
  });
}

const TEXT_SEARCH_TIMEOUT_MS = 20_000;

/** Full-text search over the in-memory index. Resolves an empty result when no worker is running. */
export function textSearchIndexed(opts: {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
  maxResults: number;
  maxFiles: number;
}): Promise<TextSearchResult> {
  const empty: TextSearchResult = { files: [], matchCount: 0, fileCount: 0, truncated: false };
  if (!isSearchEnabled()) return Promise.resolve(empty);
  const w = ensureWorker();
  if (!w) return Promise.resolve(empty);

  const id = ++searchSeq;
  return new Promise<TextSearchResult>((resolve, reject) => {
    textWaiters.set(id, { id, resolve, reject });
    w.postMessage({
      type: 'textSearch',
      id,
      query: opts.query,
      caseSensitive: opts.caseSensitive,
      wholeWord: opts.wholeWord,
      regex: opts.regex,
      include: opts.include,
      exclude: opts.exclude,
      maxResults: opts.maxResults,
      maxFiles: opts.maxFiles,
    } satisfies SearchWorkerRequest);
    setTimeout(() => {
      if (!textWaiters.has(id)) return;
      textWaiters.delete(id);
      resolve(empty);
    }, TEXT_SEARCH_TIMEOUT_MS);
  });
}

export type ProjectSearchIndexSize = { files: number; bytes: number; indexing: boolean };

/**
 * Size of the current in-memory index. Resolves null when search is off or no worker runs.
 * Rejects when the worker does not answer within 3 s.
 */
export function getProjectSearchIndexSize(): Promise<ProjectSearchIndexSize | null> {
  if (!isSearchEnabled()) return Promise.resolve(null);
  const w = ensureWorker();
  if (!w) return Promise.resolve(null);

  const id = ++searchSeq;
  return new Promise<ProjectSearchIndexSize>((resolve, reject) => {
    statWaiters.set(id, {
      resolve: ({ files, bytes }) => resolve({ files, bytes, indexing: isProjectSearchIndexing() }),
      reject,
    });
    w.postMessage({ type: 'stats', id } satisfies SearchWorkerRequest);
    setTimeout(() => {
      const pending = statWaiters.get(id);
      if (!pending) return;
      statWaiters.delete(id);
      pending.reject(new Error(tr('editor.search.indexNotResponding')));
    }, 3_000);
  });
}

export function isProjectSearchIndexing(): boolean {
  const { phase } = get(searchIndexStatus);
  return phase === 'running' || phase === 'paused';
}
