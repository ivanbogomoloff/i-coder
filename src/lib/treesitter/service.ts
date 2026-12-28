import { get } from 'svelte/store';
import { openFileTab } from '../fs/editor';
import { getWorkspace, gitignoreStore } from '../fs/store';
import { waitIfPaused } from '../search/index-control';
import { createSearchFilter } from '../search/search-filter';
import { revealEditorLine } from '../editor/reveal';
import { currentCaret, recordJump, type JumpLocation } from '../editor/jump-history';
import type { ToastHandler } from '../toast';
import { languageIdForPath } from './languages';
import TreeSitterWorker from './tree-sitter.worker.ts?worker';
import type {
  CfgWorkerResult,
  CompletionItem,
  DefinitionResult,
  EnclosingResult,
  MemberAccess,
  RenameSpansResult,
  TextEdit,
  WorkerRequest,
  WorkerResponse,
} from './types';

const MAX_FILES = 4_000;
const MAX_CHARS = 200_000;
const BATCH_SIZE = 8;

type Waiter<T> = {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let worker: Worker | null = null;
let workerFailed = false;
let requestSeq = 0;
let indexEpoch = 0;
const genByPath = new Map<string, number>();
const definitionWaiters = new Map<number, Waiter<DefinitionResult | null>>();
const enclosingWaiters = new Map<number, Waiter<EnclosingResult | null>>();
const renameWaiters = new Map<number, Waiter<RenameSpansResult | null>>();
const completionWaiters = new Map<number, Waiter<CompletionItem[]>>();
const cfgWaiters = new Map<number, Waiter<CfgWorkerResult | null>>();

function nextGen(path: string): number {
  const gen = (genByPath.get(path) ?? 0) + 1;
  genByPath.set(path, gen);
  return gen;
}

function failWaiters(message: string) {
  for (const waiter of definitionWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }
  for (const waiter of enclosingWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }
  for (const waiter of renameWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }
  for (const waiter of completionWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }
  for (const waiter of cfgWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(message));
  }
  definitionWaiters.clear();
  enclosingWaiters.clear();
  renameWaiters.clear();
  completionWaiters.clear();
  cfgWaiters.clear();
}

function ensureWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new TreeSitterWorker();
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'definition') {
        const waiter = definitionWaiters.get(msg.id);
        if (!waiter) return;
        definitionWaiters.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.result);
        return;
      }
      if (msg.type === 'enclosing') {
        const waiter = enclosingWaiters.get(msg.id);
        if (!waiter) return;
        enclosingWaiters.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.result);
        return;
      }
      if (msg.type === 'renameSpans') {
        const waiter = renameWaiters.get(msg.id);
        if (!waiter) return;
        renameWaiters.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.result);
        return;
      }
      if (msg.type === 'completions') {
        const waiter = completionWaiters.get(msg.id);
        if (!waiter) return;
        completionWaiters.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.items);
        return;
      }
      if (msg.type === 'cfg') {
        const waiter = cfgWaiters.get(msg.id);
        if (!waiter) return;
        cfgWaiters.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.result);
        return;
      }
      if (msg.type === 'error') {
        console.error('tree-sitter', msg.message);
      }
      if (msg.type === 'error' && msg.id != null) {
        const definition = definitionWaiters.get(msg.id);
        if (definition) {
          definitionWaiters.delete(msg.id);
          clearTimeout(definition.timer);
          definition.resolve(null);
        }
        const enclosing = enclosingWaiters.get(msg.id);
        if (enclosing) {
          enclosingWaiters.delete(msg.id);
          clearTimeout(enclosing.timer);
          enclosing.resolve(null);
        }
        const rename = renameWaiters.get(msg.id);
        if (rename) {
          renameWaiters.delete(msg.id);
          clearTimeout(rename.timer);
          rename.resolve(null);
        }
        const completion = completionWaiters.get(msg.id);
        if (completion) {
          completionWaiters.delete(msg.id);
          clearTimeout(completion.timer);
          completion.resolve([]);
        }
        const cfg = cfgWaiters.get(msg.id);
        if (cfg) {
          cfgWaiters.delete(msg.id);
          clearTimeout(cfg.timer);
          cfg.resolve(null);
        }
      }
    };
    worker.onerror = (event) => {
      console.error('tree-sitter worker', event.message || event);
      workerFailed = true;
      worker?.terminate();
      worker = null;
      failWaiters('tree-sitter worker failed');
    };
    return worker;
  } catch {
    workerFailed = true;
    worker = null;
    return null;
  }
}

function post(message: WorkerRequest) {
  const current = ensureWorker();
  if (!current) return;
  current.postMessage(message);
}

export function supportsTreeSitter(path: string | null | undefined): boolean {
  return !!path && !!languageIdForPath(path);
}

export function openDocument(path: string, content: string) {
  if (!languageIdForPath(path)) return;
  post({ type: 'open', path, content, gen: nextGen(path) });
}

export function editDocument(path: string, content: string, edits: TextEdit[]) {
  if (!languageIdForPath(path)) return;
  post({ type: 'edit', path, content, edits, gen: nextGen(path) });
}

export function releaseDocument(path: string) {
  if (!path) return;
  post({ type: 'release', path });
}

export function removePath(path: string) {
  if (!path) return;
  post({ type: 'remove', path });
}

export function upsertFile(path: string, content: string) {
  if (!languageIdForPath(path) || content.length > MAX_CHARS) return;
  post({
    type: 'indexBatch',
    files: [{ path, content, gen: nextGen(path) }],
  });
}

export function stopTreeSitter() {
  indexEpoch += 1;
  genByPath.clear();
  worker?.terminate();
  worker = null;
  workerFailed = false;
  failWaiters('tree-sitter stopped');
}

