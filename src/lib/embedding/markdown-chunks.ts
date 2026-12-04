import { hashText, type CodeChunk } from './skeleton';

/**
 * Markdown has no tree-sitter grammar in tree-sitter-wasms, so the file is split by
 * headings (`#` to `######`) and, for long sections, by paragraphs.
 * Each chunk keeps its 1-based line range, like the code chunks.
 */

const MAX_CHUNK = 6000;
const HEADING = /^#{1,6}\s/;
const FENCE = /^\s*(```|~~~)/;

type Section = { heading: string; start: number; end: number };
/** Inclusive 0-based line range. */
type Span = { from: number; to: number };

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** Headings inside fenced code blocks are not section starts. */
function splitSections(lines: string[]): Section[] {
  const sections: Section[] = [];
  let start = 0;
  let heading = '';
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !HEADING.test(line)) continue;
    if (i > start) sections.push({ heading, start, end: i });
    start = i;
    heading = line.trim();
  }
  if (start < lines.length) sections.push({ heading, start, end: lines.length });
  return sections;
}

/** Paragraphs (runs of non-blank lines). A paragraph over the budget is cut by lines, then by characters. */
function paragraphSpans(lines: string[], from: number, to: number, budget: number): Span[] {
  const spans: Span[] = [];
  let i = from;
  while (i <= to) {
    if (isBlank(lines[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 <= to && !isBlank(lines[j + 1])) j++;
    spans.push(...fitSpan(lines, i, j, budget));
    i = j + 1;
  }
  return spans;
}

function fitSpan(lines: string[], from: number, to: number, budget: number): Span[] {
  if (lines.slice(from, to + 1).join('\n').length <= budget) return [{ from, to }];
  const out: Span[] = [];
  let cur = from;
  let size = 0;
  for (let i = from; i <= to; i++) {
    const len = lines[i].length + 1;
    if (i > cur && size + len > budget) {
      out.push({ from: cur, to: i - 1 });
      cur = i;
      size = 0;
    }
    size += len;
  }
  out.push({ from: cur, to });
  return out;
}

/** Packs consecutive spans into groups that fit the budget. Each group is a contiguous line range. */
function packSpans(lines: string[], spans: Span[], budget: number): Span[] {
  const groups: Span[] = [];
  for (const span of spans) {
    const last = groups[groups.length - 1];
    if (last && lines.slice(last.from, span.to + 1).join('\n').length <= budget) {
      last.to = span.to;
    } else {
      groups.push({ ...span });
    }
  }
  return groups;
}

function trimmedEnd(lines: string[], span: Span): number {
  let to = span.to;
  while (to > span.from && isBlank(lines[to])) to--;
  return to;
}

export function markdownChunks(path: string, source: string): CodeChunk[] {
  const lines = source.split('\n');
  const out: CodeChunk[] = [];
  for (const section of splitSections(lines)) {
    const headingPrefix = section.heading ? `${section.heading}\n` : '';
    const budget = MAX_CHUNK - path.length - section.heading.length - 40;
    const bodyBudget = Math.max(200, budget);
    const groups = packSpans(lines, paragraphSpans(lines, section.start, section.end - 1, bodyBudget), bodyBudget);
    groups.forEach((group, index) => {
      const to = trimmedEnd(lines, group);
      const startLine = group.from + 1;
      const endLine = to + 1;
      // A continuation chunk repeats its heading, so it still reads as part of that section.
      const repeatHeading = index > 0 ? headingPrefix : '';
      const body = `${repeatHeading}${lines.slice(group.from, to + 1).join('\n')}`;
      // A single line longer than the budget is cut here; the line range stays exact.
      const text = `${path} L${startLine}-${endLine}\n${body}`.slice(0, MAX_CHUNK);
      out.push({
        id: `${path}#${out.length}`,
        path,
        text,
        hash: hashText(text),
        startLine,
        endLine,
      });
    });
  }
  return out;
}
