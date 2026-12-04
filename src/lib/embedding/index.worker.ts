import Parser from 'web-tree-sitter';
import treeSitterWasm from 'web-tree-sitter/tree-sitter.wasm?url';
import javascriptWasm from 'tree-sitter-wasms/out/tree-sitter-javascript.wasm?url';
import typescriptWasm from 'tree-sitter-wasms/out/tree-sitter-typescript.wasm?url';
import tsxWasm from 'tree-sitter-wasms/out/tree-sitter-tsx.wasm?url';
import phpWasm from 'tree-sitter-wasms/out/tree-sitter-php.wasm?url';
import pythonWasm from 'tree-sitter-wasms/out/tree-sitter-python.wasm?url';
import goWasm from 'tree-sitter-wasms/out/tree-sitter-go.wasm?url';
import rustWasm from 'tree-sitter-wasms/out/tree-sitter-rust.wasm?url';
import javaWasm from 'tree-sitter-wasms/out/tree-sitter-java.wasm?url';
import cWasm from 'tree-sitter-wasms/out/tree-sitter-c.wasm?url';
import cppWasm from 'tree-sitter-wasms/out/tree-sitter-cpp.wasm?url';
import csharpWasm from 'tree-sitter-wasms/out/tree-sitter-c_sharp.wasm?url';
import rubyWasm from 'tree-sitter-wasms/out/tree-sitter-ruby.wasm?url';
import kotlinWasm from 'tree-sitter-wasms/out/tree-sitter-kotlin.wasm?url';
import luaWasm from 'tree-sitter-wasms/out/tree-sitter-lua.wasm?url';
import scalaWasm from 'tree-sitter-wasms/out/tree-sitter-scala.wasm?url';
import zigWasm from 'tree-sitter-wasms/out/tree-sitter-zig.wasm?url';
import dartWasm from 'tree-sitter-wasms/out/tree-sitter-dart.wasm?url';
import bashWasm from 'tree-sitter-wasms/out/tree-sitter-bash.wasm?url';
import yamlWasm from 'tree-sitter-wasms/out/tree-sitter-yaml.wasm?url';
import ruvectorInit, { VectorDB } from '@ruvector/wasm';
import { embedKindForPath } from './languages';
import { markdownChunks } from './markdown-chunks';
import { hashText, skeletonChunks, yamlChunks, type CodeChunk } from './skeleton';
import { createIndexScheduler, HttpError } from './queue-core';
import type { EmbedSpec, RelayInit, WorkerInMsg, WorkerOutMsg } from './wire';

const WASM: Record<string, string> = {
  javascript: javascriptWasm,
  typescript: typescriptWasm,
  tsx: tsxWasm,
  php: phpWasm,
  python: pythonWasm,
  go: goWasm,
  rust: rustWasm,
  java: javaWasm,
  c: cWasm,
  cpp: cppWasm,
  c_sharp: csharpWasm,
  ruby: rubyWasm,
  kotlin: kotlinWasm,
  lua: luaWasm,
  scala: scalaWasm,
  zig: zigWasm,
  dart: dartWasm,
  bash: bashWasm,
  yaml: yamlWasm,
};

const BATCH = 64;
const BATCH_CHARS = 900_000;
const DEBOUNCE_MS = 1500;
const MAX_ATTEMPTS = 10;

type Vec = { id: string; vector: Float32Array };

let parserReady: Promise<void> | null = null;
const languages = new Map<string, Parser.Language>();
let parser: Parser | null = null;

let wasmReady: Promise<unknown> | null = null;
let db: VectorDB | null = null;
let dimensions = 0;

function post(message: WorkerOutMsg): void {
  self.postMessage(message);
}

function ensureParser(): Promise<void> {
  if (!parserReady) {
    parserReady = Parser.init({ locateFile: () => treeSitterWasm }).then(() => {
      parser = new Parser();
    });
  }
  return parserReady;
}

