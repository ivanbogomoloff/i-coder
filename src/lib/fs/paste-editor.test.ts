import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  clearOpenFiles,
  closeFileTab,
  isEditorPathDirty,
  openFiles,
  openMediaTab,
  openPasteImageTab,
  openPasteTextTab,
  remapOpenPaths,
  saveEditorFile,
  setSaveNamePrompt,
} from './editor';
import {
  clearAllPasteMedia,
  getPasteMedia,
  isPasteMediaPath,
  pasteMediaStore,
  resetPasteTabCounters,
} from './paste-tab';

const {
  writeFile,
  writeBytes,
  readBytes,
  exists,
  refreshTree,
  revealTreePath,
} = vi.hoisted(() => ({
  writeFile: vi.fn(async () => undefined),
  writeBytes: vi.fn(async () => undefined),
  readBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
  exists: vi.fn(async () => false),
  refreshTree: vi.fn(async () => undefined),
  revealTreePath: vi.fn(async () => undefined),
}));

vi.mock('./store', async () => {
  const actual = await vi.importActual<typeof import('./store')>('./store');
  return {
    ...actual,
    getWorkspace: () => ({
      backend: 'idb',
      name: 'test',
      writeFile,
      writeBytes,
      readBytes,
      exists,
      createFile: writeFile,
    }),
    cloudProjectId: { subscribe: (fn: (v: null) => void) => (fn(null), () => {}) },
    refreshAfterPersistedFile: vi.fn(async () => undefined),
    refreshTree,
    revealTreePath,
    refreshCloudDirtyFlag: vi.fn(),
    unmarkChanged: vi.fn(),
    ensureTreeAncestors: vi.fn(async () => undefined),
  };
});

describe('paste editor tabs', () => {
  beforeEach(() => {
    resetPasteTabCounters();
    clearAllPasteMedia();
    clearOpenFiles();
    writeFile.mockClear();
    writeBytes.mockClear();
    readBytes.mockClear();
    refreshTree.mockClear();
    revealTreePath.mockClear();
    exists.mockReset();
    exists.mockResolvedValue(false);
    setSaveNamePrompt(null);
    ui.set({
      ...get(ui),
      openTabs: [],
      activeTab: null,
      split: null,
      focusedPane: 'main',
    });
  });

  it('opens a dirty text paste tab', () => {
    const path = openPasteTextTab('hello', 'md');
    expect(path).toBe('__paste__/untitled-1.md');
    expect(get(ui).activeTab).toBe(path);
    expect(get(openFiles)).toEqual([
      { path, content: 'hello', dirty: true, encoding: 'utf-8', eol: 'lf' },
    ]);
    expect(isEditorPathDirty(path)).toBe(true);
  });

  it('opens an image paste tab from memory', () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const path = openPasteImageTab(bytes, 'image/png');
    expect(path).toBe('__paste__/screenshot-1.png');
    expect(get(ui).activeTab).toBe(path);
    expect(getPasteMedia(path)?.bytes).toEqual(bytes);
    expect(isPasteMediaPath(path)).toBe(true);
    expect(isEditorPathDirty(path)).toBe(true);
  });

  it('clears paste media when the tab is closed', () => {
    const path = openPasteImageTab(new Uint8Array([1]), 'image/png');
    closeFileTab(path);
    expect(get(pasteMediaStore).size).toBe(0);
    expect(get(ui).openTabs).not.toContain(path);
  });

  it('saves a paste text tab through the name prompt and remaps the path', async () => {
    const path = openPasteTextTab('body', 'txt');
    setSaveNamePrompt(async () => 'notes/pasted.txt');
    const ok = await saveEditorFile(path);
    expect(ok).toBe(true);
    expect(writeBytes).toHaveBeenCalledWith('notes/pasted.txt', new TextEncoder().encode('body'));
    expect(writeFile).not.toHaveBeenCalled();
    expect(get(ui).activeTab).toBe('notes/pasted.txt');
    expect(get(openFiles)[0]).toMatchObject({ path: 'notes/pasted.txt', dirty: false });
    expect(refreshTree).toHaveBeenCalled();
    expect(revealTreePath).toHaveBeenCalledWith('notes/pasted.txt');
  });

  it('saves a paste image tab with writeBytes and drops memory bytes', async () => {
    const bytes = new Uint8Array([7, 8]);
    const path = openPasteImageTab(bytes, 'image/png');
    setSaveNamePrompt(async () => 'shot.png');
    const ok = await saveEditorFile(path);
    expect(ok).toBe(true);
    expect(writeBytes).toHaveBeenCalledWith('shot.png', bytes);
    expect(getPasteMedia(path)).toBeNull();
    expect(get(ui).activeTab).toBe('shot.png');
    expect(get(ui).openTabs).toContain('shot.png');
    expect(refreshTree).toHaveBeenCalled();
    expect(revealTreePath).toHaveBeenCalledWith('shot.png');
  });

  it('asks the save dialog for the project root parent', async () => {
    const path = openPasteTextTab('x', 'txt');
    const prompt = vi.fn(async () => 'root.txt');
    setSaveNamePrompt(prompt);
    await saveEditorFile(path);
    expect(prompt).toHaveBeenCalledWith({
      title: 'Save file',
      defaultName: 'untitled-1.txt',
      parentDir: '',
    });
  });

  it('prefills the save dialog with the folder the paste was opened on', async () => {
    const path = openPasteTextTab('x', 'txt', 'notes');
    const prompt = vi.fn(async () => 'notes/untitled-1.txt');
    setSaveNamePrompt(prompt);
    await saveEditorFile(path);
    expect(prompt).toHaveBeenCalledWith({
      title: 'Save file',
      defaultName: 'notes/untitled-1.txt',
      parentDir: '',
    });
  });

  it('remaps paste media keys when paths move between paste ids', () => {
    const from = openPasteImageTab(new Uint8Array([1]), 'image/png');
    remapOpenPaths(from, '__paste__/screenshot-9.png');
    expect(getPasteMedia(from)).toBeNull();
    expect(getPasteMedia('__paste__/screenshot-9.png')?.bytes).toEqual(new Uint8Array([1]));
  });

  it('opens a media tab without reading the whole file', async () => {
    exists.mockResolvedValue(true);
    await openMediaTab('shot.png');
    expect(exists).toHaveBeenCalledWith('shot.png');
    expect(readBytes).not.toHaveBeenCalled();
    expect(get(ui).activeTab).toBe('shot.png');
    expect(get(ui).openTabs).toContain('shot.png');
  });

  it('opens an mp4 tab without reading the whole file', async () => {
    exists.mockResolvedValue(true);
    await openMediaTab('clip.mp4');
    expect(exists).toHaveBeenCalledWith('clip.mp4');
    expect(readBytes).not.toHaveBeenCalled();
    expect(get(ui).activeTab).toBe('clip.mp4');
    expect(get(ui).openTabs).toContain('clip.mp4');
  });

  it('cancels save when the name prompt returns null', async () => {
    const path = openPasteTextTab('x', 'txt');
    setSaveNamePrompt(async () => null);
    expect(await saveEditorFile(path)).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
    expect(get(ui).activeTab).toBe(path);
  });
});
