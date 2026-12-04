import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import { COMPARE_TAB } from '../git/compare-id';
import { closeFileTab, setPaneActiveTab, showTab } from './editor';
import { clearTabMru } from './tab-mru';

describe('tab mru on close', () => {
  beforeEach(() => {
    clearTabMru();
    ui.set({
      ...get(ui),
      openTabs: ['a.ts', COMPARE_TAB, 'b.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
    });
  });

  it('returns to the previously viewed tab, not the last in the strip', () => {
    setPaneActiveTab('main', COMPARE_TAB);
    showTab('c.ts');
    closeFileTab('c.ts');
    const u = get(ui);
    expect(u.openTabs).toEqual(['a.ts', COMPARE_TAB, 'b.ts']);
    expect(u.activeTab).toBe(COMPARE_TAB);
  });

  it('keeps the active tab when a background tab is closed', () => {
    setPaneActiveTab('main', COMPARE_TAB);
    closeFileTab('b.ts');
    expect(get(ui).activeTab).toBe(COMPARE_TAB);
    expect(get(ui).openTabs).toEqual(['a.ts', COMPARE_TAB]);
  });

  it('returns to the previously viewed tab in the split pane', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: { tabs: ['b.ts', 'c.ts', 'd.ts'], active: 'd.ts' },
      focusedPane: 'split',
    }));
    setPaneActiveTab('split', 'b.ts');
    setPaneActiveTab('split', 'c.ts');
    closeFileTab('c.ts', 'split');
    expect(get(ui).split).toEqual({ tabs: ['b.ts', 'd.ts'], active: 'b.ts' });
    expect(get(ui).activeTab).toBe('a.ts');
  });

  it('falls back to the last remaining tab when nothing was viewed', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts', 'b.ts', 'c.ts'],
      activeTab: 'b.ts',
      split: null,
    }));
    clearTabMru();
    closeFileTab('b.ts');
    expect(get(ui).activeTab).toBe('c.ts');
  });
});
