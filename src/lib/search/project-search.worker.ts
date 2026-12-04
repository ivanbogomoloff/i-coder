import Fuse from 'fuse.js';
import MiniSearch from 'minisearch';
import { measureIndex } from './index-size';
import { explicitFileMatches } from './explicit-path';
import { compilePathFilter } from './path-glob';
import { preferRecent } from './recent-rank';
import { buildStrictRegex, extractSnippet } from './snippet';
import { compileTextQuery, searchTextInContents } from './text-search-matcher';
import type {
  IndexFile,
  SearchHit,
  SearchWorkerRequest,
  SearchWorkerResponse,
  TextSearchResult,
} from './types';

type PathDoc = { path: string; name: string };

let pathDocs: PathDoc[] = [];
let fuse: Fuse<PathDoc> | null = null;

const mini = new MiniSearch<{ id: string; path: string; content: string }>({
  fields: ['path', 'content'],
  storeFields: ['path', 'content'],
  searchOptions: {
    boost: { path: 2 },
    prefix: true,
    fuzzy: 0.2,
  },
});

const contentByPath = new Map<string, string>();

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

function rebuildFuse() {
  fuse = new Fuse(pathDocs, {
    keys: [
      { name: 'name', weight: 0.7 },
      { name: 'path', weight: 0.3 },
    ],
    threshold: 0.4,
    includeScore: true,
    ignoreLocation: true,
  });
}

function upsertPath(path: string) {
  const idx = pathDocs.findIndex((d) => d.path === path);
  const doc: PathDoc = { path, name: basename(path) };
  if (idx >= 0) pathDocs[idx] = doc;
  else pathDocs.push(doc);
}

function removePath(path: string) {
  pathDocs = pathDocs.filter((d) => d.path !== path && !d.path.startsWith(`${path}/`));
  const toRemove: string[] = [];
  for (const p of contentByPath.keys()) {
    if (p === path || p.startsWith(`${path}/`)) toRemove.push(p);
  }
  for (const p of toRemove) {
    contentByPath.delete(p);
    if (mini.has(p)) mini.discard(p);
  }
}

function upsertFile(file: IndexFile) {
  upsertPath(file.path);
  contentByPath.set(file.path, file.content);
  const doc = { id: file.path, path: file.path, content: file.content };
  if (mini.has(file.path)) mini.replace(doc);
  else mini.add(doc);
}

function reset() {
  pathDocs = [];
  fuse = null;
  contentByPath.clear();
  mini.removeAll();
  rebuildFuse();
}

function fallbackPreview(content: string, query: string): { line: number; preview: string } {
  const token = query.trim().toLowerCase().split(/\s+/)[0] ?? '';
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const at = token ? line.toLowerCase().indexOf(token) : -1;
    if (at < 0) continue;
    return {
      line: i + 1,
      preview: line.trim().slice(Math.max(0, at - 20), at + 100).slice(0, 120),
    };
  }
  return { line: 1, preview: lines[0]?.trim().slice(0, 120) ?? '' };
}

/** Index paths with recent matches first, so an early limit does not drop them. */
function* pathsForScan(recentPaths: readonly string[] | undefined): Generator<string> {
  const seen = new Set<string>();
  if (recentPaths?.length) {
    for (const path of recentPaths) {
      if (seen.has(path) || !contentByPath.has(path)) continue;
      seen.add(path);
      yield path;
    }
  }
  for (const path of contentByPath.keys()) {
    if (seen.has(path)) continue;
    yield path;
  }
}

/** `file.txt` → whole index, `path/src/file.txt` → `path/src`, a real directory stays. */
function resolveScope(scope?: string): string | undefined {
  const trimmed = (scope ?? '').trim().replace(/^\.\/+/, '').replace(/[/\\]+$/, '');
  if (!trimmed || trimmed === '.') return undefined;
  const asDir = `${trimmed}/`;
  let isDir = false;
  let isFile = false;
  for (const path of contentByPath.keys()) {
    if (path.startsWith(asDir)) isDir = true;
    if (path === trimmed) isFile = true;
    if (isDir) break;
  }
  if (isDir) return trimmed;
  const slash = trimmed.lastIndexOf('/');
  const parent = slash > 0 ? trimmed.slice(0, slash) : undefined;
  if (isFile) return parent;
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const dot = base.lastIndexOf('.');
  if (dot > 0) return parent;
  return trimmed;
}

