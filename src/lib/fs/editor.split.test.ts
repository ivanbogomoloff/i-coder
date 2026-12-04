import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  closeAllFileTabs,
  closeFileTab,
  closeOtherFileTabs,
  getActiveFilePaths,
  getAllFileTabPaths,
  openFiles,
  PLAN_TAB,
  SETTINGS_TAB,
  splitEditor,
  unsplitEditor,
} from './editor';

describe('editor split', () => {
  beforeEach(() => {
    openFiles.set([
      { path: 'a.ts', content: 'a', dirty: false, encoding: 'utf-8', eol: 'lf' },
      { path: 'b.ts', content: 'b', dirty: false, encoding: 'utf-8', eol: 'lf' },
    ]);
    ui.set({
      ...get(ui),
      openTabs: ['a.ts', 'b.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
      splitRatio: 0.5,
    });
  });

  it('splits a file tab into a right group once', () => {
    splitEditor('a.ts');
    const u = get(ui);
    expect(u.split).toEqual({ tabs: ['a.ts'], active: 'a.ts' });
    expect(u.openTabs).toContain('a.ts');
    expect(u.focusedPane).toBe('split');
    splitEditor('b.ts');
    expect(get(ui).split?.tabs).toEqual(['a.ts']);
  });

  it('refuses to split settings or plan', () => {
    ui.update((u) => ({
      ...u,
      openTabs: [SETTINGS_TAB, 'a.ts'],
      activeTab: SETTINGS_TAB,
    }));
    splitEditor(SETTINGS_TAB);
    expect(get(ui).split).toBeNull();
    ui.update((u) => ({
      ...u,
      openTabs: [PLAN_TAB, 'a.ts'],
      activeTab: PLAN_TAB,
    }));
    splitEditor(PLAN_TAB);
    expect(get(ui).split).toBeNull();
  });

  it('lists file tabs from both panes without duplicates', () => {
    splitEditor('a.ts');
    ui.update((u) => ({
      ...u,
      split: { tabs: ['a.ts', 'b.ts'], active: 'b.ts' },
    }));
    expect(getAllFileTabPaths()).toEqual(['a.ts', 'b.ts']);
    expect(getActiveFilePaths()).toEqual(['a.ts', 'b.ts']);
  });

  it('collapses split when last right tab is closed', () => {
    splitEditor('a.ts');
    closeFileTab('a.ts', 'split');
    expect(get(ui).split).toBeNull();
    expect(get(ui).openTabs).toContain('a.ts');
    expect(get(openFiles).some((f) => f.path === 'a.ts')).toBe(true);
  });

  it('moves right tabs left when main becomes empty', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: { tabs: ['b.ts'], active: 'b.ts' },
      focusedPane: 'split',
    }));
    closeFileTab('a.ts', 'main');
    const u = get(ui);
    expect(u.split).toBeNull();
    expect(u.openTabs).toEqual(['b.ts']);
    expect(u.activeTab).toBe('b.ts');
    expect(u.focusedPane).toBe('main');
  });

  it('close others clears split', () => {
    splitEditor('a.ts');
    ui.update((u) => ({
      ...u,
      split: { tabs: ['b.ts'], active: 'b.ts' },
    }));
    closeOtherFileTabs('a.ts', 'main');
    const u = get(ui);
    expect(u.split).toBeNull();
    expect(u.openTabs).toEqual(['a.ts']);
    expect(get(openFiles).map((f) => f.path)).toEqual(['a.ts']);
  });

  it('close all clears split and keeps plan', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts', PLAN_TAB],
      activeTab: 'a.ts',
      split: { tabs: ['b.ts'], active: 'b.ts' },
    }));
    closeAllFileTabs();
    const u = get(ui);
    expect(u.split).toBeNull();
    expect(u.openTabs).toEqual([PLAN_TAB]);
    expect(u.activeTab).toBe(PLAN_TAB);
  });

  it('unsplit merges unique tabs into main', () => {
    splitEditor('a.ts');
    ui.update((u) => ({
      ...u,
      split: { tabs: ['b.ts'], active: 'b.ts' },
      focusedPane: 'split',
    }));
    unsplitEditor();
    const u = get(ui);
    expect(u.split).toBeNull();
    expect(u.openTabs).toEqual(['a.ts', 'b.ts']);
    expect(u.activeTab).toBe('b.ts');
  });
});