async function language(id: string): Promise<Parser.Language> {
  const cached = languages.get(id);
  if (cached) return cached;
  const url = WASM[id];
  if (!url) throw new Error(`no grammar ${id}`);
  const lang = await Parser.Language.load(url);
  languages.set(id, lang);
  return lang;
}

async function parseFile(path: string, text: string): Promise<CodeChunk[]> {
  const kind = embedKindForPath(path);
  if (!kind) return [];
  if (kind.kind === 'markdown') return markdownChunks(path, text);
  if (text.length > 400_000) return [];
  await ensureParser();
  const id = kind.kind === 'yaml' ? 'yaml' : kind.language;
  if (!WASM[id] || !parser) return [];
  try {
    parser.setLanguage(await language(id));
    const tree = parser.parse(text);
    if (!tree) return [];
    const chunks = kind.kind === 'yaml' ? yamlChunks(path, text, tree.rootNode) : skeletonChunks(path, text, tree.rootNode);
    tree.delete();
    return chunks;
  } catch (error) {
    // Grammar failed to load or the file cannot be parsed: log it and skip the file.
    console.warn('[embedding] parse skipped', path, error);
    return [];
  }
}

async function ensureDb(dims: number): Promise<VectorDB> {
  if (!wasmReady) wasmReady = ruvectorInit();
  await wasmReady;
  if (db && dimensions === dims) return db;
  db?.free();
  db = new VectorDB(dims, 'cosine', true);
  dimensions = dims;
  return db;
}

function resetDb() {
  db?.free();
  db = null;
  dimensions = 0;
}

function dropIds(ids: string[]) {
  if (!db) return;
  for (const id of ids) db.delete(id);
}

// ---- HTTP: direct fetch on web, relayed to the main thread on desktop ----

type RelayReply = { status: number | null; ok: boolean; text: string; error?: string };
const relays = new Map<number, (reply: RelayReply) => void>();
let relaySeq = 1;

function relay(url: string, init: RelayInit): Promise<RelayReply> {
  const rid = relaySeq++;
  return new Promise((resolve, reject) => {
    relays.set(rid, (reply) => {
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply);
    });
    post({ type: 'relay', rid, url, init });
  });
}

function retryAfterSeconds(text: string, header: string | null): number | undefined {
  try {
    const json = JSON.parse(text) as { error?: { retry_after_sec?: unknown } };
    const sec = json.error?.retry_after_sec;
    if (typeof sec === 'number' && sec > 0) return sec;
  } catch {
    /* not JSON */
  }
  if (header) {
    const sec = Number(header);
    if (Number.isFinite(sec) && sec > 0) return sec;
  }
  return undefined;
}

/** `error.code` from a JSON error body, e.g. `insufficient_tokens` for an empty balance. */
function errorCode(text: string): string | undefined {
  try {
    const json = JSON.parse(text) as { error?: { code?: unknown } };
    const code = json.error?.code;
    if (typeof code === 'string' && code !== '') return code;
  } catch {
    /* not JSON */
  }
  return undefined;
}

async function postJson(spec: EmbedSpec, body: unknown): Promise<unknown> {
  const init: RelayInit = {
    method: 'POST',
    headers: spec.headers,
    body: JSON.stringify(body),
    credentials: spec.credentials,
  };
  let status: number | null;
  let ok: boolean;
  let text: string;
  let retryHeader: string | null = null;
  if (spec.relay) {
    const reply = await relay(spec.url, init);
    status = reply.status;
    ok = reply.ok;
    text = reply.text;
  } else {
    const res = await fetch(spec.url, init);
    status = res.status;
    ok = res.ok;
    text = await res.text();
    retryHeader = res.headers.get('Retry-After');
  }
  if (!ok) {
    throw new HttpError(
      status,
      text.slice(0, 300) || `embedding request failed (${status})`,
      retryAfterSeconds(text, retryHeader),
      errorCode(text),
    );
  }
  return JSON.parse(text);
}

