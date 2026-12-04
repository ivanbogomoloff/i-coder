import type { CellObject } from 'xlsx';
import { renderXlsxSlice, type ParsedSlice, type SheetSource } from './markdown';

type XlsxModule = typeof import('xlsx');

function cellText(xlsx: XlsxModule, cell: CellObject | undefined): string {
  if (!cell || cell.t === 'z') return '';
  if (typeof cell.w === 'string') return cell.w;
  try {
    const formatted = xlsx.utils.format_cell(cell);
    if (formatted) return formatted;
  } catch {
    /* Use the raw value when the number format cannot be applied. */
  }
  if (cell.v == null) return '';
  return String(cell.v);
}

/** Read an .xlsx workbook into markdown. Cells outside the line window are not formatted. */
export async function parseXlsxToMarkdown(
  bytes: Uint8Array,
  startLine?: number,
  endLine?: number,
): Promise<ParsedSlice> {
  const xlsx = await import('xlsx');
  const workbook = xlsx.read(bytes, { type: 'array' });
  const sheets: SheetSource[] = workbook.SheetNames.map((name) => {
    const worksheet = workbook.Sheets[name];
    const ref = worksheet?.['!ref'];
    if (!worksheet || !ref) return { name, rows: 0, cols: 0, cell: () => '' };
    const range = xlsx.utils.decode_range(ref);
    const rowCount = range.e.r - range.s.r + 1;
    const colCount = range.e.c - range.s.c + 1;
    return {
      name,
      rows: rowCount,
      cols: colCount,
      cell: (row, col) => {
        const addr = xlsx.utils.encode_cell({ r: range.s.r + row, c: range.s.c + col });
        return cellText(xlsx, worksheet[addr] as CellObject | undefined);
      },
    };
  });
  return renderXlsxSlice(sheets, startLine, endLine);
}
