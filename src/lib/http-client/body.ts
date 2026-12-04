import { getWorkspace } from '../fs/store';
import { tr } from '../i18n';
import { resolveProjectPath } from './paths';
import { MAX_BODY_FILE_BYTES, type MultipartPart, type ResolvedRequest } from './types';

export type PreparedBody = {
  body: BodyInit | null;
  /** Headers to set/override (e.g. multipart Content-Type with boundary). */
  headerOverrides: Record<string, string>;
  /** For curl export hints. */
  kind: 'empty' | 'text' | 'file' | 'multipart';
};

function asBody(bytes: Uint8Array): BodyInit {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

async function readProjectBytes(httpFilePath: string, ref: string): Promise<Uint8Array> {
  const rel = resolveProjectPath(httpFilePath, ref);
  if (!rel) throw new Error(tr('modules.http.pathOutside', { path: ref }));
  const ws = getWorkspace();
  if (!ws) throw new Error(tr('modules.common.projectNotOpen'));
  if (!(await ws.exists(rel))) throw new Error(tr('modules.http.fileNotFound', { path: rel }));
  if (ws.readBytes) {
    const bytes = await ws.readBytes(rel);
    if (bytes.byteLength > MAX_BODY_FILE_BYTES) {
      throw new Error(tr('modules.http.fileTooBig', { max: MAX_BODY_FILE_BYTES, path: rel }));
    }
    return bytes;
  }
  const text = await ws.readFile(rel);
  const enc = new TextEncoder().encode(text);
  if (enc.byteLength > MAX_BODY_FILE_BYTES) {
    throw new Error(tr('modules.http.fileTooBig', { max: MAX_BODY_FILE_BYTES, path: rel }));
  }
  return enc;
}

async function readProjectText(httpFilePath: string, ref: string): Promise<string> {
  const bytes = await readProjectBytes(httpFilePath, ref);
  return new TextDecoder().decode(bytes);
}

function randomBoundary(): string {
  return `----icoderBoundary${crypto.randomUUID().replace(/-/g, '')}`;
}

function headerContentType(headers: { name: string; value: string }[]): string | null {
  const h = headers.find((x) => x.name.toLowerCase() === 'content-type');
  return h?.value ?? null;
}

function setOrReplaceHeader(
  headers: { name: string; value: string }[],
  name: string,
  value: string,
): { name: string; value: string }[] {
  const lower = name.toLowerCase();
  const next = headers.filter((h) => h.name.toLowerCase() !== lower);
  next.push({ name, value });
  return next;
}

async function buildFromShortParts(
  httpFilePath: string,
  parts: MultipartPart[],
  headers: { name: string; value: string }[],
): Promise<{ body: Uint8Array; headers: { name: string; value: string }[] }> {
  const existing = headerContentType(headers);
  let boundary = randomBoundary();
  const m = existing?.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (m) boundary = m[1] || m[2];

  const chunks: Uint8Array[] = [];
  const enc = new TextEncoder();
  const push = (s: string) => chunks.push(enc.encode(s));

  for (const part of parts) {
    push(`--${boundary}\r\n`);
    if (part.kind === 'text') {
      push(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n`);
      push(part.value);
      push(`\r\n`);
    } else {
      const fileName = part.fileName || part.path.split(/[/\\]/).pop() || 'file';
      const bytes = await readProjectBytes(httpFilePath, part.path);
      const ct = part.contentType || 'application/octet-stream';
      push(
        `Content-Disposition: form-data; name="${part.name}"; filename="${fileName}"\r\n` +
          `Content-Type: ${ct}\r\n\r\n`,
      );
      chunks.push(bytes);
      push(`\r\n`);
    }
  }
  push(`--${boundary}--\r\n`);

  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }

  const nextHeaders = setOrReplaceHeader(headers, 'Content-Type', `multipart/form-data; boundary=${boundary}`);
  return { body: out, headers: nextHeaders };
}

const RAW_FILE_LINE = /^<\s+(\S+)\s*$/;

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Boundary token from `Content-Type: multipart/form-data; boundary=…`. */
export function boundaryFromContentType(contentType: string | null | undefined): string | null {
  const m = contentType?.match(/boundary=(?:"([^"]*)"|([^;\s]+))/i);
  if (!m) return null;
  const value = m[1] ?? m[2];
  return value || null;
}

/** Opening `--boundary` line, or the closing `--boundary--` if that is all the body has. */
export function boundaryFromBody(raw: string): string | null {
  let closing: string | null = null;
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('--') || t.length < 3) continue;
    const rest = t.slice(2);
    if (rest.endsWith('--') && rest.length > 2) {
      if (!closing) closing = rest.slice(0, -2);
      continue;
    }
    return rest;
  }
  return closing;
}

function bodyHasBoundary(raw: string, boundary: string): boolean {
  const open = `--${boundary}`;
  const close = `--${boundary}--`;
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .some((line) => {
      const t = line.trim();
      return t === open || t === close;
    });
}

function contentTypeWithBoundary(contentType: string | null, boundary: string): string {
  const token = /^[\w.+-]+$/.test(boundary) ? boundary : `"${boundary.replace(/"/g, '')}"`;
  const param = `boundary=${token}`;
  if (!contentType) return `multipart/form-data; ${param}`;
  return `${contentType.trim().replace(/;\s*$/, '')}; ${param}`;
}

async function buildFromMultipartRaw(
  httpFilePath: string,
  raw: string,
  headers: { name: string; value: string }[],
): Promise<{ body: Uint8Array; headers: { name: string; value: string }[] }> {
  const ct = headerContentType(headers);
  let boundary = boundaryFromContentType(ct);
  let nextHeaders = headers;
  if (boundary) {
    if (!bodyHasBoundary(raw, boundary)) {
      throw new Error(tr('modules.http.noBoundary', { boundary }));
    }
  } else {
    boundary = boundaryFromBody(raw);
    if (boundary) {
      nextHeaders = setOrReplaceHeader(headers, 'Content-Type', contentTypeWithBoundary(ct, boundary));
    }
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const chunks: Uint8Array[] = [];
  const enc = new TextEncoder();
  const crlf = enc.encode('\r\n');
  for (const line of lines) {
    const file = RAW_FILE_LINE.exec(line.trim());
    if (file) {
      chunks.push(await readProjectBytes(httpFilePath, file[1]));
    } else {
      chunks.push(enc.encode(line));
    }
    chunks.push(crlf);
  }
  return { body: concatChunks(chunks), headers: nextHeaders };
}

export async function prepareRequestBody(
  httpFilePath: string,
  resolved: ResolvedRequest,
  substituteTextContent?: (text: string) => string,
): Promise<{ prepared: PreparedBody; headers: { name: string; value: string }[] }> {
  let headers = [...resolved.headers];
  const subText = substituteTextContent ?? ((t: string) => t);

  if (resolved.multipartParts?.length) {
    const built = await buildFromShortParts(httpFilePath, resolved.multipartParts, headers);
    return {
      prepared: {
        body: asBody(built.body),
        headerOverrides: {},
        kind: 'multipart',
      },
      headers: built.headers,
    };
  }

  if (resolved.multipartRaw != null) {
    const built = await buildFromMultipartRaw(httpFilePath, resolved.multipartRaw, headers);
    return {
      prepared: { body: asBody(built.body), headerOverrides: {}, kind: 'multipart' },
      headers: built.headers,
    };
  }

  if (resolved.bodyFile) {
    const ct = headerContentType(headers) ?? '';
    const textLike = /json|text|xml|javascript|urlencoded/i.test(ct) || !ct;
    if (textLike) {
      const text = subText(await readProjectText(httpFilePath, resolved.bodyFile));
      return {
        prepared: { body: text, headerOverrides: {}, kind: 'file' },
        headers,
      };
    }
    const bytes = await readProjectBytes(httpFilePath, resolved.bodyFile);
    return {
      prepared: { body: asBody(bytes), headerOverrides: {}, kind: 'file' },
      headers,
    };
  }

  if (resolved.bodyText != null && resolved.bodyText !== '') {
    return {
      prepared: { body: resolved.bodyText, headerOverrides: {}, kind: 'text' },
      headers,
    };
  }

  return {
    prepared: { body: null, headerOverrides: {}, kind: 'empty' },
    headers,
  };
}

export { readProjectText, readProjectBytes };
