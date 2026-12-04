import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  folderTabId,
  folderTabName,
  folderTabPath,
  getFolderCursor,
  getFolderScrollTop,
  isFolderTab,
  setFolderCursor,
  setFolderScrollTop,
} from './folder-tab';
import {
  closePathsUnder,
  getAllFileTabPaths,
  isVirtualTab,
  openFiles,
  openFolderTab,
  remapOpenPaths,
} from './editor';
import { isRasterImagePath } from './preview';

describe('folder tab ids', () => {
  it('round-trips the project-relative path', () => {
    const id = folderTabId('assets/textures');
    expect(isFolderTab(id)).toBe(true);
    expect(folderTabPath(id)).toBe('assets/textures');
  });

  it('uses the last path segment as the tab title', () => {
    expect(folderTabName(folderTabId('assets/textures'))).toBe('textures');
    expect(folderTabName(folderTabId('top'))).toBe('top');
  });

  it('is a virtual tab and never a file tab', () => {
    const id = folderTabId('assets');
    expect(isVirtualTab(id)).toBe(true);
    expect(isFolderTab('assets/a.png')).toBe(false);
    expect(folderTabPath('assets/a.png')).toBeNull();
  });
});

describe('isRasterImagePath', () => {
  it('accepts raster images and rejects svg and other files', () => {
    expect(isRasterImagePath('a/texture.png')).toBe(true);
    expect(isRasterImagePath('a/photo.JPG')).toBe(true);
    expect(isRasterImagePath('a/icon.webp')).toBe(true);
    expect(isRasterImagePath('a/logo.svg')).toBe(false);
    expect(isRasterImagePath('a/readme.md')).toBe(false);
  });
});

describe('folder tab in editor state', () => {
  beforeEach(() => {
    openFiles.set([]);
    ui.set({
      ...get(ui),
      openTabs: ['a.ts'],
      activeTab: 'a.ts',
      split: null,
      focusedPane: 'main',
      editorVisible: false,
    });
  });

  it('opens as an active main tab and shows the editor column', () => {
    openFolderTab('textures');
    const u = get(ui);
    expect(u.openTabs).toEqual(['a.ts', folderTabId('textures')]);
    expect(u.activeTab).toBe(folderTabId('textures'));
    expect(u.focusedPane).toBe('main');
    expect(u.editorVisible).toBe(true);
  });

  it('focuses the existing tab instead of duplicating it', () => {
    openFolderTab('textures');
    openFolderTab('textures');
    expect(get(ui).openTabs.filter((p) => isFolderTab(p))).toHaveLength(1);
  });

  it('stays out of the agent file tab list', () => {
    openFolderTab('textures');
    expect(getAllFileTabPaths()).toEqual(['a.ts']);
  });

  it('follows the folder when it is renamed', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts', folderTabId('img/a')],
      activeTab: folderTabId('img/a'),
    }));
    remapOpenPaths('img', 'pics');
    expect(get(ui).openTabs).toEqual(['a.ts', folderTabId('pics/a')]);
    expect(get(ui).activeTab).toBe(folderTabId('pics/a'));
  });

  it('remembers the folder shown inside the tab across tab switches', () => {
    const id = folderTabId('assets');
    expect(getFolderCursor(id)).toBe('assets');
    setFolderCursor(id, 'assets/textures/deep');
    // Другой таб и возврат: обозреватель читает запомненную папку, а не корень.
    expect(getFolderCursor(id)).toBe('assets/textures/deep');
  });

  it('moves the remembered folder when its parent is renamed', () => {
    const id = folderTabId('img/a');
    setFolderCursor(id, 'img/a/sub');
    remapOpenPaths('img', 'pics');
    expect(getFolderCursor(folderTabId('pics/a'))).toBe('pics/a/sub');
  });

  it('keeps scroll for the same folder and starts a new folder at the top', () => {
    const id = folderTabId('scroll-test');
    setFolderCursor(id, 'scroll-test');
    setFolderScrollTop(id, 'scroll-test', 320);
    expect(getFolderScrollTop(id, 'scroll-test')).toBe(320);
    // Повторная установка той же папки (эффект при монтировании) не сбрасывает прокрутку.
    setFolderCursor(id, 'scroll-test');
    expect(getFolderScrollTop(id, 'scroll-test')).toBe(320);
    setFolderCursor(id, 'scroll-test/sub');
    expect(getFolderScrollTop(id, 'scroll-test/sub')).toBe(0);
    expect(getFolderScrollTop(id, 'scroll-test')).toBe(0);
  });

  it('moves the remembered scroll with the folder on rename', () => {
    const id = folderTabId('rn-scroll');
    setFolderCursor(id, 'rn-scroll');
    setFolderScrollTop(id, 'rn-scroll', 150);
    remapOpenPaths('rn-scroll', 'rn-moved');
    expect(getFolderScrollTop(folderTabId('rn-moved'), 'rn-moved')).toBe(150);
  });

  it('goes back to the tab root when the remembered subfolder is deleted', () => {
    const id = folderTabId('gone-root-test/keep');
    setFolderCursor(id, 'gone-root-test/keep/old');
    closePathsUnder('gone-root-test/keep/old');
    expect(getFolderCursor(id)).toBe('gone-root-test/keep');
  });

  it('closes when its folder is deleted and keeps unrelated folder tabs', () => {
    ui.update((u) => ({
      ...u,
      openTabs: ['a.ts', folderTabId('img/a'), folderTabId('other')],
      activeTab: folderTabId('img/a'),
    }));
    closePathsUnder('img');
    const u = get(ui);
    expect(u.openTabs).toEqual(['a.ts', folderTabId('other')]);
    expect(u.activeTab).toBe('a.ts');
  });
});
