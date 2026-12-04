import { get, writable } from 'svelte/store';
import { tr } from '../i18n';

export type Rgb = { r: number; g: number; b: number };

export type ImageEditEntry = {
  bytes: Uint8Array;
  mime: string;
};

/** Unsaved raster edits for open image tabs. */
export const imageEditStore = writable<Map<string, ImageEditEntry>>(new Map());

const DEFAULT_COLOR_TOLERANCE = 28;

export function isImageEditDirty(path: string | null | undefined): boolean {
  return !!path && get(imageEditStore).has(path);
}

export function getImageEdit(path: string): ImageEditEntry | null {
  return get(imageEditStore).get(path) ?? null;
}

export function setImageEdit(path: string, entry: ImageEditEntry) {
  imageEditStore.update((cur) => {
    const next = new Map(cur);
    next.set(path, entry);
    return next;
  });
}

export function clearImageEdit(path: string) {
  imageEditStore.update((cur) => {
    if (!cur.has(path)) return cur;
    const next = new Map(cur);
    next.delete(path);
    return next;
  });
}

export function clearAllImageEdits() {
  imageEditStore.set(new Map());
}

export function remapImageEdit(from: string, to: string) {
  imageEditStore.update((cur) => {
    const entry = cur.get(from);
    if (!entry) return cur;
    const next = new Map(cur);
    next.delete(from);
    next.set(to, entry);
    return next;
  });
}

/** In-place grayscale via Rec. 601 luminance. */
export function applyGrayscale(data: ImageData): ImageData {
  const out = new ImageData(new Uint8ClampedArray(data.data), data.width, data.height);
  const px = out.data;
  for (let i = 0; i < px.length; i += 4) {
    const y = (px[i]! * 0.299 + px[i + 1]! * 0.587 + px[i + 2]! * 0.114) | 0;
    px[i] = y;
    px[i + 1] = y;
    px[i + 2] = y;
  }
  return out;
}

/** Make pixels near `color` transparent (alpha = 0). */
export function applyColorToAlpha(
  data: ImageData,
  color: Rgb,
  tolerance = DEFAULT_COLOR_TOLERANCE,
): ImageData {
  const out = new ImageData(new Uint8ClampedArray(data.data), data.width, data.height);
  const px = out.data;
  const tol2 = tolerance * tolerance;
  for (let i = 0; i < px.length; i += 4) {
    const dr = px[i]! - color.r;
    const dg = px[i + 1]! - color.g;
    const db = px[i + 2]! - color.b;
    if (dr * dr + dg * dg + db * db <= tol2) px[i + 3] = 0;
  }
  return out;
}

export function parseHexColor(hex: string): Rgb {
  const raw = hex.trim().replace(/^#/, '');
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw;
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n) || full.length !== 6) return { r: 255, g: 0, b: 0 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex(color: Rgb): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `#${h(color.r)}${h(color.g)}${h(color.b)}`;
}

/** Draw a line with an arrowhead from (x0,y0) to (x1,y1). */
export function strokeArrow(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  lineWidth = 3,
) {
  const lw = Math.max(1, lineWidth);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  // Head scales with stroke so thick arrows stay recognizable.
  const headLen = Math.min(len * 0.4, Math.max(lw * 3.2, 12));
  const headHalf = Math.max(lw * 1.7, headLen * 0.4);
  const ux = dx / len;
  const uy = dy / len;
  const bx = x1 - ux * headLen;
  const by = y1 - uy * headLen;
  const px = -uy;
  const py = ux;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  // Stop slightly inside the head so the tip stays sharp.
  ctx.lineTo(bx + ux * lw * 0.35, by + uy * lw * 0.35);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(bx + px * headHalf, by + py * headHalf);
  ctx.lineTo(bx - px * headHalf, by - py * headHalf);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function strokeRectOutline(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  lineWidth = 3,
) {
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
  ctx.restore();
}

export function fillSolidRect(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
) {
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  if (w < 1 || h < 1) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

export function normalizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  maxW: number,
  maxH: number,
): { x: number; y: number; w: number; h: number } | null {
  const x = Math.max(0, Math.min(x0, x1));
  const y = Math.max(0, Math.min(y0, y1));
  const right = Math.min(maxW, Math.max(x0, x1));
  const bottom = Math.min(maxH, Math.max(y0, y1));
  const w = Math.floor(right) - Math.floor(x);
  const h = Math.floor(bottom) - Math.floor(y);
  if (w < 1 || h < 1) return null;
  return { x: Math.floor(x), y: Math.floor(y), w, h };
}

/** Encode canvas to bytes. JPEG composites onto white so alpha is not lost silently. */
export function canvasToBytes(canvas: HTMLCanvasElement, mime: string): Promise<Uint8Array> {
  const type = mime === 'image/jpeg' || mime === 'image/jpg' ? 'image/jpeg' : mime || 'image/png';
  const quality = type === 'image/jpeg' ? 0.92 : undefined;

  let source: HTMLCanvasElement = canvas;
  if (type === 'image/jpeg') {
    const flat = document.createElement('canvas');
    flat.width = canvas.width;
    flat.height = canvas.height;
    const ctx = flat.getContext('2d');
    if (!ctx) return Promise.reject(new Error('canvas'));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(canvas, 0, 0);
    source = flat;
  }

  return new Promise((resolve, reject) => {
    source.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(tr('lib.fs.imageEncodeFailed')));
          return;
        }
        void blob.arrayBuffer().then(
          (buf) => resolve(new Uint8Array(buf)),
          reject,
        );
      },
      type === 'image/jpg' ? 'image/jpeg' : type,
      quality,
    );
  });
}
