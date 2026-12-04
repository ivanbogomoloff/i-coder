export const MAX_VISION_SIDE = 1000;
export const MAX_VISION_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_VISION_RESULT_BYTES = 4 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

export class VisionImageTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VisionImageTooLargeError';
  }
}

/** Fit the longer side into `maxSide`, keeping the aspect ratio. */
export function fitWithin(
  width: number,
  height: number,
  maxSide = MAX_VISION_SIDE,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w <= maxSide && h <= maxSide) return { width: w, height: h };
  if (w >= h) {
    return { width: maxSide, height: Math.max(1, Math.round((h * maxSide) / w)) };
  }
  return { width: Math.max(1, Math.round((w * maxSide) / h)), height: maxSide };
}

/**
 * Half-size steps while the next half would still be larger than the target.
 * The last step to the exact target is drawn separately.
 */
export function downscaleSteps(
  width: number,
  height: number,
  targetWidth: number,
  targetHeight: number,
): { width: number; height: number }[] {
  const steps: { width: number; height: number }[] = [];
  let w = width;
  let h = height;
  while (w / 2 > targetWidth && h / 2 > targetHeight) {
    w = Math.max(1, Math.round(w / 2));
    h = Math.max(1, Math.round(h / 2));
    steps.push({ width: w, height: h });
  }
  return steps;
}

export function visionOutputMime(sourceMime: string): string {
  const mime = sourceMime === 'image/jpg' ? 'image/jpeg' : sourceMime;
  return mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
}

type DecodedImage = {
  width: number;
  height: number;
  source: CanvasImageSource;
  close: () => void;
};

function canResize(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function blobFromBytes(bytes: Uint8Array, mime: string): Blob {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Blob([copy], { type: mime });
}

async function decodeImage(bytes: Uint8Array, mime: string): Promise<DecodedImage> {
  const blob = blobFromBytes(bytes, mime);
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    if (!bitmap.width || !bitmap.height) {
      bitmap.close();
      throw new Error('decode');
    }
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode'));
      el.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('decode');
    return { width: img.naturalWidth, height: img.naturalHeight, source: img, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function drawImage(
  source: CanvasImageSource,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('blob'));
      },
      mime,
      mime === 'image/jpeg' ? JPEG_QUALITY : undefined,
    );
  });
}

async function resizeDecoded(image: DecodedImage, mime: string): Promise<Blob> {
  const target = fitWithin(image.width, image.height);
  let current = image.source;
  let width = image.width;
  let height = image.height;
  if (Math.min(target.width / width, target.height / height) < 0.5) {
    for (const step of downscaleSteps(width, height, target.width, target.height)) {
      current = drawImage(current, step.width, step.height);
      width = step.width;
      height = step.height;
    }
  }
  const finalCanvas =
    width === target.width && height === target.height && current instanceof HTMLCanvasElement
      ? current
      : drawImage(current, target.width, target.height);
  return canvasToBlob(finalCanvas, mime);
}

function unchanged(bytes: Uint8Array, mime: string): { bytes: Uint8Array; mime: string } {
  if (bytes.byteLength > MAX_VISION_RESULT_BYTES) {
    throw new VisionImageTooLargeError('Изображение больше 4 МБ');
  }
  return { bytes, mime: mime === 'image/jpg' ? 'image/jpeg' : mime };
}

/** Shrink an image whose longer side exceeds 1000 px. Smaller images stay as they are. */
export async function prepareVisionImage(
  bytes: Uint8Array,
  mime: string,
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (bytes.byteLength > MAX_VISION_SOURCE_BYTES) {
    throw new VisionImageTooLargeError('Изображение больше 20 МБ');
  }
  if (!canResize()) return unchanged(bytes, mime);

  let decoded: DecodedImage;
  try {
    decoded = await decodeImage(bytes, mime);
  } catch {
    return unchanged(bytes, mime);
  }
  try {
    if (decoded.width <= MAX_VISION_SIDE && decoded.height <= MAX_VISION_SIDE) {
      return unchanged(bytes, mime);
    }
    const outMime = visionOutputMime(mime);
    const blob = await resizeDecoded(decoded, outMime);
    if (blob.size > MAX_VISION_RESULT_BYTES) {
      throw new VisionImageTooLargeError('Изображение больше 4 МБ');
    }
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || outMime };
  } finally {
    decoded.close();
  }
}
