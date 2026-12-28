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
/** tree-sitter-wasms bash build crashes on `!=` / `case` (`_ is not a function`). Use upstream wasm. */
import bashWasm from 'tree-sitter-bash/tree-sitter-bash.wasm?url';
import { languageIdForPath } from './languages';
import {
  collectSymbols,
  completionsFor,
  containerAt,
  enclosingAt,
  isPublicSymbol,
  matchCamelHump,
  matchesClass,
  renameSpans,
  resolveDefinition,
  resolveReceiverType,
  toDefinitionResult,
  type SymbolInfo,
  type SynNode,
} from './symbols';
import { buildControlFlow } from './cfg';
import { cfgToMermaid } from './cfg-mermaid';
import type { WorkerRequest, WorkerResponse } from './types';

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
};

const MAX_OPEN_CHARS = 400_000;

type Doc = {
  path: string;
  gen: number;
  live: boolean;
  languageId: string;
  content: string;
  tree: Parser.Tree | null;
  symbols: SymbolInfo[];
};

const docs = new Map<string, Doc>();
const byName = new Map<string, SymbolInfo[]>();
const byContainer = new Map<string, SymbolInfo[]>();
const languages = new Map<string, Parser.Language>();

function normalizeContainerKey(name: string): string {
  const clean = name.toLowerCase().replace(/^[\\$]+/, '');
  return clean.split('\\').pop() ?? clean;
}

let parser: Parser | null = null;
let ready: Promise<void> | null = null;

function indexToPoint(text: string, index: number): { row: number; column: number } {
  let row = 0;
  let lineStart = 0;
  const end = Math.min(Math.max(0, index), text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      row += 1;
      lineStart = i + 1;
    }
  }
  return { row, column: end - lineStart };
}

function post(message: WorkerResponse) {
  self.postMessage(message);
}

function unindex(symbols: SymbolInfo[]) {
  if (!symbols.length) return;
  const drop = new Set(symbols);
  const names = new Set(symbols.map((symbol) => symbol.name));
  for (const name of names) {
    const list = byName.get(name);
    if (!list) continue;
    const next = list.filter((symbol) => !drop.has(symbol));
    if (next.length) byName.set(name, next);
    else byName.delete(name);
  }
  const containers = new Set(symbols.map((s) => s.container).filter(Boolean) as string[]);
  for (const container of containers) {
    const cKey = normalizeContainerKey(container);
    const list = byContainer.get(cKey);
    if (!list) continue;
    const next = list.filter((symbol) => !drop.has(symbol));
    if (next.length) byContainer.set(cKey, next);
    else byContainer.delete(cKey);
  }
}

function remember(doc: Doc) {
  const prev = docs.get(doc.path);
  if (prev) {
    unindex(prev.symbols);
    if (prev.tree && prev.tree !== doc.tree) {
      try {
        prev.tree.delete();
      } catch {
        /* tree already released */
      }
    }
  }
  docs.set(doc.path, doc);
  for (const symbol of doc.symbols) {
    const list = byName.get(symbol.name);
    if (list) list.push(symbol);
    else byName.set(symbol.name, [symbol]);

    if (symbol.container) {
      const cKey = normalizeContainerKey(symbol.container);
      const cList = byContainer.get(cKey);
      if (cList) cList.push(symbol);
      else byContainer.set(cKey, [symbol]);
    }
  }
}

function findSymbolsByContainer(targetClass: string): SymbolInfo[] {
  const norm = normalizeContainerKey(targetClass);
  const results: SymbolInfo[] = [];
  const seen = new Set<SymbolInfo>();

  const add = (s: SymbolInfo) => {
    if (!seen.has(s)) {
      seen.add(s);
      results.push(s);
    }
  };

  const direct = byContainer.get(norm);
  if (direct) {
    for (const s of direct) add(s);
  }

  const normClean = norm.replace(/interface$/, '');
  if (normClean && normClean !== norm) {
    const cleanList = byContainer.get(normClean);
    if (cleanList) {
      for (const s of cleanList) add(s);
    }
  } else if (normClean) {
    const ifaceList = byContainer.get(`${normClean}interface`);
    if (ifaceList) {
      for (const s of ifaceList) add(s);
    }
  }

  for (const [key, list] of byContainer) {
    if (key !== norm && (key.endsWith(`\\${norm}`) || matchesClass(key, targetClass))) {
      for (const s of list) add(s);
    }
  }

  return results;
}

