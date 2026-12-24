import { describe, expect, it } from 'vitest';
import {
  blobForPreview,
  externalPreviewKind,
  fileUrlForPath,
  isBinaryMediaPath,
  isSvgPath,
  joinAbsPath,
  toAbsolutePath,
  workspaceRootOf,
  mediaViewerKind,
  mimeForPath,
  openHtmlPreview,
  parsePreviewByteRange,
  parsePreviewFsPath,
  previewFsUrl,
  slicePreviewBytes,
} from './preview';

describe('externalPreviewKind', () => {
  it('classifies html, images, pdf, audio and video', () => {
    expect(externalPreviewKind('games/index.html')).toBe('html');
    expect(externalPreviewKind('page.HTM')).toBe('html');
    expect(externalPreviewKind('photo.PNG')).toBe('image');
    expect(externalPreviewKind('icon.svg')).toBe('image');
    expect(externalPreviewKind('doc.pdf')).toBe('pdf');
    expect(externalPreviewKind('clip.webm')).toBe('video');
    expect(externalPreviewKind('song.mp3')).toBe('audio');
  });

  it('ignores source files', () => {
    expect(externalPreviewKind('app.ts')).toBeNull();
    expect(externalPreviewKind('readme.md')).toBeNull();
    expect(externalPreviewKind('Makefile')).toBeNull();
  });
});

describe('binary media', () => {
  it('treats svg as text and other media as binary viewers', () => {
    expect(isSvgPath('art/logo.svg')).toBe(true);
    expect(isBinaryMediaPath('art/logo.svg')).toBe(false);
    expect(mediaViewerKind('art/logo.svg')).toBe('image');
    expect(isBinaryMediaPath('shot.jpg')).toBe(true);
    expect(isBinaryMediaPath('manual.pdf')).toBe(true);
    expect(isBinaryMediaPath('clip.mp4')).toBe(true);
    expect(mediaViewerKind('clip.mp4')).toBe('video');
    expect(isBinaryMediaPath('notes.txt')).toBe(false);
  });
});

describe('mimeForPath', () => {
  it('maps preview extensions', () => {
    expect(mimeForPath('a.png')).toBe('image/png');
    expect(mimeForPath('a.jpg')).toBe('image/jpeg');
    expect(mimeForPath('a.pdf')).toBe('application/pdf');
    expect(mimeForPath('a.mp4')).toBe('video/mp4');
    expect(mimeForPath('a.mp3')).toBe('audio/mpeg');
    expect(mimeForPath('a.unknown')).toBe('application/octet-stream');
  });
});

describe('blobForPreview', () => {
  it('fills an empty or generic type from the extension', () => {
    expect(blobForPreview(new Blob(['x']), 'a.png').type).toBe('image/png');
    expect(blobForPreview(new Blob(['x'], { type: 'application/octet-stream' }), 'a.pdf').type).toBe(
      'application/pdf',
    );
    const typed = new Blob(['x'], { type: 'image/png' });
    expect(blobForPreview(typed, 'a.png')).toBe(typed);
  });
});

describe('parsePreviewByteRange', () => {
  it('matches the preview worker range rules', () => {
    expect(parsePreviewByteRange(10, null)).toEqual({ kind: 'full' });
    expect(parsePreviewByteRange(10, 'bytes=0-')).toEqual({ kind: 'slice', start: 0, end: 9 });
    expect(parsePreviewByteRange(10, 'bytes=2-4')).toEqual({ kind: 'slice', start: 2, end: 4 });
    expect(parsePreviewByteRange(10, 'bytes=2-99')).toEqual({ kind: 'slice', start: 2, end: 9 });
    expect(parsePreviewByteRange(10, 'bytes=10-12')).toEqual({ kind: 'unsatisfiable' });
    expect(parsePreviewByteRange(10, 'bytes=5-1')).toEqual({ kind: 'unsatisfiable' });
    expect(parsePreviewByteRange(10, 'bytes=-5')).toEqual({ kind: 'full' });
  });
});

