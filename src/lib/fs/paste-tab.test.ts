import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import {
  clearAllPasteMedia,
  clearPasteMedia,
  extForImageMime,
  getPasteMedia,
  isPasteMediaPath,
  isPasteTab,
  nextPasteImagePath,
  nextPasteTextPath,
  parseClipboardData,
  pasteMediaStore,
  pasteTabBaseName,
  remapPasteMedia,
  resetPasteTabCounters,
  resolveSaveAsPath,
  setPasteMedia,
} from './paste-tab';

function fakeDataTransfer(opts: {
  images?: { type: string; file: File }[];
  text?: string;
}): DataTransfer {
  const images = opts.images ?? [];
  const text = opts.text ?? '';
  const items = [
    ...images.map((img) => ({
      kind: 'file' as const,
      type: img.type,
      getAsFile: () => img.file,
    })),
    ...(text
      ? [
          {
            kind: 'string' as const,
            type: 'text/plain',
            getAsFile: () => null,
          },
        ]
      : []),
  ];
  return {
    items: items as unknown as DataTransferItemList,
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  } as DataTransfer;
}

describe('paste-tab helpers', () => {
  beforeEach(() => {
    resetPasteTabCounters();
    clearAllPasteMedia();
  });

  it('detects paste tab paths and basenames', () => {
    expect(isPasteTab('__paste__/screenshot-1.png')).toBe(true);
    expect(isPasteTab('src/a.png')).toBe(false);
    expect(pasteTabBaseName('__paste__/screenshot-1.png')).toBe('screenshot-1.png');
  });

  it('maps image mime types to extensions', () => {
    expect(extForImageMime('image/png')).toBe('png');
    expect(extForImageMime('image/jpeg')).toBe('jpg');
    expect(extForImageMime('image/webp; charset=binary')).toBe('webp');
    expect(extForImageMime('image/unknown')).toBe('png');
  });

  it('allocates sequential paste paths', () => {
    expect(nextPasteImagePath('image/png')).toBe('__paste__/screenshot-1.png');
    expect(nextPasteImagePath('image/jpeg')).toBe('__paste__/screenshot-2.jpg');
    expect(nextPasteTextPath('md')).toBe('__paste__/untitled-1.md');
    expect(nextPasteTextPath('.txt')).toBe('__paste__/untitled-2.txt');
  });

  it('stores and remaps paste media until cleared', () => {
    const path = '__paste__/screenshot-1.png';
    const bytes = new Uint8Array([1, 2, 3]);
    setPasteMedia(path, { bytes, mime: 'image/png' });
    expect(isPasteMediaPath(path)).toBe(true);
    expect(getPasteMedia(path)?.bytes).toEqual(bytes);

    remapPasteMedia(path, 'assets/shot.png');
    expect(getPasteMedia(path)).toBeNull();
    expect(get(pasteMediaStore).has('assets/shot.png')).toBe(false);

    setPasteMedia(path, { bytes, mime: 'image/png' });
    remapPasteMedia(path, '__paste__/screenshot-9.png');
    expect(getPasteMedia('__paste__/screenshot-9.png')?.mime).toBe('image/png');
    clearPasteMedia('__paste__/screenshot-9.png');
    expect(isPasteMediaPath('__paste__/screenshot-9.png')).toBe(false);
  });

  it('prefers clipboard images over text', () => {
    const file = new File([new Uint8Array([9])], 'clip.png', { type: 'image/png' });
    const parsed = parseClipboardData(
      fakeDataTransfer({ images: [{ type: 'image/png', file }], text: 'hello' }),
    );
    expect(parsed).toEqual({ kind: 'image', file, mime: 'image/png' });
  });

  it('falls back to plain text and ignores empty clipboard', () => {
    expect(parseClipboardData(fakeDataTransfer({ text: 'hello' }))).toEqual({
      kind: 'text',
      text: 'hello',
    });
    expect(parseClipboardData(fakeDataTransfer({ text: '' }))).toBeNull();
    expect(parseClipboardData(null)).toBeNull();
  });
});

describe('resolveSaveAsPath', () => {
  it('saves plain names at the project root', () => {
    expect(resolveSaveAsPath('', 'test.png')).toBe('test.png');
    expect(resolveSaveAsPath('', '  shot.jpg  ')).toBe('shot.jpg');
  });

  it('accepts nested relative paths from the name field', () => {
    expect(resolveSaveAsPath('', 'test/images/test.png')).toBe('test/images/test.png');
    expect(resolveSaveAsPath('', '\\test\\images\\a.webp')).toBe('test/images/a.webp');
    expect(resolveSaveAsPath('assets', 'icons/logo.png')).toBe('assets/icons/logo.png');
  });

  it('rejects empty names, extension-only basenames, and parent segments', () => {
    expect(() => resolveSaveAsPath('', '')).toThrow('Enter a name');
    expect(() => resolveSaveAsPath('', '.png')).toThrow('Enter a name');
    expect(() => resolveSaveAsPath('', 'a/../b.png')).toThrow('..');
    expect(() => resolveSaveAsPath('', 'test/images/.png')).toThrow('Enter a name');
  });
});
