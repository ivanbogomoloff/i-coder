import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  ensurePlanTabOpen,
  openFiles,
  openFileTab,
  planTabId,
  showTab,
  unlockPlanSessionTab,
} from './editor';

const PLAN_SESSION = 'plan-session';

describe('opening a tab shows the editor column', () => {
  beforeEach(() => {
    unlockPlanSessionTab(PLAN_SESSION);
    openFiles.set([{ path: 'a.ts', content: 'a', dirty: false, encoding: 'utf-8', eol: 'lf' }]);
    ui.set({
      ...get(ui),
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
      editorVisible: false,
    });
  });

  it('shows the editor when opening an already loaded file', async () => {
    await openFileTab('a.ts');
    const u = get(ui);
    expect(u.activeTab).toBe('a.ts');
    expect(u.editorVisible).toBe(true);
  });

  it('shows the editor again when the file is already the active tab', async () => {
    ui.update((u) => ({ ...u, editorVisible: false, activeTab: 'a.ts' }));
    await openFileTab('a.ts');
    expect(get(ui).editorVisible).toBe(true);
    expect(get(ui).activeTab).toBe('a.ts');
  });

  it('shows the editor when focusing a tab with showTab', () => {
    showTab('a.ts');
    expect(get(ui).editorVisible).toBe(true);
    expect(get(ui).activeTab).toBe('a.ts');
  });

  it('shows the editor when focusing a plan tab', () => {
    ensurePlanTabOpen(PLAN_SESSION, true);
    const u = get(ui);
    expect(u.openTabs).toContain(planTabId(PLAN_SESSION));
    expect(u.activeTab).toBe(planTabId(PLAN_SESSION));
    expect(u.editorVisible).toBe(true);
  });
});