/** Module workers have neither `window` nor `importScripts`, so web-tree-sitter skips `fetch`. */
function absoluteUrl(url: string): string {
  try {
    return new URL(url, self.location.href).href;
  } catch {
    return url;
  }
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(absoluteUrl(url));
  if (!response.ok) {
    throw new Error(`tree-sitter wasm ${response.status} ${url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function initParser() {
  if (!ready) {
    ready = fetchBytes(treeSitterWasm)
      .then((bytes) =>
        Parser.init({
          locateFile() {
            return absoluteUrl(treeSitterWasm);
          },
          wasmBinary: bytes.buffer,
        }),
      )
      .then(() => {
        parser = new Parser();
      })
      .catch((err: unknown) => {
        ready = null;
        parser = null;
        throw err;
      });
  }
  await ready;
}

async function loadLanguage(languageId: string): Promise<Parser.Language | null> {
  const cached = languages.get(languageId);
  if (cached) return cached;
  const url = WASM[languageId];
  if (!url) return null;
  const language = await Parser.Language.load(await fetchBytes(url));
  languages.set(languageId, language);
  return language;
}

async function parseDocument(path: string, content: string, gen: number, live: boolean) {
  const languageId = languageIdForPath(path);
  if (!languageId || content.length > MAX_OPEN_CHARS) {
    const prev = docs.get(path);
    if (prev?.tree) {
      try {
        prev.tree.delete();
      } catch {
        /* already released */
      }
    }
    if (prev) unindex(prev.symbols);
    docs.delete(path);
    return;
  }
  const current = docs.get(path);
  if (current && current.gen > gen) return;
  await initParser();
  const language = await loadLanguage(languageId);
  if (!language || !parser) return;
  if ((docs.get(path)?.gen ?? 0) > gen) return;
  parser.setLanguage(language);
  let tree: Parser.Tree;
  try {
    tree = parser.parse(content);
  } catch (err) {
    // A crashed language wasm can poison the cached Language; drop it so the next file reloads.
    languages.delete(languageId);
    throw err;
  }
  const symbols = collectSymbols(tree.rootNode as unknown as SynNode, path);
  const stored = live ? symbols : symbols.filter(isPublicSymbol);
  remember({
    path,
    gen,
    live,
    languageId,
    content: live ? content : '',
    tree: live ? tree : null,
    symbols: stored,
  });
  if (!live) tree.delete();
}

async function editDocument(path: string, content: string, gen: number, from: number, to: number, insert: string) {
  const doc = docs.get(path);
  if (!doc?.live || !doc.tree || doc.gen > gen) {
    if (doc && doc.gen > gen) return;
    await parseDocument(path, content, gen, true);
    return;
  }
  try {
    await initParser();
    const language = await loadLanguage(doc.languageId);
    if (!language || !parser) return;
    parser.setLanguage(language);
    const old = doc.content;
    doc.tree.edit({
      startIndex: from,
      oldEndIndex: to,
      newEndIndex: from + insert.length,
      startPosition: indexToPoint(old, from),
      oldEndPosition: indexToPoint(old, to),
      newEndPosition: indexToPoint(content, from + insert.length),
    });
    const next = parser.parse(content, doc.tree);
    const symbols = collectSymbols(next.rootNode as unknown as SynNode, path);
    remember({
      path,
      gen,
      live: true,
      languageId: doc.languageId,
      content,
      tree: next,
      symbols,
    });
  } catch (err) {
    console.warn('tree-sitter incremental edit failed, falling back to full parse:', path, err);
    await parseDocument(path, content, gen, true);
  }
}

function lookup(name: string): SymbolInfo[] {
  return byName.get(name) ?? [];
}

function hasPath(path: string): boolean {
  return docs.has(path);
}

function removePath(path: string) {
  const prefix = `${path}/`;
  for (const key of [...docs.keys()]) {
    if (key !== path && !key.startsWith(prefix)) continue;
    const doc = docs.get(key);
    if (!doc) continue;
    unindex(doc.symbols);
    try {
      doc.tree?.delete();
    } catch {
      /* already released */
    }
    docs.delete(key);
  }
}

async function handle(msg: WorkerRequest) {
  switch (msg.type) {
    case 'reset': {
      for (const doc of docs.values()) {
        try {
          doc.tree?.delete();
        } catch {
          /* already released */
        }
      }
      docs.clear();
      byName.clear();
      byContainer.clear();
      return;
    }
    case 'open':
      await parseDocument(msg.path, msg.content, msg.gen, true);
      return;
    case 'edit': {
      if (msg.edits.length !== 1) {
        await parseDocument(msg.path, msg.content, msg.gen, true);
        return;
      }
      const edit = msg.edits[0];
      await editDocument(msg.path, msg.content, msg.gen, edit.from, edit.to, edit.insert);
      return;
    }
    case 'release': {
      const doc = docs.get(msg.path);
      if (!doc) return;
      const symbols = doc.symbols.filter(isPublicSymbol);
      remember({
        path: doc.path,
        gen: doc.gen,
        live: false,
        languageId: doc.languageId,
        content: '',
        tree: null,
        symbols,
      });
      return;
    }
    case 'remove':
      removePath(msg.path);
      return;
    case 'indexBatch':
      for (const file of msg.files) {
        const doc = docs.get(file.path);
        if (doc?.live) continue;
        if (doc && doc.gen > file.gen) continue;
        try {
          await parseDocument(file.path, file.content, file.gen, false);
        } catch (err) {
          console.error('tree-sitter index', file.path, err);
        }
      }
      return;
    case 'findDefinition': {
      const doc = docs.get(msg.path);
      if (!doc?.tree) {
        post({ type: 'definition', id: msg.id, result: null });
        return;
      }
      const symbol = resolveDefinition(
        doc.tree.rootNode as unknown as SynNode,
        msg.index,
        msg.path,
        doc.symbols,
        lookup,
        hasPath,
      );
      post({
        type: 'definition',
        id: msg.id,
        result: symbol ? toDefinitionResult(symbol) : null,
      });
      return;
    }
    case 'enclosingAt': {
      const doc = docs.get(msg.path);
      if (!doc) {
        post({ type: 'enclosing', id: msg.id, result: null });
        return;
      }
      const result = enclosingAt(doc.symbols, msg.index);
      post({
        type: 'enclosing',
        id: msg.id,
        result:
          result.className || result.methodName
            ? result
            : null,
      });
      return;
    }
    case 'renameSpans': {
      const doc = docs.get(msg.path);
      if (!doc?.tree) {
        post({ type: 'renameSpans', id: msg.id, result: null });
        return;
      }
      const result = renameSpans(
        doc.tree.rootNode as unknown as SynNode,
        msg.index,
        msg.path,
        doc.symbols,
        lookup,
      );
      post({ type: 'renameSpans', id: msg.id, result });
      return;
    }
function extractRecentNames(content: string, index: number): Set<string> {
  const start = Math.max(0, index - 1000);
  const slice = content.slice(start, index);
  const names = new Set<string>();
  const re = /[\p{L}\p{N}_$]{2,}/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(slice)) !== null) {
    const raw = m[0];
    const normalized = raw.startsWith('$') ? raw.slice(1) : raw;
    if (normalized) names.add(normalized);
  }
  return names;
}

    case 'buildCfg': {
      const languageId = languageIdForPath(msg.path);
      if (!languageId) {
        post({ type: 'cfg', id: msg.id, result: null });
        return;
      }
      let tree = docs.get(msg.path)?.tree ?? null;
      let owned = false;
      if (!tree || docs.get(msg.path)?.content !== msg.content) {
        await initParser();
        const language = await loadLanguage(languageId);
        if (!language || !parser) {
          post({ type: 'cfg', id: msg.id, result: null });
          return;
        }
        parser.setLanguage(language);
        tree = parser.parse(msg.content);
        owned = true;
      }
      try {
        const range =
          msg.from != null && msg.to != null && msg.from !== msg.to
            ? { from: msg.from, to: msg.to }
            : null;
        const build = buildControlFlow(tree.rootNode as unknown as SynNode, range);
        post({ type: 'cfg', id: msg.id, result: cfgToMermaid(build) });
      } finally {
        if (owned) tree.delete();
      }
      return;
    }
    case 'completions': {
      const doc = docs.get(msg.path);
      const local = doc?.symbols ?? [];
      const rootNode = doc?.tree ? (doc.tree.rootNode as unknown as SynNode) : null;
      const recentNames = extractRecentNames(doc?.content ?? '', msg.index);

      let extras: SymbolInfo[] = [];

      if (msg.member) {
        const enclosingClass = containerAt(local, msg.index);
        const targetClass = resolveReceiverType(
          msg.member.receiver ?? '',
          local,
          [],
          enclosingClass,
          msg.index,
          (c) => findSymbolsByContainer(c),
        );

        if (targetClass) {
          const targetSymbols = findSymbolsByContainer(targetClass);
          extras = targetSymbols.filter((s) => s.path !== msg.path && isPublicSymbol(s));
        } else {
          const needle = msg.prefix.toLowerCase();
          const isSelf = !msg.member.receiver || /^(?:\$this|this|self|static)$/i.test(msg.member.receiver);
          for (const [name, list] of byName) {
            if (needle && !name.toLowerCase().startsWith(needle) && !matchCamelHump(needle, name)) continue;
            for (const sym of list) {
              if (sym.path === msg.path || !isPublicSymbol(sym)) continue;
              if (!isSelf && enclosingClass && matchesClass(sym.container, enclosingClass)) continue;
              if (sym.kind !== 'method' && sym.kind !== 'property') continue;
              extras.push(sym);
              break;
            }
            if (extras.length >= 60) break;
          }
        }
      } else {
        const needle = msg.prefix.toLowerCase();
        for (const [name, list] of byName) {
          if (needle && !name.toLowerCase().startsWith(needle) && !matchCamelHump(needle, name)) continue;
          const symbol = list.find((item) => item.path !== msg.path && isPublicSymbol(item));
          if (!symbol) continue;
          extras.push(symbol);
          if (extras.length >= 60) break;
        }
      }

      const items = completionsFor(
        msg.index,
        msg.prefix,
        local,
        extras,
        doc?.languageId || languageIdForPath(msg.path) || '',
        msg.member,
        rootNode,
        recentNames,
        (c) => findSymbolsByContainer(c),
      );
      post({ type: 'completions', id: msg.id, items });
      return;
    }
    default:
      return;
  }
}

let chain: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  chain = chain
    .then(() => handle(msg))
    .catch((err: unknown) => {
      const id = 'id' in msg ? msg.id : undefined;
      post({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    });
};
