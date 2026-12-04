import { describe, expect, it } from 'vitest';
import { buildApply, cellFromValue, isRowDirty, type DraftRow } from './changes';
import type { ColumnInfo } from './types';

const columns: ColumnInfo[] = [
  { name: 'id', dataType: 'integer', nullable: false, generated: true },
  { name: 'name', dataType: 'text', nullable: true, generated: false },
];

function row(cells: DraftRow['cells'], flags: Partial<DraftRow> = {}): DraftRow {
  return { cells, inserted: false, deleted: false, ...flags };
}

describe('db grid changes', () => {
  it('sends only edited cells and the original primary key', () => {
    const original = [cellFromValue('7'), cellFromValue('ann')];
    const draft = row([cellFromValue('7'), cellFromValue('bob')]);
    expect(isRowDirty(columns, original, draft)).toBe(true);
    const changes = buildApply(columns, ['id'], [original], [draft]);
    expect(changes.updates).toEqual([
      {
        pk: [{ column: 'id', null: false, text: '7' }],
        sets: [{ column: 'name', null: false, text: 'bob' }],
      },
    ]);
    expect(changes.inserts).toEqual([]);
    expect(changes.deletes).toEqual([]);
  });

  it('skips a generated column on insert and ignores a reverted edit', () => {
    const inserted = row([cellFromValue(null), cellFromValue('new')], { inserted: true });
    const same = row([cellFromValue('1'), cellFromValue('ann')]);
    const changes = buildApply(columns, ['id'], [null, [cellFromValue('1'), cellFromValue('ann')]], [inserted, same]);
    expect(changes.inserts).toEqual([[{ column: 'name', null: false, text: 'new' }]]);
    expect(changes.updates).toEqual([]);
  });

  it('deletes by the original key and drops an unsaved insert', () => {
    const original = [cellFromValue('3'), cellFromValue(null)];
    const removed = row(
      [cellFromValue('9'), cellFromValue('x')],
      { deleted: true },
    );
    const fresh = row([cellFromValue(null), cellFromValue('tmp')], { inserted: true, deleted: true });
    const changes = buildApply(columns, ['id'], [original, null], [removed, fresh]);
    expect(changes.deletes).toEqual([[{ column: 'id', null: false, text: '3' }]]);
    expect(changes.inserts).toEqual([]);
  });
});
