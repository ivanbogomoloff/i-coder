/** Lines returned when read_file omits both start_line and end_line. */
export const PARSED_READ_LINE_CAP = 200;

/** Reject larger binaries before a worker parses them. */
export const PARSED_DOCUMENT_BYTE_CAP = 32 * 1024 * 1024;

const PARSED_DOCUMENT_READ_LEAD =
  `xlsx and pdf are returned as Markdown. Without start_line and end_line, a long document returns only the first ${PARSED_READ_LINE_CAP} lines.`;

/** Ask mode must not mention edit tags. The other modes name the tags the model must not emit. */
export function parsedDocumentReadHint(scope: 'ask' | 'write'): string {
  if (scope === 'ask') return `${PARSED_DOCUMENT_READ_LEAD} These files are read-only.`;
  return `${PARSED_DOCUMENT_READ_LEAD} Do not create_file or edit_file them.`;
}

export const PDF_NO_TEXT_NOTE =
  'PDF не содержит текстового слоя (возможно, скан). Текст не извлечён.';

/** Same-line items whose Y differs by more than this start a new line. */
const PDF_Y_THRESHOLD = 5;

export type ParsedKind = 'xlsx' | 'pdf';

export type ParsedSlice = {
  text: string;
  totalLines: number;
  /** 1-based index of the first line in `text`. */
  startLine: number;
};

export type SheetSource = {
  name: string;
  rows: number;
  cols: number;
  /** 0-based row and column inside the sheet's used range. */
  cell: (row: number, col: number) => string;
};

export type PdfTextItem = {
  str: string;
  x: number;
  y: number;
};

export function parsedDocumentKind(path: string): ParsedKind | null {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  if (ext === 'xlsx' || ext === 'pdf') return ext;
  return null;
}

export function escapeMarkdownCell(value: string): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Lines a non-empty sheet contributes. Empty sheets contribute none. */
export function sheetLineCount(rows: number): number {
  if (rows <= 0) return 0;
  // Title, blank, header row, separator, remaining rows, trailing blank.
  return rows + 4;
}

/**
 * `fileLines` drops one trailing newline. A slice that ends on a blank line
 * has to end with an extra newline so that blank survives the round trip.
 */
export function linesToBody(lines: string[]): string {
  if (lines.length === 0) return '';
  const body = lines.join('\n');
  return lines[lines.length - 1] === '' ? `${body}\n` : body;
}

type LineWindow = { start: number; end: number };

export function resolveParseWindow(
  totalLines: number,
  startLine?: number,
  endLine?: number,
): LineWindow | 'inverted' {
  if (startLine != null && endLine != null && startLine > endLine) return 'inverted';
  if (totalLines <= 0) return { start: 1, end: 0 };
  const unbounded = startLine == null && endLine == null;
  let start = startLine ?? 1;
  let end = endLine ?? totalLines;
  if (unbounded && totalLines > PARSED_READ_LINE_CAP) end = PARSED_READ_LINE_CAP;
  if (start < 1) start = 1;
  if (end > totalLines) end = totalLines;
  if (start > end) return 'inverted';
  return { start, end };
}

function windowError(startLine: number | undefined, endLine: number | undefined, totalLines: number): Error {
  const start = startLine ?? 1;
  const end = endLine != null ? Math.min(endLine, totalLines) : totalLines;
  return new Error(`start_line (${start}) cannot be greater than end_line (${end})`);
}

function finishSlice(
  lines: string[],
  totalLines: number,
  startLine: number | undefined,
  endLine: number | undefined,
): ParsedSlice {
  const window = resolveParseWindow(totalLines, startLine, endLine);
  if (window === 'inverted') throw windowError(startLine, endLine, totalLines);
  return { text: linesToBody(lines), totalLines, startLine: window.start };
}

function shouldKeepLine(lineNo: number, startLine?: number, endLine?: number): boolean {
  if (startLine == null && endLine == null) return lineNo <= PARSED_READ_LINE_CAP;
  const start = Math.max(1, startLine ?? 1);
  if (lineNo < start) return false;
  if (endLine == null) return true;
  return lineNo <= endLine;
}

function renderSheetOffset(sheet: SheetSource, offset: number): string {
  if (offset === 0) return `## Лист: ${sheet.name.replace(/\r?\n/g, ' ')}`;
  if (offset === 1 || offset === sheet.rows + 3) return '';
  const cols = Math.max(1, sheet.cols);
  if (offset === 3) return `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  const row = offset === 2 ? 0 : offset - 3;
  const cells: string[] = [];
  for (let col = 0; col < cols; col++) cells.push(escapeMarkdownCell(sheet.cell(row, col)));
  return `| ${cells.join(' | ')} |`;
}

/** Markdown for the requested line window. Cells outside that window are not read. */
export function renderXlsxSlice(
  sheets: SheetSource[],
  startLine?: number,
  endLine?: number,
): ParsedSlice {
  const totalLines = sheets.reduce((sum, sheet) => sum + sheetLineCount(sheet.rows), 0);
  const window = resolveParseWindow(totalLines, startLine, endLine);
  if (window === 'inverted') throw windowError(startLine, endLine, totalLines);
  if (window.end < window.start) return { text: '', totalLines, startLine: window.start };
  const lines: string[] = [];
  let line = 1;
  for (const sheet of sheets) {
    const count = sheetLineCount(sheet.rows);
    if (count === 0) continue;
    const sheetStart = line;
    const from = Math.max(window.start, sheetStart);
    const to = Math.min(window.end, sheetStart + count - 1);
    for (let n = from; n <= to; n++) lines.push(renderSheetOffset(sheet, n - sheetStart));
    line += count;
  }
  return { text: linesToBody(lines), totalLines, startLine: window.start };
}

export function pdfItemsToLines(items: PdfTextItem[]): string[] {
  const usable = items.filter((item) => item.str);
  if (usable.length === 0) return [];
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: PdfTextItem[][] = [];
  let current: PdfTextItem[] = [];
  let lineY = sorted[0].y;
  for (const item of sorted) {
    if (current.length > 0 && Math.abs(item.y - lineY) > PDF_Y_THRESHOLD) {
      groups.push(current);
      current = [];
      lineY = item.y;
    }
    current.push(item);
  }
  if (current.length > 0) groups.push(current);
  return groups.map((group) =>
    group
      .sort((a, b) => a.x - b.x)
      .map((item) => item.str)
      .join(' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim(),
  );
}

export function pageMarkdownLines(pageNum: number, textLines: string[]): string[] {
  return [`## Страница ${pageNum}`, '', ...textLines, ''];
}

/**
 * Page text grouped into markdown lines. Lines outside the requested window
 * are counted and then dropped.
 */
export function assemblePdfMarkdown(
  pages: PdfTextItem[][],
  startLine?: number,
  endLine?: number,
): ParsedSlice {
  const kept: string[] = [];
  let total = 0;
  let anyText = false;
  for (let i = 0; i < pages.length; i++) {
    const textLines = pdfItemsToLines(pages[i]);
    if (textLines.some((line) => line.trim() !== '')) anyText = true;
    for (const line of pageMarkdownLines(i + 1, textLines)) {
      total += 1;
      if (shouldKeepLine(total, startLine, endLine)) kept.push(line);
    }
  }
  if (!anyText) return finishSlice([PDF_NO_TEXT_NOTE], 1, startLine, endLine);
  return finishSlice(kept, total, startLine, endLine);
}
