import { get } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { openFiles } from '../fs/editor';
import { getWorkspace, gitignoreStore } from '../fs/store';
import { pathHasAlwaysSkip } from '../llm/gitignore';
import { ui } from '../stores/app';
import { isSearchExcluded, searchExcludePaths } from './exclude-prefs';
import { compilePathFilter, type PathFilter } from './path-glob';
import { isProjectSearchAvailable, textSearchIndexed, usesLiveSearch } from './project-search';
import { searchRules } from './rules';
import { createSearchFilter, looksBinaryContent, MAX_INDEX_FILE_BYTES } from './search-filter';
import { tr } from '../i18n';
import { compileTextQuery, createTextSearchAccumulator } from './text-search-matcher';
import type { TextSearchOptions, TextSearchResult } from './types';

const DEFAULT_MAX_RESULTS = 5_000;
const DEFAULT_MAX_FILES = 400;

export function emptyTextSearchResult(error?: string): TextSearchResult {
  return {
    files: [],
    matchCount: 0,
    fileCount: 0,
    truncated: false,
    ...(error ? { error } : {}),
  };
}

/**
 * Sidebar text search.
 * Open editors are read from their buffers. A local desktop folder is searched on disk.
 * Web and cloud projects search the in-memory index when ignore rules are on, and walk
 * the workspace when they are off or the index is not running.
 */
export async function textSearchProject(
  opts: TextSearchOptions,
  signal?: AbortSignal,
): Promise<TextSearchResult> {
  if (!opts.query.trim() || signal?.aborted) return emptyTextSearchResult();
  const compiled = compileTextQuery(opts);
  if (!compiled.ok) return emptyTextSearchResult(compiled.error || undefined);
  const limits = {
    maxResults: opts.maxResults ?? DEFAULT_MAX_RESULTS,
    maxFiles: opts.maxFiles ?? DEFAULT_MAX_FILES,
  };
  const filter = compilePathFilter(opts.include, opts.exclude);
  if (opts.onlyOpenFiles) return searchOpenFiles(opts, compiled.re, filter, limits);
  if (usesLiveSearch()) return searchNative(opts, limits);
  if (opts.useIgnoreFiles && isProjectSearchAvailable()) {
    return textSearchIndexed({
      query: opts.query,
      caseSensitive: opts.caseSensitive,
      wholeWord: opts.wholeWord,
      regex: opts.regex,
      include: opts.include,
      exclude: opts.exclude,
      maxResults: limits.maxResults,
      maxFiles: limits.maxFiles,
    });
  }
  return walkWorkspace(compiled.re, filter, limits, signal, opts.useIgnoreFiles);
}

function searchOpenFiles(
  opts: TextSearchOptions,
  re: RegExp,
  filter: PathFilter,
  limits: { maxResults: number; maxFiles: number },
): TextSearchResult {
  const state = get(ui);
  const tabs = new Set([...state.openTabs, ...(state.split?.tabs ?? [])]);
  const ignore = opts.useIgnoreFiles
    ? createSearchFilter({ root: get(gitignoreStore), rules: get(searchRules).text })
    : null;
  const acc = createTextSearchAccumulator(limits.maxResults, limits.maxFiles);
  const files = get(openFiles)
    .filter((file) => tabs.has(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of files) {
    if (!filter.allowsFile(file.path)) continue;
    if (ignore && (isSearchExcluded(file.path) || !ignore.allowsFile(file.path))) continue;
    if (!acc.push(file.path, file.content, re)) break;
  }
  return acc.result();
}

async function searchNative(
  opts: TextSearchOptions,
  limits: { maxResults: number; maxFiles: number },
): Promise<TextSearchResult> {
  const fs = getWorkspace();
  const root = fs && fs.backend === 'native' && typeof fs.rootPath === 'string' ? fs.rootPath.trim() : '';
  if (!root) return emptyTextSearchResult();
  try {
    return await invoke<TextSearchResult>('project_text_search', {
      root,
      query: opts.query,
      caseSensitive: opts.caseSensitive,
      wholeWord: opts.wholeWord,
      regex: opts.regex,
      include: opts.include,
      exclude: opts.exclude,
      useIgnoreFiles: opts.useIgnoreFiles,
      rules: opts.useIgnoreFiles ? get(searchRules).text : '',
      excludedPaths: opts.useIgnoreFiles ? get(searchExcludePaths) : [],
      maxResults: limits.maxResults,
      maxFiles: limits.maxFiles,
    });
  } catch (err) {
    return emptyTextSearchResult(errorText(err));
  }
}

async function walkWorkspace(
  re: RegExp,
  filter: PathFilter,
  limits: { maxResults: number; maxFiles: number },
  signal: AbortSignal | undefined,
  applyIgnore: boolean,
): Promise<TextSearchResult> {
  const fs = getWorkspace();
  if (!fs) return emptyTextSearchResult();
  const searchFilter = applyIgnore
    ? createSearchFilter({
        root: get(gitignoreStore),
        readText: (relPath) => fs.readFile(relPath),
        rules: get(searchRules).text,
      })
    : null;
  const acc = createTextSearchAccumulator(limits.maxResults, limits.maxFiles);

  const walk = async (rel: string): Promise<void> => {
    if (signal?.aborted || acc.stopped) return;
    let names: { name: string; kind: 'file' | 'directory' }[];
    try {
      names = await fs.listChildNames(rel);
    } catch {
      return;
    }
    const items = names.map((item) => ({
      name: item.name,
      path: rel ? `${rel}/${item.name}` : item.name,
      kind: item.kind,
    }));
    if (searchFilter) await searchFilter.enterDir(rel, items);
    for (const item of items) {
      if (signal?.aborted || acc.stopped) return;
      if (pathHasAlwaysSkip(item.path)) continue;
      if (item.kind === 'directory') {
        if (applyIgnore && isSearchExcluded(item.path)) continue;
        if (searchFilter && !searchFilter.allowsDir(item.path)) continue;
        if (!filter.allowsDir(item.path)) continue;
        await walk(item.path);
        continue;
      }
      if (applyIgnore && isSearchExcluded(item.path)) continue;
      if (searchFilter && !searchFilter.allowsFile(item.path)) continue;
      if (!filter.allowsFile(item.path)) continue;
      try {
        if (fs.fileSize && (await fs.fileSize(item.path)) > MAX_INDEX_FILE_BYTES) continue;
        const raw = await fs.readFile(item.path);
        if (looksBinaryContent(raw)) continue;
        acc.push(item.path, raw, re);
      } catch {
        /* unreadable */
      }
    }
  };

  await walk('');
  if (signal?.aborted) return emptyTextSearchResult();
  return acc.result();
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return tr('editor.search.error');
}
