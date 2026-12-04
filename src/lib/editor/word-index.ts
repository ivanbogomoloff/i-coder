import { parseMember } from '../treesitter/completion-span';
import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import WordIndexWorker from './word-index.worker.ts?worker';
import {
  extractWords,
  type IndexRequest,
  type IndexResponse,
} from './word-extract';

const DEBOUNCE_MS = 200;

const byPath = new Map<string, string[]>();
let aggregate: string[] = [];
let aggregateDirty = true;

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingGen = new Map<string, number>();

let worker: Worker | null = null;
let workerFailed = false;

function rebuildAggregate() {
  const seen = new Set<string>();
  for (const words of byPath.values()) {
    for (const w of words) seen.add(w);
  }
  aggregate = Array.from(seen);
  aggregateDirty = false;
}

function getAggregate(): string[] {
  if (aggregateDirty) rebuildAggregate();
  return aggregate;
}

function applyIndexed(path: string, words: string[], gen: number) {
  if (pendingGen.get(path) !== gen) return;
  byPath.set(path, words);
  aggregateDirty = true;
}

function extractOnMain(path: string, content: string, gen: number) {
  applyIndexed(path, extractWords(content), gen);
}

function ensureWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new WordIndexWorker();
    worker.onmessage = (e: MessageEvent<IndexResponse>) => {
      const msg = e.data;
      if (!msg || msg.type !== 'indexed') return;
      applyIndexed(msg.path, msg.words, msg.gen);
    };
    worker.onerror = () => {
      workerFailed = true;
      worker?.terminate();
      worker = null;
    };
    return worker;
  } catch {
    workerFailed = true;
    worker = null;
    return null;
  }
}

function runIndex(path: string, content: string) {
  const gen = (pendingGen.get(path) ?? 0) + 1;
  pendingGen.set(path, gen);
  const w = ensureWorker();
  if (!w) {
    extractOnMain(path, content, gen);
    return;
  }
  const req: IndexRequest = { type: 'index', path, content, gen };
  w.postMessage(req);
}

/** Debounced index of a file's content (worker; falls back to main thread). */
export function scheduleIndexFile(path: string, content: string) {
  const prev = pendingTimers.get(path);
  if (prev) clearTimeout(prev);
  pendingTimers.set(
    path,
    setTimeout(() => {
      pendingTimers.delete(path);
      runIndex(path, content);
    }, DEBOUNCE_MS),
  );
}

export function removeFile(path: string) {
  const t = pendingTimers.get(path);
  if (t) {
    clearTimeout(t);
    pendingTimers.delete(path);
  }
  pendingGen.delete(path);
  if (byPath.delete(path)) aggregateDirty = true;
}

/** Remap indexed paths when a file or directory is renamed/moved. */
export function remapFile(from: string, to: string) {
  const next = new Map<string, string[]>();
  let changed = false;
  for (const [path, words] of byPath) {
    let mapped = path;
    if (path === from) {
      mapped = to;
      changed = true;
    } else if (path.startsWith(`${from}/`)) {
      mapped = `${to}${path.slice(from.length)}`;
      changed = true;
    }
    next.set(mapped, words);
  }
  if (changed) {
    byPath.clear();
    for (const [p, w] of next) byPath.set(p, w);
    aggregateDirty = true;
  }

  const timer = pendingTimers.get(from);
  if (timer) {
    pendingTimers.delete(from);
    pendingTimers.set(to, timer);
  }
  const gen = pendingGen.get(from);
  if (gen != null) {
    pendingGen.delete(from);
    pendingGen.set(to, gen);
  }
  for (const path of [...pendingTimers.keys()]) {
    if (path.startsWith(`${from}/`)) {
      const t = pendingTimers.get(path)!;
      pendingTimers.delete(path);
      pendingTimers.set(`${to}${path.slice(from.length)}`, t);
    }
  }
  for (const path of [...pendingGen.keys()]) {
    if (path.startsWith(`${from}/`)) {
      const g = pendingGen.get(path)!;
      pendingGen.delete(path);
      pendingGen.set(`${to}${path.slice(from.length)}`, g);
    }
  }
}

export function clearIndex() {
  for (const t of pendingTimers.values()) clearTimeout(t);
  pendingTimers.clear();
  pendingGen.clear();
  byPath.clear();
  aggregate = [];
  aggregateDirty = false;
}

export const workspaceWordCompletion: CompletionSource = (
  ctx: CompletionContext,
): CompletionResult | null => {
  const docSlice = ctx.state.sliceDoc(Math.max(0, ctx.pos - 120), ctx.pos);
  if (parseMember(docSlice, ctx.pos)) return null;

  const match = ctx.matchBefore(/[\w$À-ÿ]+/);
  if (!match || (match.from === match.to && !ctx.explicit)) return null;
  const prefix = match.text.toLowerCase();
  if (!prefix && !ctx.explicit) return null;

  const options: Completion[] = [];
  for (const word of getAggregate()) {
    if (prefix && !word.toLowerCase().startsWith(prefix)) continue;
    if (word === match.text) continue;
    options.push({
      label: word,
      type: 'text',
      boost: -25,
    });
    if (options.length >= 100) break;
  }
  if (!options.length) return null;
  return {
    from: match.from,
    options,
    validFor: /^[\w$À-ÿ]*$/,
  };
};
