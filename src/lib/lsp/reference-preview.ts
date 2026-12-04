const LINES_BEFORE = 2;
const LINES_AFTER = 2;
const MAX_LINES = 8;

export type ReferencePreviewLine = {
  line: number;
  text: string;
  /** This line sits inside the reference range. */
  hit: boolean;
};

/**
 * Raw lines around an LSP reference: 2 before the start, 2 after the end.
 * A range longer than that still fits, but the window never exceeds 8 lines.
 * Near the start or end of the file the window shifts to keep the same length.
 */
export function referencePreviewLines(content: string, startLine: number, endLine: number): ReferencePreviewLine[] {
  const lines = content.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  const count = lines.length;
  if (count === 0 || startLine < 1 || startLine > count) return [];

  const hitStart = startLine;
  const hitEnd = Math.min(Math.max(endLine, hitStart), count);

  let from = hitStart - LINES_BEFORE;
  let to = hitEnd + LINES_AFTER;
  if (to - from + 1 > MAX_LINES) {
    from = hitStart - LINES_BEFORE;
    to = from + MAX_LINES - 1;
  }
  if (from < 1) {
    to += 1 - from;
    from = 1;
  }
  if (to > count) {
    from -= to - count;
    to = count;
  }
  if (from < 1) from = 1;
  if (to - from + 1 > MAX_LINES) to = from + MAX_LINES - 1;
  if (to > count) to = count;

  const out: ReferencePreviewLine[] = [];
  for (let n = from; n <= to; n++) {
    out.push({
      line: n,
      text: lines[n - 1] ?? '',
      hit: n >= hitStart && n <= hitEnd,
    });
  }
  return out;
}
