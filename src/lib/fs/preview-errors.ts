import { tr } from '../i18n';
import { parsePreviewFsPath } from './preview';

/** Must match the single line prepended by public/preview/sw.js. */
export const PREVIEW_HTML_LINE_SHIFT = 1;

export const PREVIEW_ERROR_SOURCE = 'icoder-preview-error';

export const PREVIEW_ERROR_MESSAGE_LIMIT = 500;

export const PREVIEW_ERROR_LIST_LIMIT = 100;

export type PreviewPageError = {
  kind: 'error' | 'unhandledrejection' | 'resource';
  message: string;
  /** Project-relative path when the URL belongs to this preview. */
  path: string;
  lineno: number;
  colno: number;
};

export type PreviewErrorEvent =
  | { type: 'reset' }
  | { type: 'error'; error: PreviewPageError };

/** Project path encoded in a `/preview/fs/s/…` URL, or `''`. */
export function projectPathFromPreviewUrl(filename: string): string {
  if (!filename) return '';
  try {
    const pathname = new URL(filename, 'https://preview.local').pathname;
    return parsePreviewFsPath(pathname)?.relPath ?? '';
  } catch {
    return '';
  }
}

function samePreviewDocument(filename: string, page: string): boolean {
  try {
    const fileUrl = new URL(filename, page);
    const pageUrl = new URL(page);
    return fileUrl.origin === pageUrl.origin && fileUrl.pathname === pageUrl.pathname;
  } catch {
    return false;
  }
}

function clipMessage(message: string): string {
  if (message.length <= PREVIEW_ERROR_MESSAGE_LIMIT) return message;
  return message.slice(0, PREVIEW_ERROR_MESSAGE_LIMIT);
}

/**
 * Turns a `postMessage` from the preview bridge into a panel row.
 * Line numbers in the HTML document itself drop the injected bridge line.
 */
export function previewErrorEventFromMessage(data: unknown): PreviewErrorEvent | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (record.source !== PREVIEW_ERROR_SOURCE) return null;
  if (record.kind === 'reset') return { type: 'reset' };
  if (record.kind !== 'error' && record.kind !== 'unhandledrejection' && record.kind !== 'resource') {
    return null;
  }

  const page = typeof record.page === 'string' ? record.page : '';
  const filename = typeof record.filename === 'string' ? record.filename : '';
  let lineno =
    typeof record.lineno === 'number' && Number.isFinite(record.lineno) ? Math.trunc(record.lineno) : 0;
  let colno =
    typeof record.colno === 'number' && Number.isFinite(record.colno) ? Math.trunc(record.colno) : 0;
  if (lineno < 0) lineno = 0;
  if (colno < 0) colno = 0;
  if (page && filename && samePreviewDocument(filename, page) && lineno > 0) {
    lineno = Math.max(0, lineno - PREVIEW_HTML_LINE_SHIFT);
  }

  const path = projectPathFromPreviewUrl(filename);
  const raw = typeof record.message === 'string' ? record.message.replace(/\s+$/g, '') : '';
  let message = clipMessage(raw);
  if (record.kind === 'resource') {
    message = path ? tr('editor.preview.resourceFailed', { path }) : message || tr('editor.preview.resourceFailedGeneric');
  } else if (!message) {
    message = tr('editor.error');
  }

  return {
    type: 'error',
    error: { kind: record.kind, message, path, lineno, colno },
  };
}

/** `path:line:col` for a row that points at a project file. */
export function previewErrorLabel(error: PreviewPageError): string {
  if (!error.path) return '';
  if (error.lineno > 0 && error.colno > 0) return `${error.path}:${error.lineno}:${error.colno}`;
  if (error.lineno > 0) return `${error.path}:${error.lineno}`;
  return error.path;
}
