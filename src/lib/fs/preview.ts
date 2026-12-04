import { writable } from 'svelte/store';
import { tr } from '../i18n';
import { WorkspaceFs } from './workspace';
import { IdbWorkspaceFs } from '../cloud/idbFs';
import { isDesktop } from '../platform/detect';
import type { EditorPaneId } from '../types';
import type { AnyWorkspaceFs } from './store';

export type MediaViewerKind = 'image' | 'pdf' | 'video' | 'audio';

export type ExternalPreviewKind = 'html' | MediaViewerKind;

const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'avif',
  'ico',
  'svg',
]);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']);
const HTML_EXTS = new Set(['html', 'htm']);

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  html: 'text/html',
  htm: 'text/html',
};

const PREVIEW_FS_PREFIX = '/preview/fs/s/';

/** Keep in sync with the BroadcastChannel name in public/preview/sw.js. */
export const PREVIEW_FS_CHANNEL = 'icoder-preview-fs';

export type PreviewByteRange =
  | { kind: 'full' }
  | { kind: 'slice'; start: number; end: number }
  | { kind: 'unsatisfiable' };

/** `bytes=start-end` from preview/sw.js. Other Range forms are served as the whole file. */
export function parsePreviewByteRange(size: number, header: string | null): PreviewByteRange {
  if (!header) return { kind: 'full' };
  const match = /^bytes=(\d+)-(\d*)$/.exec(header);
  if (!match) return { kind: 'full' };
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || start > end) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'slice', start, end: Math.min(end, size - 1) };
}

export type PreviewSource =
  | { kind: 'fsa'; root: FileSystemDirectoryHandle }
  | { kind: 'idb'; fs: IdbWorkspaceFs };

const previewSources = new Map<string, PreviewSource>();
let previewChannel: BroadcastChannel | null = null;

export type PreviewByteSlice =
  | { kind: 'head'; status: 200; size: number }
  | { kind: 'unsatisfiable'; status: 416; size: number; contentRange: string }
  | { kind: 'slice'; status: 206; size: number; contentRange: string; body: ArrayBuffer }
  | { kind: 'full'; status: 200; size: number; body: ArrayBuffer };

export function slicePreviewBytes(
  bytes: Uint8Array,
  rangeHeader: string | null,
  method?: string,
): PreviewByteSlice {
  const size = bytes.byteLength;
  if (method === 'HEAD') {
    return { kind: 'head', status: 200, size };
  }
  const parsed = parsePreviewByteRange(size, rangeHeader);
  if (parsed.kind === 'unsatisfiable') {
    return {
      kind: 'unsatisfiable',
      status: 416,
      size,
      contentRange: `bytes */${size}`,
    };
  }
  if (parsed.kind === 'slice') {
    const slice = bytes.subarray(parsed.start, parsed.end + 1);
    const body = slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer;
    return {
      kind: 'slice',
      status: 206,
      size,
      contentRange: `bytes ${parsed.start}-${parsed.end}/${size}`,
      body,
    };
  }
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return {
    kind: 'full',
    status: 200,
    size,
    body,
  };
}

function ensurePreviewChannel(): void {
  if (previewChannel || typeof BroadcastChannel === 'undefined') return;
  previewChannel = new BroadcastChannel(PREVIEW_FS_CHANNEL);
  previewChannel.onmessage = (event: MessageEvent) => {
    const data = event.data as PreviewReadRequest | null;
    if (!data || data.type !== 'read' || typeof data.id !== 'string' || typeof data.sessionId !== 'string') return;
    if (!Array.isArray(data.parts)) return;
    void answerPreviewRead(data);
  };
}

function rememberPreviewSource(sessionId: string, source: PreviewSource): void {
  ensurePreviewChannel();
  previewSources.set(sessionId, source);
}

let previewWorkerRegistration: Promise<ServiceWorkerRegistration> | null = null;

/** Register the /preview/fs/ service worker from the IDE page so preview URLs are intercepted. */
function ensurePreviewServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!previewWorkerRegistration) {
    previewWorkerRegistration = registerPreviewServiceWorker().catch((error) => {
      previewWorkerRegistration = null;
      throw error;
    });
  }
  return previewWorkerRegistration;
}

