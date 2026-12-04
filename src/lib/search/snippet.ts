import type { SearchSnippetLine } from './types';

const MAX_SNIPPET_LINES = 10;
const LINES_BEFORE = 4;
const MAX_LINE_CHARS = 240;

export type SearchSnippet = {
  line: number;
  preview: string;
  snippet: SearchSnippetLine[];
};

/** Literal, case-insensitive match. Word boundaries apply only on edges that are word characters, so operators like `===` still match. */
export function buildStrictRegex(query: string): RegExp {
  const escaped = query.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const start = /^\w/.test(query) ? '\\b' : '';
  const end = /\w$/.test(query) ? '\\b' : '';
  return new RegExp(`${start}${escaped}${end}`, 'i');
}

function previewAround(line: string, at: number): string {
  const pad = line.length - line.trimStart().length;
  const local = Math.max(0, at - pad);
  return line
    .trim()
    .slice(Math.max(0, local - 20), local + 100)
    .slice(0, 120);
}

function snippetRange(lineCount: number, matchIndex: number): { start: number; end: number } {
  let start = matchIndex - LINES_BEFORE;
  let end = start + MAX_SNIPPET_LINES - 1;
  if (start < 0) {
    end += -start;
    start = 0;
  }
  if (end >= lineCount) {
    start -= end - (lineCount - 1);
    end = lineCount - 1;
  }
  if (start < 0) start = 0;
  return { start, end };
}

function clipLine(text: string): string {
  return text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text;
}

/**
 * Up to 10 source lines around the first match (4 before, the match, 5 after),
 * shifted toward the other side when the hit is near the start or end of the file.
 */
export function extractSnippet(content: string, matcher: RegExp | string): SearchSnippet | null {
  const lines = content.split('\n');
  let matchIndex = -1;
  let matchAt = 0;

  if (typeof matcher === 'string') {
    const needle = matcher.trim().toLowerCase();
    if (!needle) return null;
    for (let i = 0; i < lines.length; i++) {
      const at = lines[i].toLowerCase().indexOf(needle);
      if (at >= 0) {
        matchIndex = i;
        matchAt = at;
        break;
      }
    }
  } else {
    const flags = matcher.flags.includes('g') ? matcher.flags : `${matcher.flags}g`;
    const re = new RegExp(matcher.source, flags);
    for (let i = 0; i < lines.length; i++) {
      re.lastIndex = 0;
      const found = re.exec(lines[i]);
      if (found) {
        matchIndex = i;
        matchAt = found.index;
        break;
      }
    }
  }

  if (matchIndex < 0) return null;

  const { start, end } = snippetRange(lines.length, matchIndex);
  const snippet: SearchSnippetLine[] = [];
  for (let i = start; i <= end; i++) {
    snippet.push({ line: i + 1, text: clipLine(lines[i] ?? '') });
  }

  return {
    line: matchIndex + 1,
    preview: previewAround(lines[matchIndex] ?? '', matchAt),
    snippet,
  };
}
