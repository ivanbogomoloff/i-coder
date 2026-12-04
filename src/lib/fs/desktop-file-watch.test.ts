import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import { clearAllImageEdits, setImageEdit } from './image-edit';
import { PASTE_TAB_PREFIX } from './paste-tab';
import { fsStore, type AnyWorkspaceFs } from './store';
import { clearOpenFiles, mediaPreviewEpoch, openFiles, type OpenFile } from './editor';
import { pollDesktopOpenFiles, stopDesktopOpenFileWatch } from './desktop-file-watch';

const flags = vi.hoisted(() => ({ desktop: true }));

vi.mock('../platform/detect', () => ({
  isDesktop: () => flags.desktop,
}));

type DiskFile = { text: string; size: number; mtimeMs: number };

const disk = new Map<string, DiskFile>();
let stats = 0;
let reads = 0;

const workspace = {
  backend: 'native' as const,
  name: 'proj',
  rootPath: '/tmp/proj',
  async fileStat(path: string) {
    stats += 1;
    const row = disk.get(path);
    if (!row) throw new Error('missing');
    return { size: row.size, mtimeMs: row.mtimeMs };
  },
  async readFile(path: string) {
    reads += 1;
    const row = disk.get(path);
    if (!row) throw new Error('missing');
    return row.text;
  },
};

function file(path: string, content: string, dirty = false): OpenFile {
  return { path, content, dirty, encoding: 'utf-8', eol: 'lf' };
}

function useWorkspace(backend: 'native' | 'idb' = 'native') {
  fsStore.set({ ...workspace, backend } as unknown as AnyWorkspaceFs);
}

describe('desktop open file watch', () => {
  beforeEach(() => {
    flags.desktop = true;
    disk.clear();
    stats = 0;
    reads = 0;
    clearOpenFiles();
    clearAllImageEdits();
    useWorkspace();
    ui.set({
      ...get(ui),
      openTabs: [],
      activeTab: null,
      split: null,
      focusedPane: 'main',
    });
  });

  afterEach(() => {
    stopDesktopOpenFileWatch();
    clearOpenFiles();
    fsStore.set(null);
  });

  it('reloads a clean http file after the signature changes', async () => {
    disk.set('api.http', { text: 'GET /a\n', size: 7, mtimeMs: 1_000 });
    openFiles.set([file('api.http', 'GET /a\n')]);
    ui.update((state) => ({ ...state, openTabs: ['api.http'], activeTab: 'api.http' }));

    await pollDesktopOpenFiles();
    expect(reads).toBe(0);
    expect(get(openFiles)[0]?.content).toBe('GET /a\n');

    disk.set('api.http', { text: 'GET /b\n', size: 7, mtimeMs: 2_000 });
    await pollDesktopOpenFiles();

    expect(reads).toBe(1);
    expect(get(openFiles)[0]).toMatchObject({ content: 'GET /b\n', dirty: false });
  });

  it('does not overwrite a dirty buffer', async () => {
    disk.set('api.http', { text: 'disk\n', size: 5, mtimeMs: 1_000 });
    openFiles.set([file('api.http', 'local\n', true)]);
    ui.update((state) => ({ ...state, openTabs: ['api.http'], activeTab: 'api.http' }));

    await pollDesktopOpenFiles();
    disk.set('api.http', { text: 'other\n', size: 6, mtimeMs: 2_000 });
    await pollDesktopOpenFiles();

    expect(reads).toBe(0);
    expect(get(openFiles)[0]?.content).toBe('local\n');
    expect(get(openFiles)[0]?.dirty).toBe(true);
  });

  it('skips paste tabs', async () => {
    const path = `${PASTE_TAB_PREFIX}note.txt`;
    disk.set(path, { text: 'disk\n', size: 5, mtimeMs: 2_000 });
    openFiles.set([file(path, 'paste\n')]);
    ui.update((state) => ({ ...state, openTabs: [path], activeTab: path }));

    await pollDesktopOpenFiles();
    await pollDesktopOpenFiles();

    expect(stats).toBe(0);
    expect(get(openFiles)[0]?.content).toBe('paste\n');
  });

  it('does not write the store when the mtime changes but the text matches', async () => {
    disk.set('api.http', { text: 'same\n', size: 5, mtimeMs: 1_000 });
    openFiles.set([file('api.http', 'same\n')]);
    ui.update((state) => ({ ...state, openTabs: ['api.http'], activeTab: 'api.http' }));

    let writes = 0;
    const unsubscribe = openFiles.subscribe(() => {
      writes += 1;
    });
    writes = 0;

    await pollDesktopOpenFiles();
    disk.set('api.http', { text: 'same\n', size: 5, mtimeMs: 2_000 });
    await pollDesktopOpenFiles();

    expect(reads).toBe(1);
    expect(writes).toBe(0);
    expect(get(openFiles)[0]?.content).toBe('same\n');
    unsubscribe();
  });

  it('refreshes an open image when its signature changes', async () => {
    disk.set('pic.png', { text: '', size: 10, mtimeMs: 1_000 });
    ui.update((state) => ({ ...state, openTabs: ['pic.png'], activeTab: 'pic.png' }));

    await pollDesktopOpenFiles();
    expect(get(mediaPreviewEpoch)['pic.png']).toBeUndefined();

    disk.set('pic.png', { text: '', size: 12, mtimeMs: 2_000 });
    await pollDesktopOpenFiles();
    expect(get(mediaPreviewEpoch)['pic.png']).toBe(1);
  });

  it('leaves an unsaved image edit on the previous preview', async () => {
    disk.set('pic.png', { text: '', size: 10, mtimeMs: 1_000 });
    setImageEdit('pic.png', { bytes: new Uint8Array([1]), mime: 'image/png' });
    ui.update((state) => ({ ...state, openTabs: ['pic.png'], activeTab: 'pic.png' }));

    disk.set('pic.png', { text: '', size: 12, mtimeMs: 2_000 });
    await pollDesktopOpenFiles();
    await pollDesktopOpenFiles();

    expect(get(mediaPreviewEpoch)['pic.png']).toBeUndefined();
  });

  it('does not stat files outside a desktop folder', async () => {
    disk.set('api.http', { text: 'GET /\n', size: 5, mtimeMs: 1_000 });
    openFiles.set([file('api.http', 'old\n')]);
    ui.update((state) => ({ ...state, openTabs: ['api.http'], activeTab: 'api.http' }));

    flags.desktop = false;
    await pollDesktopOpenFiles();
    flags.desktop = true;
    useWorkspace('idb');
    await pollDesktopOpenFiles();

    expect(stats).toBe(0);
    expect(get(openFiles)[0]?.content).toBe('old\n');
  });
});