async function embedTexts(spec: EmbedSpec, inputs: string[]): Promise<Float32Array[]> {
  const json = (await postJson(spec, {
    model: spec.model,
    input: inputs.length === 1 ? inputs[0] : inputs,
  })) as { data?: { index?: number; embedding?: number[] }[] };
  const rows = (json.data ?? [])
    .map((row, index) => ({ index: row.index ?? index, embedding: row.embedding ?? [] }))
    .sort((a, b) => a.index - b.index);
  return rows.map((row) => Float32Array.from(row.embedding));
}

async function rerank(spec: EmbedSpec, query: string, documents: string[], topN: number): Promise<number[]> {
  const json = (await postJson(spec, {
    model: spec.model,
    query,
    documents,
    top_n: topN,
  })) as { results?: { index?: number }[] };
  return (json.results ?? [])
    .map((row) => row.index)
    .filter((index): index is number => typeof index === 'number');
}

// ---- indexing queue ----

let currentSpec: EmbedSpec | null = null;

const scheduler = createIndexScheduler<CodeChunk>({
  debounceMs: DEBOUNCE_MS,
  batchSize: BATCH,
  batchChars: BATCH_CHARS,
  maxAttempts: MAX_ATTEMPTS,
  timers: {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  now: () => Date.now(),
  rand: () => Math.random(),
  prepare: async (path, text) => {
    const chunks = await parseFile(path, text);
    return { digest: hashText(chunks.map((chunk) => chunk.text).join('\n')), chunks };
  },
  embed: (texts) => {
    if (!currentSpec) return Promise.reject(new Error('embedding spec not set'));
    return embedTexts(currentSpec, texts);
  },
  emit: (result) => post({ type: 'result', result }),
  onStatus: (status) => post({ type: 'status', status }),
});

// ---- message dispatch ----

self.onmessage = (event: MessageEvent<WorkerInMsg>) => {
  const msg = event.data;
  if (msg.type === 'relay-reply') {
    const done = relays.get(msg.rid);
    relays.delete(msg.rid);
    done?.(msg);
    return;
  }
  void handle(msg).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    post({ id: msg.id, type: 'error', message });
  });
};

async function handle(msg: Exclude<WorkerInMsg, { type: 'relay-reply' }>) {
  if (msg.type === 'enqueue') {
    currentSpec = msg.spec;
    scheduler.enqueue(msg.items);
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (msg.type === 'cancel') {
    scheduler.cancel(msg.paths);
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (msg.type === 'embed-query') {
    const vectors = await embedTexts(msg.spec, [msg.text]);
    post({ id: msg.id, type: 'vectors', vectors });
    return;
  }
  if (msg.type === 'rerank') {
    const order = await rerank(msg.spec, msg.query, msg.documents, msg.topN);
    post({ id: msg.id, type: 'order', order });
    return;
  }
  if (msg.type === 'reset') {
    resetDb();
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (msg.type === 'load') {
    resetDb();
    const index = await ensureDb(msg.dimensions);
    if (msg.entries.length) {
      index.insertBatch(msg.entries.map((entry: Vec) => ({ id: entry.id, vector: entry.vector })));
    }
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (msg.type === 'upsert') {
    const index = await ensureDb(msg.dimensions);
    dropIds(msg.entries.map((entry: Vec) => entry.id));
    if (msg.entries.length) {
      index.insertBatch(msg.entries.map((entry: Vec) => ({ id: entry.id, vector: entry.vector })));
    }
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (msg.type === 'remove') {
    dropIds(msg.ids);
    post({ id: msg.id, type: 'ok' });
    return;
  }
  if (!db || msg.vector.length !== dimensions) {
    post({ id: msg.id, type: 'hits', ids: [] });
    return;
  }
  // Results come back best-first (ascending distance); only ids are needed.
  const hits = db.search(msg.vector, msg.k);
  const ids = hits.map((hit) => {
    const id = hit.id;
    hit.free();
    return id;
  });
  post({ id: msg.id, type: 'hits', ids });
}
