import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  closeFileTab,
  closePathsUnder,
  isVirtualTab,
  openCommitSearchTab,
  openFolderSearchTab,
  openReferencesTab,
  remapOpenPaths,
} from '../fs/editor';
import { COMMIT_SEARCH_TAB } from '../git/commit-search-id';
import { REFERENCES_TAB } from '../lsp/references-id';
import {
  folderSearchSession,
  folderSearchSessions,
  folderSearchTabId,
  patchFolderSearchSession,
} from './folder-search-tab';

describe('search tabs', () => {
  beforeEach(() => {
    folderSearchSessions.set({});
    ui.set({
      ...get(ui),
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
      editorVisible: false,
    });
  });

  it('opens commit search and references as virtual main tabs', () => {
    openCommitSearchTab();
    expect(isVirtualTab(COMMIT_SEARCH_TAB)).toBe(true);
    expect(get(ui).openTabs).toEqual(['a.ts', COMMIT_SEARCH_TAB]);
    expect(get(ui).activeTab).toBe(COMMIT_SEARCH_TAB);
    expect(get(ui).editorVisible).toBe(true);

    openReferencesTab();
    expect(isVirtualTab(REFERENCES_TAB)).toBe(true);
    expect(get(ui).activeTab).toBe(REFERENCES_TAB);
    expect(get(ui).openTabs.filter((path) => path === REFERENCES_TAB)).toHaveLength(1);
  });

  it('keeps one folder-search tab per directory', () => {
    openFolderSearchTab('src');
    openFolderSearchTab('src');
    openFolderSearchTab('docs');
    const ids = get(ui).openTabs.filter((path) => path.startsWith('__folder_search__:'));
    expect(ids).toEqual([folderSearchTabId('src'), folderSearchTabId('docs')]);
    expect(isVirtualTab(folderSearchTabId('src'))).toBe(true);
  });

  it('follows the folder and its hits when the directory is renamed', () => {
    const id = folderSearchTabId('img/a');
    ui.update((state) => ({ ...state, openTabs: ['a.ts', id], activeTab: id }));
    patchFolderSearchSession(id, {
      query: 'logo',
      results: [{ kind: 'file', path: 'img/a/logo.png', score: 1 }],
    });
    remapOpenPaths('img', 'pics');
    const next = folderSearchTabId('pics/a');
    expect(get(ui).openTabs).toEqual(['a.ts', next]);
    expect(get(ui).activeTab).toBe(next);
    expect(folderSearchSession(next).query).toBe('logo');
    expect(folderSearchSession(next).results[0]?.path).toBe('pics/a/logo.png');
    expect(folderSearchSession(id).query).toBe('');
  });

  it('closes the search tab when its folder is deleted', () => {
    const id = folderSearchTabId('img/a');
    ui.update((state) => ({
      ...state,
      openTabs: ['a.ts', id, folderSearchTabId('other')],
      activeTab: id,
    }));
    patchFolderSearchSession(id, { query: 'x', completed: true });
    closePathsUnder('img');
    expect(get(ui).openTabs).toEqual(['a.ts', folderSearchTabId('other')]);
    expect(folderSearchSession(id).query).toBe('');
  });

  it('drops the folder query when the tab is closed', () => {
    openFolderSearchTab('src');
    const id = folderSearchTabId('src');
    patchFolderSearchSession(id, { query: 'keep' });
    closeFileTab(id);
    expect(get(ui).openTabs).not.toContain(id);
    expect(folderSearchSession(id).query).toBe('');
  });
});
