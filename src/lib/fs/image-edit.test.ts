import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import {
  applyColorToAlpha,
  applyGrayscale,
  clearAllImageEdits,
  clearImageEdit,
  getImageEdit,
  imageEditStore,
  isImageEditDirty,
  parseHexColor,
  remapImageEdit,
  rgbToHex,
  setImageEdit,
} from './image-edit';

class FakeImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  constructor(data: Uint8ClampedArray, width: number, height?: number) {
    this.data = data;
    this.width = width;
    this.height = height ?? data.length / 4 / width;
  }
}
(globalThis as unknown as { ImageData: typeof FakeImageData }).ImageData = FakeImageData;

function rgba(w: number, h: number, fill: [number, number, number, number]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return new ImageData(data, w, h);
}

describe('image-edit helpers', () => {
  beforeEach(() => {
    clearAllImageEdits();
  });

  it('tracks dirty image edits and remaps paths', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    setImageEdit('a.png', { bytes, mime: 'image/png' });
    expect(isImageEditDirty('a.png')).toBe(true);
    expect(getImageEdit('a.png')?.bytes).toEqual(bytes);
    remapImageEdit('a.png', 'b.png');
    expect(isImageEditDirty('a.png')).toBe(false);
    expect(getImageEdit('b.png')?.mime).toBe('image/png');
    clearImageEdit('b.png');
    expect(get(imageEditStore).size).toBe(0);
  });

  it('converts pixels to grayscale', () => {
    const src = rgba(1, 1, [255, 0, 0, 255]);
    const out = applyGrayscale(src);
    expect(out.data[0]).toBe(out.data[1]);
    expect(out.data[1]).toBe(out.data[2]);
    expect(out.data[0]).toBeGreaterThan(0);
    expect(out.data[3]).toBe(255);
    expect(src.data[1]).toBe(0);
  });

  it('makes matching colors transparent', () => {
    const src = rgba(2, 1, [10, 20, 30, 255]);
    src.data[4] = 200;
    src.data[5] = 10;
    src.data[6] = 10;
    src.data[7] = 255;
    const out = applyColorToAlpha(src, { r: 10, g: 20, b: 30 }, 5);
    expect(out.data[3]).toBe(0);
    expect(out.data[7]).toBe(255);
  });

  it('parses and formats hex colors', () => {
    expect(parseHexColor('#ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(parseHexColor('#0f0')).toEqual({ r: 0, g: 255, b: 0 });
    expect(rgbToHex({ r: 1, g: 2, b: 3 })).toBe('#010203');
  });
});
