import { describe, expect, it } from 'vitest';
import {
  downscaleSteps,
  fitWithin,
  prepareVisionImage,
  visionOutputMime,
  VisionImageTooLargeError,
} from './vision-resize';

describe('fitWithin', () => {
  it('leaves a frame that already fits', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1000, 1000)).toEqual({ width: 1000, height: 1000 });
  });

  it('fits the longer side to 1000 and keeps the aspect ratio', () => {
    expect(fitWithin(2000, 1000)).toEqual({ width: 1000, height: 500 });
    expect(fitWithin(1000, 2000)).toEqual({ width: 500, height: 1000 });
    expect(fitWithin(1920, 1080)).toEqual({ width: 1000, height: 563 });
  });
});

describe('downscaleSteps', () => {
  it('halves only while the next step would stay larger than the target', () => {
    expect(downscaleSteps(4000, 2000, 1000, 500)).toEqual([{ width: 2000, height: 1000 }]);
    expect(downscaleSteps(8000, 4000, 1000, 500)).toEqual([
      { width: 4000, height: 2000 },
      { width: 2000, height: 1000 },
    ]);
    expect(downscaleSteps(2000, 1000, 1000, 500)).toEqual([]);
  });
});

describe('visionOutputMime', () => {
  it('keeps jpeg and turns screenshots into png', () => {
    expect(visionOutputMime('image/jpeg')).toBe('image/jpeg');
    expect(visionOutputMime('image/jpg')).toBe('image/jpeg');
    expect(visionOutputMime('image/png')).toBe('image/png');
    expect(visionOutputMime('image/webp')).toBe('image/png');
    expect(visionOutputMime('image/gif')).toBe('image/png');
  });
});

describe('prepareVisionImage without canvas', () => {
  it('returns a small image unchanged', async () => {
    const bytes = new Uint8Array([1, 2, 3, 255]);
    await expect(prepareVisionImage(bytes, 'image/png')).resolves.toEqual({
      bytes,
      mime: 'image/png',
    });
  });

  it('rejects a payload over 4 MB when it cannot be resized', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024 + 1);
    await expect(prepareVisionImage(bytes, 'image/png')).rejects.toBeInstanceOf(VisionImageTooLargeError);
    await expect(prepareVisionImage(bytes, 'image/png')).rejects.toThrow('Изображение больше 4 МБ');
  });

  it('rejects a payload over 20 MB before trying to decode it', async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024 + 1);
    await expect(prepareVisionImage(bytes, 'image/jpeg')).rejects.toThrow('Изображение больше 20 МБ');
  });
});