describe('previewFsUrl', () => {
  it('round-trips a nested path and keeps the session in the path', () => {
    const url = previewFsUrl('sess/1', 'games/my file/index.html');
    expect(url.startsWith('/preview/fs/s/')).toBe(true);
    expect(parsePreviewFsPath(url)).toEqual({
      sessionId: 'sess/1',
      relPath: 'games/my file/index.html',
    });
    const pathname = new URL(url, 'http://localhost').pathname;
    expect(parsePreviewFsPath(pathname)).toEqual({
      sessionId: 'sess/1',
      relPath: 'games/my file/index.html',
    });
  });

  it('rejects traversal and foreign paths', () => {
    expect(() => previewFsUrl('id', '../secret.html')).toThrow('Invalid path');
    expect(parsePreviewFsPath('/preview/fs/s/id/../secret.html')).toBeNull();
    expect(parsePreviewFsPath('/preview/index.html')).toBeNull();
    expect(parsePreviewFsPath('/preview/fs/s/id/')).toBeNull();
  });
});

describe('slicePreviewBytes', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const sample = encoder.encode('Hello World');

  it('handles HEAD request without slicing body', () => {
    const res = slicePreviewBytes(sample, null, 'HEAD');
    expect(res).toEqual({
      kind: 'head',
      status: 200,
      size: sample.byteLength,
    });
  });

  it('serves full body when range is absent', () => {
    const res = slicePreviewBytes(sample, null);
    expect(res.kind).toBe('full');
    expect(res.status).toBe(200);
    expect(res.size).toBe(sample.byteLength);
    if (res.kind === 'full') {
      expect(decoder.decode(res.body)).toBe('Hello World');
    }
  });

  it('serves partial slice for valid byte range', () => {
    const res = slicePreviewBytes(sample, 'bytes=0-4');
    expect(res.kind).toBe('slice');
    expect(res.status).toBe(206);
    expect(res.size).toBe(sample.byteLength);
    if (res.kind === 'slice') {
      expect(res.contentRange).toBe(`bytes 0-4/${sample.byteLength}`);
      expect(decoder.decode(res.body)).toBe('Hello');
    }
  });

  it('returns 416 for unsatisfiable range', () => {
    const res = slicePreviewBytes(sample, 'bytes=50-60');
    expect(res).toEqual({
      kind: 'unsatisfiable',
      status: 416,
      size: sample.byteLength,
      contentRange: `bytes */${sample.byteLength}`,
    });
  });
});

describe('joinAbsPath', () => {
  it('joins a relative path onto an absolute root', () => {
    expect(joinAbsPath('/work/app', 'games/index.html')).toBe('/work/app/games/index.html');
    expect(joinAbsPath('C:\\work\\app', 'games/index.html')).toBe('C:\\work\\app\\games\\index.html');
  });

  it('rejects parent segments', () => {
    expect(() => joinAbsPath('/work/app', '../secret.html')).toThrow('Invalid path');
    expect(() => joinAbsPath('/work/app', '')).toThrow('Invalid path');
  });
});

describe('toAbsolutePath', () => {
  it('joins a file and keeps the project root for an empty relative path', () => {
    expect(toAbsolutePath('/work/app', 'src/main.ts')).toBe('/work/app/src/main.ts');
    expect(toAbsolutePath('/work/app/', '')).toBe('/work/app');
    expect(toAbsolutePath('/work/app', '.')).toBe('/work/app');
    expect(toAbsolutePath('C:\\work\\app', 'src/main.ts')).toBe('C:\\work\\app\\src\\main.ts');
  });

  it('rejects parent segments', () => {
    expect(() => toAbsolutePath('/work/app', '../secret')).toThrow('Invalid path');
  });
});

describe('workspaceRootOf', () => {
  it('reads a non-empty rootPath', () => {
    expect(workspaceRootOf({ rootPath: '/work/app' })).toBe('/work/app');
    expect(workspaceRootOf({ rootPath: '  ' })).toBeNull();
    expect(workspaceRootOf(null)).toBeNull();
  });
});

describe('fileUrlForPath', () => {
  it('builds a file url and encodes spaces', () => {
    expect(fileUrlForPath('/work/my app/index.html')).toBe('file:///work/my%20app/index.html');
    expect(fileUrlForPath('C:\\work\\index.html')).toBe('file:///C:/work/index.html');
  });
});

describe('openHtmlPreview', () => {
  it('rejects unsupported filesystems without opening a popup', async () => {
    await expect(openHtmlPreview({} as never, 'index.html')).rejects.toThrow(
      'Unsupported file system',
    );
  });
});
