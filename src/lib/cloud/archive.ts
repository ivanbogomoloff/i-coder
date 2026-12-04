import { gzipSync, gunzipSync, strToU8, strFromU8 } from 'fflate';
import { tr } from '../i18n';
import type { ProjectFs } from '../fs/workspace';
import { isTextLikePath, shouldIgnorePath } from '../llm/context-filter';
import type { IdbWorkspaceFs } from './idbFs';
import type { CloudFileEntry } from '../fs/cloudIdb';

export const CLOUD_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;

/** Pack path→bytes into ustar + gzip. Paths that do not fit ustar name fields get a PAX `path` record. */
export function packTarGz(files: { path: string; data: Uint8Array }[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const f of files) {
    const path = f.path.replace(/^\/+/, '');
    if (!path || path.includes('..')) continue;
    const parts = ustarNameParts(path);
    if (!parts) {
      const body = paxRecord('path', path);
      appendTarEntry(blocks, { name: paxEntryName(path), prefix: '' }, body, 'x');
      appendTarEntry(blocks, { name: fallbackUstarName(path), prefix: '' }, f.data, '0');
      continue;
    }
    appendTarEntry(blocks, parts, f.data, '0');
  }
  blocks.push(new Uint8Array(512));
  blocks.push(new Uint8Array(512));
  const total = blocks.reduce((n, b) => n + b.byteLength, 0);
  const tar = new Uint8Array(total);
  let off = 0;
  for (const b of blocks) {
    tar.set(b, off);
    off += b.byteLength;
  }
  return gzipSync(tar, { level: 6 });
}

/** Unpack tar.gz. Text files become `content`; `.git` and other non-text paths stay as `bytes`. */
export function unpackTarGz(archive: Uint8Array): CloudFileEntry[] {
  const tar = gunzipSync(archive);
  const entries: CloudFileEntry[] = [];
  const dirs = new Set<string>();
  let offset = 0;
  let paxPath = '';
  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (isZeroBlock(header)) break;
    const ustarName = readUstarName(header);
    const size = parseOctal(header.subarray(124, 136));
    const typeFlag = String.fromCharCode(header[156] || 0);
    const data = tar.subarray(offset, offset + size);
    offset += size + ((512 - (size % 512)) % 512);
    if (typeFlag === 'x') {
      paxPath = parsePaxPath(data);
      continue;
    }
    if (typeFlag === 'g') continue;
    const name = paxPath || ustarName;
    paxPath = '';
    if (!name || name.includes('..')) continue;
    const path = name.replace(/\/+$/, '');
    if (typeFlag === '5' || name.endsWith('/')) {
      ensureDirChain(dirs, path);
      continue;
    }
    if (typeFlag !== '0' && typeFlag !== '\0' && typeFlag !== '') continue;
    ensureDirChain(dirs, parentDir(path));
    const bytes = new Uint8Array(data);
    if (path === '.git' || path.startsWith('.git/') || !isTextLikePath(path)) {
      entries.push({ path, kind: 'file', bytes });
      continue;
    }
    let content: string;
    try {
      content = strFromU8(bytes);
    } catch {
      content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    entries.push({ path, kind: 'file', content });
  }
  for (const d of dirs) {
    if (d) entries.push({ path: d, kind: 'directory' });
  }
  return entries;
}

export async function packFromIdbFs(fs: IdbWorkspaceFs): Promise<Uint8Array> {
  const files = fs.collectFiles();
  const packed = packTarGz(files);
  if (packed.byteLength > CLOUD_ARCHIVE_MAX_BYTES) {
    throw new Error(
      tr('lib.cloud.archiveTooLarge', {
        size: (packed.byteLength / (1024 * 1024)).toFixed(1),
        limit: CLOUD_ARCHIVE_MAX_BYTES / (1024 * 1024),
      }),
    );
  }
  return packed;
}

export async function packFromWorkspaceFs(fs: ProjectFs): Promise<Uint8Array> {
  const files: { path: string; data: Uint8Array }[] = [];
  const walk = async (rel = '') => {
    const items = await fs.listDir(rel);
    for (const item of items) {
      if (item.kind === 'directory') {
        if (shouldIgnorePath(item.path, true, fs.gitignore)) continue;
        await walk(item.path);
      } else {
        if (shouldIgnorePath(item.path, false, fs.gitignore)) continue;
        try {
          if (isTextLikePath(item.path)) {
            const text = await fs.readFile(item.path);
            files.push({ path: item.path, data: strToU8(text) });
          } else if (fs.readBytes) {
            files.push({ path: item.path, data: await fs.readBytes(item.path) });
          }
        } catch {
          /* skip unreadable */
        }
      }
    }
  };
  await walk();
  if (fs.readBytes && (await fs.exists('.git'))) {
    await appendGitBytes(fs, files);
  }
  const packed = packTarGz(files);
  if (packed.byteLength > CLOUD_ARCHIVE_MAX_BYTES) {
    throw new Error(
      tr('lib.cloud.archiveTooLarge', {
        size: (packed.byteLength / (1024 * 1024)).toFixed(1),
        limit: CLOUD_ARCHIVE_MAX_BYTES / (1024 * 1024),
      }),
    );
  }
  return packed;
}

export function downloadBytes(filename: string, data: Uint8Array, mime = 'application/gzip'): void {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const USTAR_NAME_MAX = 100;
const USTAR_PREFIX_MAX = 155;

function utf8Len(text: string): number {
  return strToU8(text).byteLength;
}

/** Split a path into ustar name (100 bytes) and prefix (155 bytes). Null when it does not fit. */
function ustarNameParts(path: string): { name: string; prefix: string } | null {
  if (utf8Len(path) <= USTAR_NAME_MAX) return { name: path, prefix: '' };
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== '/') continue;
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (name && utf8Len(prefix) <= USTAR_PREFIX_MAX && utf8Len(name) <= USTAR_NAME_MAX) {
      return { name, prefix };
    }
  }
  return null;
}