export async function remapPath(from: string, to: string) {
  if (!from || from === to) return;
  removePath(from);
  const fs = getWorkspace();
  if (!fs) return;
  try {
    const content = await fs.readFile(to);
    upsertFile(to, content);
  } catch {
    await reindexWorkspace();
  }
}

type ListItem = { name: string; path: string; kind: 'file' | 'directory' };

export async function reindexWorkspace(): Promise<void> {
  const epoch = ++indexEpoch;
  const fs = getWorkspace();
  if (!fs) return;
  const filter = createSearchFilter({
    root: get(gitignoreStore),
    readText: (relPath) => fs.readFile(relPath),
  });
  // No search-index job here: the tree-sitter walk must not drive the search indicator.
  let counted = 0;
  const batch: { path: string; content: string; gen: number }[] = [];

  const flush = () => {
    if (!batch.length || epoch !== indexEpoch) return;
    post({ type: 'indexBatch', files: batch.splice(0, batch.length) });
  };

  const walk = async (rel = '') => {
    if (epoch !== indexEpoch || counted >= MAX_FILES) return;
    await waitIfPaused();
    if (epoch !== indexEpoch || counted >= MAX_FILES) return;
    let items: ListItem[];
    try {
      items = await fs.listDir(rel);
    } catch {
      return;
    }
    await filter.enterDir(rel, items);
    for (const item of items) {
      if (epoch !== indexEpoch || counted >= MAX_FILES) return;
      await waitIfPaused();
      if (epoch !== indexEpoch) return;
      if (item.kind === 'directory') {
        if (!filter.allowsDir(item.path)) continue;
        await walk(item.path);
        continue;
      }
      if (!filter.allowsFile(item.path)) continue;
      if (!languageIdForPath(item.path)) continue;
      try {
        const content = await fs.readFile(item.path);
        if (content.length > MAX_CHARS) continue;
        batch.push({ path: item.path, content, gen: nextGen(item.path) });
        counted += 1;
        if (batch.length >= BATCH_SIZE) flush();
      } catch {
        /* unreadable */
      }
    }
  };

  await walk('');
  flush();
}

function requestDefinition(path: string, index: number): Promise<DefinitionResult | null> {
  const current = ensureWorker();
  if (!current) return Promise.resolve(null);
  const id = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      definitionWaiters.delete(id);
      resolve(null);
    }, 8_000);
    definitionWaiters.set(id, { resolve, reject, timer });
    current.postMessage({
      type: 'findDefinition',
      id,
      path,
      index,
    } satisfies WorkerRequest);
  });
}

/** Enclosing class/method at document offset, via Tree-sitter symbols. */
export function findEnclosing(path: string, index: number): Promise<EnclosingResult | null> {
  const current = ensureWorker();
  if (!current || !languageIdForPath(path)) return Promise.resolve(null);
  const id = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      enclosingWaiters.delete(id);
      resolve(null);
    }, 1_000);
    enclosingWaiters.set(id, { resolve, reject, timer });
    current.postMessage({
      type: 'enclosingAt',
      id,
      path,
      index,
    } satisfies WorkerRequest);
  });
}

/** Identifiers in the open file that bind to the symbol at `index`. Null when the worker has no tree. */
export function renameSpansAt(path: string, index: number): Promise<RenameSpansResult | null> {
  const current = ensureWorker();
  if (!current || !languageIdForPath(path)) return Promise.resolve(null);
  const id = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      renameWaiters.delete(id);
      resolve(null);
    }, 8_000);
    renameWaiters.set(id, { resolve, reject, timer });
    current.postMessage({
      type: 'renameSpans',
      id,
      path,
      index,
    } satisfies WorkerRequest);
  });
}

export function getCompletions(
  path: string,
  index: number,
  prefix: string,
  member?: MemberAccess,
): Promise<CompletionItem[]> {
  const current = ensureWorker();
  if (!current || !languageIdForPath(path)) return Promise.resolve([]);
  const id = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      completionWaiters.delete(id);
      resolve([]);
    }, 1_000);
    completionWaiters.set(id, { resolve, reject, timer });
    current.postMessage({
      type: 'completions',
      id,
      path,
      index,
      prefix,
      member,
    } satisfies WorkerRequest);
  });
}

/** Control-flow diagram for a file or a selected character range. */
export function buildCfg(
  path: string,
  content: string,
  range?: { from: number; to: number } | null,
): Promise<CfgWorkerResult | null> {
  const current = ensureWorker();
  if (!current || !languageIdForPath(path)) return Promise.resolve(null);
  const id = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cfgWaiters.delete(id);
      resolve(null);
    }, 8_000);
    cfgWaiters.set(id, { resolve, reject, timer });
    current.postMessage({
      type: 'buildCfg',
      id,
      path,
      content,
      from: range?.from,
      to: range?.to,
    } satisfies WorkerRequest);
  });
}

export async function jumpToDefinition(
  path: string,
  index: number,
  onToast?: ToastHandler,
  origin?: JumpLocation | null,
): Promise<boolean> {
  if (!supportsTreeSitter(path)) {
    onToast?.('Определение не найдено');
    return false;
  }
  const from = origin === undefined ? currentCaret() : origin;
  try {
    const definition = await requestDefinition(path, index);
    if (!definition) {
      onToast?.('Определение не найдено');
      return false;
    }
    if (from) {
      recordJump(from, {
        path: definition.targetPath,
        line: definition.startLine,
        column: definition.startColumn,
      });
    }
    revealEditorLine(
      definition.targetPath,
      definition.startLine,
      definition.endLine,
      definition.startColumn,
      definition.endColumn,
    );
    if (definition.targetPath !== path) await openFileTab(definition.targetPath);
    return true;
  } catch {
    onToast?.('Определение не найдено');
    return false;
  }
}