async function registerPreviewServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error(tr('editor.preview.chromium'));
  }
  const registration = await navigator.serviceWorker.register('/preview/sw.js', {
    scope: '/preview/fs/',
    updateViaCache: 'none',
  });
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error(tr('editor.preview.swMissing'));
  if (worker.state === 'activated') return registration;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      worker.removeEventListener('statechange', onStateChange);
      reject(new Error(tr('editor.preview.swSilent')));
    }, 10_000);
    function onStateChange(): void {
      if (worker.state === 'activated') {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        resolve();
      } else if (worker.state === 'redundant') {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        reject(new Error(tr('editor.preview.swRejected')));
      }
    }
    worker.addEventListener('statechange', onStateChange);
  });
  return registration;
}

/** Pass the directory handle to the worker for the FSA fallback path. Best effort: BroadcastChannel stays primary. */
function postLaunchToWorker(registration: ServiceWorkerRegistration, sessionId: string, source: PreviewSource): void {
  if (source.kind !== 'fsa') return;
  try {
    registration.active?.postMessage({ type: 'launch', sessionId, rootHandle: source.root });
  } catch {
    /* fallback to the IDE BroadcastChannel reader */
  }
}

type PreviewReadRequest = {
  type: 'read';
  id: string;
  sessionId: string;
  parts: unknown[];
  range: unknown;
  method: unknown;
};

function previewParts(parts: unknown[]): string[] | null {
  const decoded: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string' || !part || part === '.' || part === '..' || part.includes('/') || part.includes('\\')) {
      return null;
    }
    decoded.push(part);
  }
  return decoded.length ? decoded : null;
}

async function answerPreviewRead(data: PreviewReadRequest): Promise<void> {
  const source = previewSources.get(data.sessionId);
  if (!source || !previewChannel) return;
  const parts = previewParts(data.parts);
  if (!parts) {
    previewChannel.postMessage({ type: 'read-result', id: data.id, ok: false, status: 404 });
    return;
  }
  try {
    if (source.kind === 'fsa') {
      let dir: FileSystemDirectoryHandle = source.root;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      const file = await (await dir.getFileHandle(parts[parts.length - 1])).getFile();
      const rangeHeader = typeof data.range === 'string' ? data.range : null;
      if (data.method === 'HEAD') {
        previewChannel.postMessage({ type: 'read-result', id: data.id, ok: true, status: 200, size: file.size });
        return;
      }
      const parsed = parsePreviewByteRange(file.size, rangeHeader);
      if (parsed.kind === 'unsatisfiable') {
        previewChannel.postMessage({
          type: 'read-result',
          id: data.id,
          ok: true,
          status: 416,
          size: file.size,
          contentRange: `bytes */${file.size}`,
        });
        return;
      }
      if (parsed.kind === 'slice') {
        const body = await file.slice(parsed.start, parsed.end + 1).arrayBuffer();
        previewChannel.postMessage({
          type: 'read-result',
          id: data.id,
          ok: true,
          status: 206,
          size: file.size,
          contentRange: `bytes ${parsed.start}-${parsed.end}/${file.size}`,
          body,
        });
        return;
      }
      previewChannel.postMessage({
        type: 'read-result',
        id: data.id,
        ok: true,
        status: 200,
        size: file.size,
        body: await file.arrayBuffer(),
      });
      return;
    }

    const relPath = parts.join('/');
    const bytes = source.fs.readBytes
      ? await source.fs.readBytes(relPath)
      : new TextEncoder().encode(await source.fs.readFile(relPath));
    const rangeHeader = typeof data.range === 'string' ? data.range : null;
    const method = typeof data.method === 'string' ? data.method : undefined;
    const sliced = slicePreviewBytes(bytes, rangeHeader, method);
    if (sliced.kind === 'head') {
      previewChannel.postMessage({
        type: 'read-result',
        id: data.id,
        ok: true,
        status: 200,
        size: sliced.size,
      });
      return;
    }
    if (sliced.kind === 'unsatisfiable') {
      previewChannel.postMessage({
        type: 'read-result',
        id: data.id,
        ok: true,
        status: 416,
        size: sliced.size,
        contentRange: sliced.contentRange,
      });
      return;
    }
    if (sliced.kind === 'slice') {
      previewChannel.postMessage({
        type: 'read-result',
        id: data.id,
        ok: true,
        status: 206,
        size: sliced.size,
        contentRange: sliced.contentRange,
        body: sliced.body,
      });
      return;
    }
    previewChannel.postMessage({
      type: 'read-result',
      id: data.id,
      ok: true,
      status: 200,
      size: sliced.size,
      body: sliced.body,
    });
  } catch {
    previewChannel.postMessage({ type: 'read-result', id: data.id, ok: false, status: 404 });
  }
}

