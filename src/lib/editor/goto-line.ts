export type GotoLineTarget = {
  /** 1-based line, clamped to the document. */
  line: number;
  /** 1-based column. 1 is the start of the line. */
  column: number;
};

const GOTO_LINE = /^([+-])?\s*(\d+)?(?:\s*[:,]\s*(\d+)?|\s+(\d+))?$/;

function clampLine(line: number, totalLines: number): number {
  const total = Math.max(1, Math.floor(totalLines) || 1);
  if (!Number.isFinite(line)) return 1;
  return Math.min(total, Math.max(1, Math.floor(line)));
}

/**
 * Parse a go-to-line query.
 *
 * `42` jumps to that line, column 1. `42:10`, `42,10` and `42 10` also set a
 * 1-based column. `:15` keeps the current line. `+10` and `-5` are relative.
 * Lines outside the document are clamped. Empty or malformed input is rejected.
 */
export function parseGotoLineQuery(
  query: string,
  currentLine: number,
  totalLines: number,
): GotoLineTarget | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const match = GOTO_LINE.exec(trimmed);
  if (!match) return null;

  const sign = match[1];
  const lineDigits = match[2];
  const columnDigits = match[3] ?? match[4];
  if (!lineDigits && !columnDigits) return null;

  const origin = clampLine(currentLine, totalLines);
  let line = origin;
  if (lineDigits) {
    const value = Number(lineDigits);
    line = sign ? origin + value * (sign === '-' ? -1 : 1) : value;
  }

  const column = columnDigits ? Math.max(1, Number(columnDigits)) : 1;
  return { line: clampLine(line, totalLines), column };
}
