import { get, writable } from 'svelte/store';
import { tr } from '../i18n';

/** Synthetic unsaved tabs from the system clipboard. Basename is the tab label. */
export const PASTE_TAB_PREFIX = '__paste__/';

export type PasteMedia = {
  bytes: Uint8Array;
  mime: string;
};

export type ClipboardPaste =
  | { kind: 'image'; file: File; mime: string }
  | { kind: 'text'; text: string };

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
};

/** In-memory bytes for unsaved paste image tabs. Keyed by paste tab path. */
export const pasteMediaStore = writable<Map<string, PasteMedia>>(new Map());

let imageSeq = 0;
let textSeq = 0;

/** Folder the paste was requested from. Used as the save-dialog prefix. */
const pasteSaveDirs = new Map<string, string>();

export function isPasteTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PASTE_TAB_PREFIX);
}

export function pasteTabBaseName(path: string): string {
  return path.slice(PASTE_TAB_PREFIX.length);
}

export function setPasteSaveDir(path: string, dir: string) {
  const clean = dir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean) {
    pasteSaveDirs.delete(path);
    return;
  }
  pasteSaveDirs.set(path, clean);
}

/** Basename, or `folder/basename` when the paste was opened on a tree folder. */
export function pasteSaveDefaultName(path: string): string {
  const base = pasteTabBaseName(path) || 'file.txt';
  const dir = pasteSaveDirs.get(path);
  return dir ? `${dir}/${base}` : base;
}

export function extForImageMime(mime: string): string {
  const normalized = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  return IMAGE_MIME_EXT[normalized] ?? 'png';
}

export function nextPasteImagePath(mime: string): string {
  imageSeq += 1;
  const ext = extForImageMime(mime);
  return `${PASTE_TAB_PREFIX}screenshot-${imageSeq}.${ext}`;
}

export function nextPasteTextPath(ext: string): string {
  textSeq += 1;
  const clean = (ext || 'txt').replace(/^\./, '').toLowerCase() || 'txt';
  return `${PASTE_TAB_PREFIX}untitled-${textSeq}.${clean}`;
}

/** Reset counters (tests). */
export function resetPasteTabCounters() {
  imageSeq = 0;
  textSeq = 0;
}

export function setPasteMedia(path: string, media: PasteMedia) {
  pasteMediaStore.update((cur) => {
    const next = new Map(cur);
    next.set(path, media);
    return next;
  });
}

export function getPasteMedia(path: string): PasteMedia | null {
  return get(pasteMediaStore).get(path) ?? null;
}

export function clearPasteMedia(path: string) {
  pasteSaveDirs.delete(path);
  pasteMediaStore.update((cur) => {
    if (!cur.has(path)) return cur;
    const next = new Map(cur);
    next.delete(path);
    return next;
  });
}

export function clearAllPasteMedia() {
  pasteSaveDirs.clear();
  pasteMediaStore.set(new Map());
}

export function remapPasteMedia(from: string, to: string) {
  const dir = pasteSaveDirs.get(from);
  if (dir) {
    pasteSaveDirs.delete(from);
    if (isPasteTab(to)) pasteSaveDirs.set(to, dir);
  }
  pasteMediaStore.update((cur) => {
    const media = cur.get(from);
    if (!media) return cur;
    const next = new Map(cur);
    next.delete(from);
    if (isPasteTab(to)) next.set(to, media);
    return next;
  });
}

export function isPasteMediaPath(path: string | null | undefined): boolean {
  return !!path && get(pasteMediaStore).has(path);
}

/**
 * Build a project-relative path from the Save As dialog.
 * `rawName` may include folders (`test/images/a.png`). Leading slashes are stripped;
 * `..` is rejected. Basename must not be empty or extension-only (`.png`).
 */
export function resolveSaveAsPath(parentDir: string, rawName: string): string {
  const trimmed = rawName.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = trimmed.split('/').filter((seg) => seg && seg !== '.');
  if (!segments.length) throw new Error(tr('lib.fs.enterName'));
  if (segments.some((seg) => seg === '..')) throw new Error(tr('lib.fs.pathNoDotDot'));
  const base = segments[segments.length - 1]!;
  if (!base.trim() || /^\.[^.]+$/.test(base)) throw new Error(tr('lib.fs.enterName'));
  const rel = segments.join('/');
  const parent = parentDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return parent ? `${parent}/${rel}` : rel;
}

/**
 * Prefer a clipboard image file; otherwise plain text.
 * Empty text is ignored.
 */
export function parseClipboardData(data: DataTransfer | null | undefined): ClipboardPaste | null {
  if (!data) return null;

  for (const item of data.items) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const mime = file.type || item.type || 'image/png';
    return { kind: 'image', file, mime };
  }

  const text = data.getData('text/plain');
  if (text.length > 0) return { kind: 'text', text };
  return null;
}