export function fileExt(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function mediaViewerKind(path: string): MediaViewerKind | null {
  const ext = fileExt(path);
  if (ext === 'pdf') return 'pdf';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return null;
}

export function externalPreviewKind(path: string): ExternalPreviewKind | null {
  if (HTML_EXTS.has(fileExt(path))) return 'html';
  return mediaViewerKind(path);
}

export function isSvgPath(path: string): boolean {
  return fileExt(path) === 'svg';
}

/** Растровые картинки (без svg): для них строится миниатюра через декодирование. */
export function isRasterImagePath(path: string): boolean {
  const ext = fileExt(path);
  return IMAGE_EXTS.has(ext) && ext !== 'svg';
}

/** Binary media opens only as a viewer tab. SVG stays a text file until preview is chosen. */
export function isBinaryMediaPath(path: string): boolean {
  return mediaViewerKind(path) != null && !isSvgPath(path);
}

export function mimeForPath(path: string): string {
  return MIME[fileExt(path)] ?? 'application/octet-stream';
}

export function blobForPreview(file: Blob, path: string): Blob {
  const type = file.type;
  if (type && type !== 'application/octet-stream') return file;
  return new Blob([file], { type: mimeForPath(path) });
}

export function previewFsUrl(sessionId: string, relPath: string): string {
  const segs = relPath.split('/').filter(Boolean);
  if (!sessionId || segs.some((seg) => seg === '.' || seg === '..')) {
    throw new Error(tr('editor.preview.badPath'));
  }
  return `${PREVIEW_FS_PREFIX}${encodeURIComponent(sessionId)}/${segs.map((seg) => encodeURIComponent(seg)).join('/')}`;
}

/** Inverse of previewFsUrl. Rejects `..` and broken escapes. Keep in sync with preview/sw.js. */
export function parsePreviewFsPath(pathname: string): { sessionId: string; relPath: string } | null {
  if (!pathname.startsWith(PREVIEW_FS_PREFIX)) return null;
  const rest = pathname.slice(PREVIEW_FS_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  let sessionId: string;
  try {
    sessionId = decodeURIComponent(rest.slice(0, slash));
  } catch {
    return null;
  }
  if (!sessionId) return null;
  const decoded: string[] = [];
  for (const part of rest.slice(slash + 1).split('/')) {
    if (!part) continue;
    let seg: string;
    try {
      seg = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')) return null;
    decoded.push(seg);
  }
  if (!decoded.length) return null;
  return { sessionId, relPath: decoded.join('/') };
}

/** Absolute OS path. Rejects empty paths and `..`. */
export function joinAbsPath(root: string, relPath: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  const parts = relPath.split(/[/\\]/).filter((seg) => seg && seg !== '.');
  if (!root.trim() || !parts.length || parts.some((seg) => seg === '..')) {
    throw new Error(tr('editor.preview.badPath'));
  }
  return `${root.replace(/[\\/]+$/, '')}${sep}${parts.join(sep)}`;
}

/** Project root on disk, when the open workspace is a local folder. */
export function workspaceRootOf(fs: { rootPath?: string } | null | undefined): string | null {
  const root = fs && typeof fs.rootPath === 'string' ? fs.rootPath.trim() : '';
  return root || null;
}

/** Absolute OS path of a project-relative path. An empty relative path is the project root. */
export function toAbsolutePath(root: string, relPath: string): string {
  const rel = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel || rel === '.') {
    const base = root.replace(/[\\/]+$/, '');
    if (!base.trim()) throw new Error(tr('editor.preview.badPath'));
    return base;
  }
  return joinAbsPath(root, rel);
}

/** `file://` URL for an absolute OS path. Encodes spaces and keeps the drive colon. */
export function fileUrlForPath(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  const encoded = withSlash
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ':'))
    .join('/');
  return `file://${encoded}`;
}

