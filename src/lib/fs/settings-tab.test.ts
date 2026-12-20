import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import { openSettingsTab, SETTINGS_TAB, settingsFocusEpoch, settingsSection } from './editor';

describe('settings tab in editor state', () => {
  beforeEach(() => {
    settingsFocusEpoch.set(0);
    settingsSection.set('appearance');
    ui.set({
      ...get(ui),
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'split',
      editorVisible: false,
    });
  });

  it('opens as an active main tab and shows the editor column', () => {
    openSettingsTab('models');
    const u = get(ui);
    expect(u.openTabs).toEqual(['a.ts', SETTINGS_TAB]);
    expect(u.activeTab).toBe(SETTINGS_TAB);
    expect(u.focusedPane).toBe('main');
    expect(u.editorVisible).toBe(true);
    expect(get(settingsSection)).toBe('models');
    expect(get(settingsFocusEpoch)).toBe(1);
  });

  it('shows the editor again when the settings tab is already open', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts', SETTINGS_TAB],
      activeTab: SETTINGS_TAB,
      editorVisible: false,
    }));
    openSettingsTab();
    const u = get(ui);
    expect(u.openTabs).toEqual(['a.ts', SETTINGS_TAB]);
    expect(u.activeTab).toBe(SETTINGS_TAB);
    expect(u.editorVisible).toBe(true);
    expect(get(settingsFocusEpoch)).toBe(1);
  });
});
