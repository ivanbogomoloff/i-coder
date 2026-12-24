import { afterEach, describe, expect, it, vi } from 'vitest';
import { IdbWorkspaceFs } from '../cloud/idbFs';
import { mediaPlaybackSrc, mediaPlaybackUrl } from './media-url';
import { setPasteMedia, resetPasteTabCounters, clearAllPasteMedia } from './paste-tab';
import { createFakeRoot } from './testing/fake-handles';
import { WorkspaceFs } from './workspace';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));

describe('mediaPlaybackUrl', () => {
  afterEach(() => {
    resetPasteTabCounters();
    clearAllPasteMedia();
    vi.unstubAllGlobals();
  });

  it('creates a blob url from a local folder file without reading it as text', async () => {
    const fake = createFakeRoot();
    const ws = new WorkspaceFs(fake.root);
    await ws.writeBytes('clip.mp4', new Uint8Array([0, 1, 2, 3]));
    const created: Blob[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return 'blob:clip';
      },
      revokeObjectURL: () => undefined,
    });

    const playback = await mediaPlaybackUrl(ws, 'clip.mp4');
    expect(playback).toEqual({ url: 'blob:clip', revoke: true });
    expect(created).toHaveLength(1);
    expect(created[0]?.type).toBe('video/mp4');
    expect(created[0]?.size).toBe(4);
  });

  it('uses the asset protocol for a desktop folder file', async () => {
    const playback = await mediaPlaybackUrl(
      { backend: 'native', rootPath: '/work/app', readBytes: vi.fn() } as never,
      'media/clip.mp4',
    );
    expect(playback.revoke).toBe(false);
    expect(playback.url).toBe(`asset://localhost/${encodeURIComponent('/work/app/media/clip.mp4')}`);
    expect(mediaPlaybackSrc(playback, 2)).toBe(`${playback.url}?v=2`);
  });

  it('creates a blob url from cloud bytes already in memory', async () => {
    const fs = new IdbWorkspaceFs('p1', 'cloud', [
      { path: 'clip.mp4', kind: 'file', bytes: new Uint8Array([9, 8, 7]) },
    ]);
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => `blob:cloud:${blob.size}`,
      revokeObjectURL: () => undefined,
    });
    await expect(mediaPlaybackUrl(fs, 'clip.mp4')).resolves.toEqual({
      url: 'blob:cloud:3',
      revoke: true,
    });
  });

  it('creates a blob url from paste media', async () => {
    setPasteMedia('__paste__/clip.mp4', { bytes: new Uint8Array([1, 2]), mime: 'video/mp4' });
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => `blob:paste:${blob.size}`,
      revokeObjectURL: () => undefined,
    });
    await expect(mediaPlaybackUrl(null, '__paste__/clip.mp4')).resolves.toEqual({
      url: 'blob:paste:2',
      revoke: true,
    });
  });
});