function isProjectWorkspace(
  value: AnyWorkspaceFs | FileSystemDirectoryHandle,
): value is AnyWorkspaceFs {
  return (
    typeof value === 'object' &&
    value !== null &&
    'backend' in value &&
    (value.backend === 'native' || value.backend === 'fsa' || value.backend === 'idb')
  );
}

function previewSourceOf(workspaceOrRoot: AnyWorkspaceFs | FileSystemDirectoryHandle): PreviewSource {
  if (workspaceOrRoot instanceof WorkspaceFs) {
    return { kind: 'fsa', root: workspaceOrRoot.root };
  }
  if (workspaceOrRoot instanceof IdbWorkspaceFs) {
    return { kind: 'idb', fs: workspaceOrRoot };
  }
  if (
    workspaceOrRoot &&
    typeof (workspaceOrRoot as FileSystemDirectoryHandle).getDirectoryHandle === 'function'
  ) {
    return { kind: 'fsa', root: workspaceOrRoot as FileSystemDirectoryHandle };
  }
  throw new Error(tr('editor.preview.unsupportedFs'));
}

export type HtmlPreviewSession = {
  sessionId: string;
  url: string;
  release: () => void;
};

/** Register a preview session and its file URL. The caller embeds `url` in an iframe. */
export async function beginHtmlPreview(
  workspaceOrRoot: AnyWorkspaceFs | FileSystemDirectoryHandle,
  relPath: string,
): Promise<HtmlPreviewSession> {
  const source = previewSourceOf(workspaceOrRoot);
  const sessionId = crypto.randomUUID();
  rememberPreviewSource(sessionId, source);
  try {
    const registration = await ensurePreviewServiceWorker();
    postLaunchToWorker(registration, sessionId, source);
  } catch (error) {
    previewSources.delete(sessionId);
    throw error instanceof Error ? error : new Error(tr('editor.preview.openFailed'));
  }
  let released = false;
  return {
    sessionId,
    url: previewFsUrl(sessionId, relPath),
    release() {
      if (released) return;
      released = true;
      previewSources.delete(sessionId);
    },
  };
}

export type HtmlPreviewRequest = {
  pane: EditorPaneId;
  path: string;
  n: number;
};

/** One-shot: the named editor pane should show `path` as an in-tab HTML preview. */
export const htmlPreviewRequest = writable<HtmlPreviewRequest | null>(null);

let htmlPreviewTicket = 0;

export function requestHtmlPreview(pane: EditorPaneId, path: string): void {
  htmlPreviewTicket += 1;
  htmlPreviewRequest.set({ pane, path, n: htmlPreviewTicket });
}

export async function openHtmlPreview(
  workspaceOrRoot: AnyWorkspaceFs | FileSystemDirectoryHandle,
  relPath: string,
): Promise<void> {
  if (isDesktop() && isProjectWorkspace(workspaceOrRoot)) {
    const { openDesktopPreview } = await import('./preview-desktop');
    await openDesktopPreview(workspaceOrRoot, relPath);
    return;
  }
  const source = previewSourceOf(workspaceOrRoot);
  const sessionId = crypto.randomUUID();
  rememberPreviewSource(sessionId, source);

  // Open synchronously in the click handler so popup blockers let it through.
  // The shell shows a loading state until we navigate it to the file URL below.
  const url = previewFsUrl(sessionId, relPath);
  const popup = window.open('/preview/', '_blank');
  if (!popup) {
    previewSources.delete(sessionId);
    throw new Error(tr('editor.preview.popupBlocked'));
  }
  try {
    const registration = await ensurePreviewServiceWorker();
    postLaunchToWorker(registration, sessionId, source);
    if (popup.closed) {
      previewSources.delete(sessionId);
      return;
    }
    popup.location.replace(url);
  } catch (error) {
    previewSources.delete(sessionId);
    try {
      if (!popup.closed) popup.close();
    } catch {
      /* already closed */
    }
    throw error instanceof Error ? error : new Error(tr('editor.preview.openFailed'));
  }
}