function truncateUtf8(text: string, maxBytes: number): string {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const len = utf8Len(ch);
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

function paxEntryName(path: string): string {
  const prefix = 'PaxHeaders.0/';
  const base = path.split('/').pop() || 'file';
  return prefix + truncateUtf8(base, USTAR_NAME_MAX - utf8Len(prefix));
}

function fallbackUstarName(path: string): string {
  const base = path.split('/').pop() || 'file';
  if (utf8Len(base) <= USTAR_NAME_MAX) return base;
  return truncateUtf8(base, USTAR_NAME_MAX) || 'file';
}

function appendTarEntry(
  blocks: Uint8Array[],
  parts: { name: string; prefix: string },
  data: Uint8Array,
  typeFlag: string,
) {
  blocks.push(ustarHeader(parts, data.byteLength, typeFlag));
  blocks.push(data);
  const pad = (512 - (data.byteLength % 512)) % 512;
  if (pad) blocks.push(new Uint8Array(pad));
}

/** One POSIX pax record: `<len> <keyword>=<value>\n`, length counted in bytes. */
function paxRecord(keyword: string, value: string): Uint8Array {
  const keywordBytes = strToU8(keyword);
  const valueBytes = strToU8(value);
  const rest = 1 + keywordBytes.byteLength + 1 + valueBytes.byteLength + 1;
  let digits = 1;
  while (String(digits + rest).length !== digits) {
    digits = String(digits + rest).length;
  }
  const len = digits + rest;
  const head = strToU8(`${len} ${keyword}=`);
  const out = new Uint8Array(len);
  out.set(head, 0);
  out.set(valueBytes, head.length);
  out[len - 1] = 0x0a;
  return out;
}

function parsePaxPath(data: Uint8Array): string {
  let i = 0;
  while (i < data.length) {
    const start = i;
    let lenStr = '';
    while (i < data.length && data[i] >= 0x30 && data[i] <= 0x39) {
      lenStr += String.fromCharCode(data[i]);
      i++;
    }
    if (!lenStr || i >= data.length || data[i] !== 0x20) break;
    const len = Number(lenStr);
    if (!Number.isFinite(len) || len < lenStr.length + 1 || start + len > data.length) break;
    const body = data.subarray(start + lenStr.length + 1, start + len - 1);
    const eq = body.indexOf(0x3d);
    if (eq > 0 && decodeUtf8(body.subarray(0, eq)) === 'path') {
      return decodeUtf8(body.subarray(eq + 1));
    }
    i = start + len;
  }
  return '';
}

async function appendGitBytes(
  fs: ProjectFs,
  files: { path: string; data: Uint8Array }[],
  rel = '.git',
): Promise<void> {
  if (!fs.readBytes || !fs.listChildNames) return;
  let names: { name: string; kind: 'file' | 'directory' }[];
  try {
    names = await fs.listChildNames(rel);
  } catch {
    return;
  }
  for (const item of names) {
    const path = rel ? `${rel}/${item.name}` : item.name;
    if (item.kind === 'directory') {
      await appendGitBytes(fs, files, path);
      continue;
    }
    try {
      files.push({ path, data: await fs.readBytes(path) });
    } catch {
      /* skip unreadable */
    }
  }
}

function ustarHeader(
  parts: { name: string; prefix: string },
  size: number,
  typeFlag: string,
): Uint8Array {
  const buf = new Uint8Array(512);
  writeBounded(buf, 0, USTAR_NAME_MAX, parts.name);
  if (parts.prefix) writeBounded(buf, 345, USTAR_PREFIX_MAX, parts.prefix);
  writeOctal(buf, 100, 8, 0o644);
  writeOctal(buf, 108, 8, 0);
  writeOctal(buf, 116, 8, 0);
  writeOctal(buf, 124, 12, size);
  writeOctal(buf, 136, 12, Math.floor(Date.now() / 1000));
  buf[156] = typeFlag.charCodeAt(0);
  // magic ustar
  buf.set(strToU8('ustar\0'), 257);
  buf.set(strToU8('00'), 263);
  // checksum: spaces first, then compute
  for (let i = 148; i < 156; i++) buf[i] = 0x20;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  writeOctal(buf, 148, 8, sum);
  return buf;
}

function writeBounded(buf: Uint8Array, offset: number, max: number, text: string) {
  const bytes = strToU8(text);
  buf.set(bytes.subarray(0, Math.min(bytes.byteLength, max)), offset);
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number) {
  const s = value.toString(8).padStart(length - 1, '0') + '\0';
  for (let i = 0; i < length; i++) {
    buf[offset + i] = s.charCodeAt(i) || 0;
  }
}

function parseOctal(bytes: Uint8Array): number {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0 || c === 0x20) break;
    s += String.fromCharCode(c);
  }
  return s ? parseInt(s, 8) : 0;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return strFromU8(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function readCString(bytes: Uint8Array): string {
  let end = 0;
  while (end < bytes.length && bytes[end] !== 0) end++;
  if (end === 0) return '';
  return decodeUtf8(bytes.subarray(0, end));
}

function readUstarName(header: Uint8Array): string {
  const name = readCString(header.subarray(0, USTAR_NAME_MAX));
  const prefix = readCString(header.subarray(345, 345 + USTAR_PREFIX_MAX));
  if (prefix) return `${prefix}/${name}`;
  return name;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '' : path.slice(0, i);
}

function ensureDirChain(dirs: Set<string>, path: string) {
  if (!path) return;
  const parts = path.split('/').filter(Boolean);
  let cur = '';
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    dirs.add(cur);
  }
}
