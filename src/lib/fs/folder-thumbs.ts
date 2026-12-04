import type { ProjectFs } from './workspace';
import { isSvgPath, mimeForPath } from './preview';

/** Longest side of a generated thumbnail, in CSS pixels of the source image. */
const THUMB_PX = 256;
/** Larger files are not decoded for a preview: the card shows the file icon instead. */
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
/** Parallel reads and decodes. Keeps a folder with many images from freezing the tab. */
const CONCURRENCY = 4;

export type ThumbnailLoader = {
  /** Object URL of a preview, or null when no preview can be built (format, size, decode error). */
  request(path: string): Promise<string | null>;
  /** Revokes every object URL. Later requests resolve to null. */
  dispose(): void;
};

export function createThumbnailLoader(fs: ProjectFs): ThumbnailLoader {
  const urls = new Map<string, string>();
  const inFlight = new Map<string, Promise<string | null>>();
  const waiting: Array<() => void> = [];
  let active = 0;
  let disposed = false;

  function acquire(): Promise<void> {
    if (active < CONCURRENCY) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      waiting.push(() => {
        active++;
        resolve();
      });
    });
  }

  function release(): void {
    active--;
    waiting.shift()?.();
  }

  async function build(path: string): Promise<string | null> {
    if (!fs.readBytes) return null;
    if (fs.fileSize) {
      const size = await fs.fileSize(path).catch(() => 0);
      if (size > MAX_SOURCE_BYTES) return null;
    }
    const bytes = await fs.readBytes(path);
    if (disposed) return null;
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    const blob = new Blob([copy], { type: mimeForPath(path) });
    if (isSvgPath(path)) return URL.createObjectURL(blob);
    return URL.createObjectURL(await scaleDown(blob));
  }

  function request(path: string): Promise<string | null> {
    if (disposed) return Promise.resolve(null);
    const cached = urls.get(path);
    if (cached) return Promise.resolve(cached);
    const pending = inFlight.get(path);
    if (pending) return pending;
    const job = (async (): Promise<string | null> => {
      await acquire();
      try {
        if (disposed) return null;
        const url = await build(path);
        if (!url) return null;
        if (disposed) {
          URL.revokeObjectURL(url);
          return null;
        }
        urls.set(path, url);
        return url;
      } catch {
        return null;
      } finally {
        inFlight.delete(path);
        release();
      }
    })();
    inFlight.set(path, job);
    return job;
  }

  function dispose(): void {
    disposed = true;
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    while (waiting.length) waiting.shift()?.();
  }

  return { request, dispose };
}

/** Decodes an image and re-encodes it at most THUMB_PX on the long side. */
async function scaleDown(blob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new Error('Пустое изображение');
    const scale = Math.min(1, THUMB_PX / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas недоступен');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error('Не удалось закодировать миниатюру'))),
        'image/webp',
        0.85,
      );
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const inViewCallbacks = new Map<Element, () => void>();
let inViewObserver: IntersectionObserver | null = null;

/**
 * Calls `cb` once, when `node` gets close to the viewport (clipping by scroll containers is
 * taken into account). Returns a function that cancels the wait.
 */
export function whenInView(node: Element, cb: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    cb();
    return () => {};
  }
  if (!inViewObserver) {
    inViewObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const fn = inViewCallbacks.get(entry.target);
          inViewCallbacks.delete(entry.target);
          inViewObserver?.unobserve(entry.target);
          fn?.();
        }
      },
      { rootMargin: '200px' },
    );
  }
  inViewCallbacks.set(node, cb);
  inViewObserver.observe(node);
  return () => {
    inViewCallbacks.delete(node);
    inViewObserver?.unobserve(node);
  };
}
