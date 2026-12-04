import type { PathFilter } from './path-glob';
import type { TextSearchFileGroup, TextSearchMatch, TextSearchQuery, TextSearchResult } from './types';

const MAX_LINE_CHARS = 240;
const CLIP_PAD = 80;

export type CompiledTextQuery = { ok: true; re: RegExp } | { ok: false; error: string };

/** Build the regular expression used by the sidebar text search. An empty query yields an empty error. */
export function compileTextQuery(opts: TextSearchQuery): CompiledTextQuery {
  const query = opts.query;
  if (!query) return { ok: false, error: '' };
  let source = opts.regex ? query : escapeRegex(query);
  if (opts.wholeWord) {
    if (isAsciiWordChar(query[0] ?? '')) source = `\\b${source}`;
    if (isAsciiWordChar(query[query.length - 1] ?? '')) source = `${source}\\b`;
  }
  const flags = opts.caseSensitive ? 'g' : 'gi';
  try {
    return { ok: true, re: new RegExp(source, flags) };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Некорректное регулярное выражение';
    return { ok: false, error: message };
  }
}

export function matchTextLines(
  content: string,
  re: RegExp,
  remainingLimit: number,
): { matches: TextSearchMatch[]; limited: boolean } {
  if (remainingLimit <= 0) return { matches: [], limited: true };
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const lines = content.split('\n');
  const matches: TextSearchMatch[] = [];
  let capped = false;

  for (let i = 0; i < lines.length && matches.length < remainingLimit; i++) {
    let line = lines[i] ?? '';
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const lineRe = new RegExp(re.source, flags);
    let guard = 0;
    while (matches.length < remainingLimit && guard < 10_000) {
      guard += 1;
      const found = lineRe.exec(line);
      if (!found) break;
      const start = found.index;
      const len = found[0].length;
      if (len === 0) {
        lineRe.lastIndex = start + 1;
        if (start >= line.length) break;
        continue;
      }
      const clipped = clipLine(line, start, start + len);
      matches.push({
        line: i + 1,
        column: start,
        endColumn: start + len,
        text: clipped.text,
        matchStart: clipped.matchStart,
        matchEnd: clipped.matchEnd,
      });
      if (lineRe.lastIndex <= start) lineRe.lastIndex = start + len;
    }
    if (guard >= 10_000) capped = true;
  }

  const last = matches[matches.length - 1];
  const limited =
    capped || (matches.length >= remainingLimit && last != null && moreAfter(lines, last, re, flags));
  return { matches, limited };
}

function moreAfter(lines: string[], last: TextSearchMatch, re: RegExp, flags: string): boolean {
  if (lineHasNonEmpty(stripCr(lines[last.line - 1] ?? ''), re, flags, last.endColumn)) return true;
  for (let i = last.line; i < lines.length; i++) {
    if (lineHasNonEmpty(stripCr(lines[i] ?? ''), re, flags, 0)) return true;
  }
  return false;
}

function lineHasNonEmpty(line: string, re: RegExp, flags: string, from: number): boolean {
  const probe = new RegExp(re.source, flags);
  probe.lastIndex = from;
  let guard = 0;
  while (guard < 10_000) {
    guard += 1;
    const found = probe.exec(line);
    if (!found) return false;
    if (found[0].length > 0) return true;
    const next = found.index + 1;
    if (next > line.length) return false;
    probe.lastIndex = next;
  }
  return false;
}

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

export function createTextSearchAccumulator(maxResults: number, maxFiles: number) {
  const files: TextSearchFileGroup[] = [];
  let matchCount = 0;
  let truncated = false;
  const resultCap = Math.max(1, maxResults);
  const fileCap = Math.max(1, maxFiles);

  return {
    get stopped(): boolean {
      return truncated;
    },
    push(path: string, content: string, re: RegExp): boolean {
      if (truncated) return false;
      if (files.length >= fileCap) {
        const probe = matchTextLines(content, re, 1);
        if (probe.matches.length) truncated = true;
        return !truncated;
      }
      const room = resultCap - matchCount;
      if (room <= 0) {
        truncated = true;
        return false;
      }
      const found = matchTextLines(content, re, room);
      if (!found.matches.length) return true;
      files.push({ path, matches: found.matches });
      matchCount += found.matches.length;
      if (found.limited) truncated = true;
      return !truncated;
    },
    result(): TextSearchResult {
      files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return {
        files,
        matchCount,
        fileCount: files.length,
        truncated,
      };
    },
  };
}

export function searchTextInContents(
  entries: Iterable<{ path: string; content: string }>,
  opts: { re: RegExp; filter: PathFilter; maxResults: number; maxFiles: number },
): TextSearchResult {
  const acc = createTextSearchAccumulator(opts.maxResults, opts.maxFiles);
  const list = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const entry of list) {
    if (!opts.filter.allowsFile(entry.path)) continue;
    if (!acc.push(entry.path, entry.content, opts.re)) break;
  }
  return acc.result();
}

function clipLine(line: string, start: number, end: number): { text: string; matchStart: number; matchEnd: number } {
  if (line.length <= MAX_LINE_CHARS) {
    return { text: line, matchStart: start, matchEnd: end };
  }
  const matchLen = end - start;
  if (matchLen >= MAX_LINE_CHARS) {
    const from = snapStart(line, start);
    const to = snapEnd(line, Math.min(line.length, from + MAX_LINE_CHARS));
    return { text: line.slice(from, to), matchStart: start - from, matchEnd: Math.min(matchLen, to - from) };
  }
  let from = snapStart(line, Math.max(0, start - CLIP_PAD));
  let to = snapEnd(line, Math.min(line.length, end + CLIP_PAD));
  if (to - from > MAX_LINE_CHARS) {
    const budget = MAX_LINE_CHARS - matchLen;
    const left = Math.floor(budget / 2);
    from = snapStart(line, Math.max(0, start - left));
    to = snapEnd(line, Math.min(line.length, from + MAX_LINE_CHARS));
    if (to < end) {
      to = snapEnd(line, Math.min(line.length, end));
      from = snapStart(line, Math.max(0, to - MAX_LINE_CHARS));
    }
  }
  return { text: line.slice(from, to), matchStart: start - from, matchEnd: end - from };
}

function snapStart(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  const prev = text.charCodeAt(index - 1);
  if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) return index - 1;
  return index;
}

function snapEnd(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const prev = text.charCodeAt(index - 1);
  const code = text.charCodeAt(index);
  if (prev >= 0xd800 && prev <= 0xdbff && code >= 0xdc00 && code <= 0xdfff) return index + 1;
  return index;
}

function escapeRegex(value: string): string {
  return value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

function isAsciiWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}