function search(
  query: string,
  limit: number,
  scope?: string,
  strict = false,
  regex = false,
  recentPaths?: string[],
): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  if (!fuse) rebuildFuse();
  const resolved = resolveScope(scope);
  const inScope = (path: string) => !resolved || path === resolved || path.startsWith(`${resolved}/`);

  if (regex) {
    let bodyRe: RegExp;
    try {
      bodyRe = new RegExp(q, 'i');
    } catch {
      return [];
    }
    const contentHits: SearchHit[] = [];
    const seenContent = new Set<string>();
    for (const path of pathsForScan(recentPaths)) {
      if (contentHits.length >= limit) break;
      const content = contentByPath.get(path);
      if (content === undefined || !inScope(path) || seenContent.has(path)) continue;
      bodyRe.lastIndex = 0;
      if (!bodyRe.test(content)) continue;
      const found = extractSnippet(content, bodyRe);
      if (!found) continue;
      contentHits.push({
        kind: 'content',
        path,
        score: 1,
        line: found.line,
        preview: found.preview,
        snippet: found.snippet,
      });
      seenContent.add(path);
    }
    return contentHits;
  }

  // A path with an extension names one file. Fuzzy and content hits would
  // only add neighbours that share the prefix.
  const exact = explicitFileMatches(
    pathDocs.filter((doc) => inScope(doc.path)).map((doc) => doc.path),
    q,
  );
  if (exact) {
    return preferRecent(exact, (path) => path, recentPaths)
      .slice(0, limit)
      .map((path) => ({
        kind: 'file' as const,
        path,
        score: 1,
      }));
  }

  const fileLimit = Math.min(limit, 12);

  let fileHits: SearchHit[];
  if (strict) {
    const nameRe = buildStrictRegex(q);
    const matched = pathDocs.filter((doc) => {
      if (!inScope(doc.path)) return false;
      nameRe.lastIndex = 0;
      return nameRe.test(doc.name);
    });
    fileHits = preferRecent(matched, (doc) => doc.path, recentPaths)
      .slice(0, fileLimit)
      .map((doc) => ({
        kind: 'file' as const,
        path: doc.path,
        score: 1,
      }));
  } else {
    const matched = (fuse?.search(q) ?? []).filter((r) => inScope(r.item.path));
    fileHits = preferRecent(matched, (r) => r.item.path, recentPaths)
      .slice(0, fileLimit)
      .map((r) => ({
        kind: 'file' as const,
        path: r.item.path,
        score: 1 - (r.score ?? 0),
      }));
  }

  const remaining = Math.max(0, limit - fileHits.length);
  const contentHits: SearchHit[] = [];
  const seenContent = new Set<string>();

  if (remaining > 0 && strict) {
    const bodyRe = buildStrictRegex(q);
    for (const path of pathsForScan(recentPaths)) {
      if (contentHits.length >= remaining) break;
      const content = contentByPath.get(path);
      if (content === undefined || !inScope(path) || seenContent.has(path)) continue;
      bodyRe.lastIndex = 0;
      if (!bodyRe.test(content)) continue;
      const found = extractSnippet(content, bodyRe);
      if (!found) continue;
      contentHits.push({
        kind: 'content',
        path,
        score: 1,
        line: found.line,
        preview: found.preview,
        snippet: found.snippet,
      });
      seenContent.add(path);
    }
  } else if (remaining > 0) {
    const results = preferRecent(
      mini.search(q, { prefix: true, fuzzy: 0.2 }),
      (r) => String(r.id),
      recentPaths,
    );
    for (const r of results) {
      if (contentHits.length >= remaining) break;
      const path = String(r.id);
      if (!inScope(path) || seenContent.has(path)) continue;
      const content = contentByPath.get(path) ?? '';
      const found = extractSnippet(content, q);
      if (found) {
        contentHits.push({
          kind: 'content',
          path,
          score: r.score,
          line: found.line,
          preview: found.preview,
          snippet: found.snippet,
        });
      } else {
        const preview = fallbackPreview(content, q);
        contentHits.push({
          kind: 'content',
          path,
          score: r.score,
          line: preview.line,
          preview: preview.preview,
        });
      }
      seenContent.add(path);
    }
  }

  return [...fileHits, ...contentHits].slice(0, limit);
}

function reply(msg: SearchWorkerResponse) {
  self.postMessage(msg);
}

self.onmessage = (e: MessageEvent<SearchWorkerRequest>) => {
  const msg = e.data;
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'reset':
      reset();
      reply({ type: 'ready' });
      break;
    case 'restore':
      reset();
      for (const f of msg.files) upsertFile(f);
      rebuildFuse();
      reply({ type: 'indexed', count: pathDocs.length });
      break;
    case 'upsertBatch':
      for (const f of msg.files) upsertFile(f);
      rebuildFuse();
      reply({ type: 'indexed', count: pathDocs.length });
      break;
    case 'remove':
      removePath(msg.path);
      rebuildFuse();
      reply({ type: 'indexed', count: pathDocs.length });
      break;
    case 'removeMany':
      for (const p of msg.paths) removePath(p);
      rebuildFuse();
      reply({ type: 'indexed', count: pathDocs.length });
      break;
    case 'stats':
      reply({ type: 'stats', id: msg.id, ...measureIndex(contentByPath) });
      break;
    case 'search':
      reply({
        type: 'results',
        id: msg.id,
        items: search(
          msg.query,
          msg.limit,
          msg.scope,
          msg.strict === true,
          msg.regex === true,
          msg.recentPaths,
        ),
      });
      break;
    case 'textSearch':
      reply({ type: 'textResults', id: msg.id, result: textSearch(msg) });
      break;
  }
};

function textSearch(msg: Extract<SearchWorkerRequest, { type: 'textSearch' }>): TextSearchResult {
  const compiled = compileTextQuery(msg);
  if (!compiled.ok) {
    return {
      files: [],
      matchCount: 0,
      fileCount: 0,
      truncated: false,
      ...(compiled.error ? { error: compiled.error } : {}),
    };
  }
  const entries: { path: string; content: string }[] = [];
  for (const [path, content] of contentByPath) entries.push({ path, content });
  return searchTextInContents(entries, {
    re: compiled.re,
    filter: compilePathFilter(msg.include, msg.exclude),
    maxResults: msg.maxResults,
    maxFiles: msg.maxFiles,
  });
}

rebuildFuse();
reply({ type: 'ready' });
