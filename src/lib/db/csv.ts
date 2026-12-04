/** One CSV field with `;` as the delimiter. */
export function csvCell(value: string): string {
  if (/[;"\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function csvLine(cells: string[]): string {
  return cells.map(csvCell).join(';');
}

/** Header row, then one line per record. NULL is an empty field. */
export function rowsToCsv(headers: string[], rows: string[][]): string {
  return [csvLine(headers), ...rows.map((row) => csvLine(row))].join('\n');
}

/** Values of one column, separated by `;`. */
export function columnToCsv(values: string[]): string {
  return values.map(csvCell).join(';');
}
