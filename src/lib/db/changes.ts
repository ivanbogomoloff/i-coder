import type { CellChange, ColumnInfo, UpdateChange } from './types';

export type DraftCell = { text: string; null: boolean };

export type DraftRow = {
  cells: DraftCell[];
  inserted: boolean;
  deleted: boolean;
};

export function cellFromValue(value: string | null): DraftCell {
  if (value == null) return { text: '', null: true };
  return { text: value, null: false };
}

export function cellsEqual(a: DraftCell, b: DraftCell): boolean {
  if (a.null || b.null) return a.null && b.null;
  return a.text === b.text;
}

export function isRowDirty(columns: ColumnInfo[], original: DraftCell[] | null, row: DraftRow): boolean {
  if (row.inserted) return !row.deleted;
  if (!original) return false;
  if (row.deleted) return true;
  return row.cells.some((cell, index) => !columns[index]?.generated && !cellsEqual(cell, original[index]));
}

function toChange(column: string, cell: DraftCell): CellChange {
  return { column, null: cell.null, text: cell.null ? '' : cell.text };
}

function pkCells(columns: ColumnInfo[], pk: string[], original: DraftCell[]): CellChange[] {
  return pk.map((name) => {
    const index = columns.findIndex((col) => col.name === name);
    const cell = original[index] ?? { text: '', null: true };
    return toChange(name, cell);
  });
}

export function buildApply(
  columns: ColumnInfo[],
  pk: string[],
  originals: (DraftCell[] | null)[],
  drafts: DraftRow[],
): { inserts: CellChange[][]; updates: UpdateChange[]; deletes: CellChange[][] } {
  const inserts: CellChange[][] = [];
  const updates: UpdateChange[] = [];
  const deletes: CellChange[][] = [];
  drafts.forEach((row, index) => {
    const original = originals[index] ?? null;
    if (row.inserted) {
      if (row.deleted) return;
      inserts.push(
        columns
          .map((col, cellIndex) => (col.generated ? null : toChange(col.name, row.cells[cellIndex])))
          .filter((cell): cell is CellChange => cell != null),
      );
      return;
    }
    if (!original) return;
    if (row.deleted) {
      deletes.push(pkCells(columns, pk, original));
      return;
    }
    const sets = columns.flatMap((col, cellIndex) => {
      if (col.generated || cellsEqual(row.cells[cellIndex], original[cellIndex])) return [];
      return [toChange(col.name, row.cells[cellIndex])];
    });
    if (sets.length) updates.push({ pk: pkCells(columns, pk, original), sets });
  });
  return { inserts, updates, deletes };
}

export function hasChanges(changes: { inserts: unknown[]; updates: unknown[]; deletes: unknown[] }): boolean {
  return changes.inserts.length + changes.updates.length + changes.deletes.length > 0;
}
