import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import { closeFileTab, isVirtualTab } from '../fs/editor';
import { compareMode, openCommitCompare } from './compare';
import { clearCommitDiffs, commitDiffs } from './commit-diff';
import { commitDiffTabId } from './commit-diff-id';
import { commitMatchesQuery } from './commit-query';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

function entry(oid: string, message: string) {
  return { oid, author: 'Ann', date: new Date(0), message, parent: null };
}

describe('commit diff tabs', () => {
  beforeEach(() => {
    clearCommitDiffs();
    compareMode.set({ kind: 'branches', source: 'feature', target: 'main' });
    ui.set({
      ...get(ui),
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
      editorVisible: false,
    });
  });

  it('opens one tab per commit and keeps branch compare', () => {
    openCommitCompare(entry(A, 'кнопка загрузить'));
    openCommitCompare(entry(B, 'ещё'));
    openCommitCompare(entry(A, 'кнопка загрузить'));
    expect(get(ui).openTabs).toEqual(['a.ts', commitDiffTabId(A), commitDiffTabId(B)]);
    expect(get(ui).activeTab).toBe(commitDiffTabId(A));
    expect(get(ui).editorVisible).toBe(true);
    expect(isVirtualTab(commitDiffTabId(A))).toBe(true);
    expect(get(compareMode)).toEqual({ kind: 'branches', source: 'feature', target: 'main' });
    expect(get(commitDiffs)[A]?.label).toBe(`${A.slice(0, 7)} кнопка загрузить`);
    expect(get(commitDiffs)[B]?.label).toBe(`${B.slice(0, 7)} ещё`);
  });

  it('drops the snapshot when the tab closes', () => {
    openCommitCompare(entry(A, 'fix'));
    closeFileTab(commitDiffTabId(A));
    expect(get(ui).openTabs).not.toContain(commitDiffTabId(A));
    expect(get(commitDiffs)[A]).toBeUndefined();
  });
});

describe('commit query', () => {
  it('matches the subject or a hash prefix', () => {
    expect(commitMatchesQuery(A, 'Кнопка загрузить', 'кнопка')).toBe(true);
    expect(commitMatchesQuery(A, 'other', A.slice(0, 7).toUpperCase())).toBe(true);
    expect(commitMatchesQuery(A, 'other', B.slice(0, 7))).toBe(false);
    expect(commitMatchesQuery(A, 'other', '   ')).toBe(true);
  });
});
