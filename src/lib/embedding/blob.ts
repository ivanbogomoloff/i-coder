import type { CodeChunk } from './skeleton';

const MAGIC = 'ICIX';
const VERSION = 2;

export type IndexChunk = CodeChunk & {
  vector: Float32Array;
};

/** Blob written by an older client (no line ranges). Callers rebuild the index instead of failing. */
export class UnsupportedIndexVersionError extends Error {
  constructor(readonly version: number) {
    super('unsupported index version');
    this.name = 'UnsupportedIndexVersionError';
  }
}

export type IndexBlob = {
  version: number;
  dimensions: number;
  modelId: string;
  chunks: IndexChunk[];
};

export function encodeIndexBlob(blob: IndexBlob): Uint8Array {
  const parts: Uint8Array[] = [];
  parts.push(ascii(MAGIC));
  parts.push(u16(VERSION));
  parts.push(u32(blob.dimensions));
  parts.push(str16(blob.modelId));
  parts.push(u32(blob.chunks.length));
  for (const chunk of blob.chunks) {
    if (chunk.vector.length !== blob.dimensions) {
      throw new Error('vector dimension mismatch');
    }
    parts.push(str16(chunk.id));
    parts.push(str16(chunk.path));
    parts.push(str16(chunk.hash));
    parts.push(u32(chunk.startLine));
    parts.push(u32(chunk.endLine));
    parts.push(str32(chunk.text));
    parts.push(float16Bytes(chunk.vector));
  }
  const size = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function decodeIndexBlob(data: Uint8Array): IndexBlob {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;
  const read = (n: number) => {
    if (offset + n > data.byteLength) throw new Error('truncated index');
    const slice = data.subarray(offset, offset + n);
    offset += n;
    return slice;
  };
  const magic = new TextDecoder().decode(read(4));
  if (magic !== MAGIC) throw new Error('not an index file');
  const version = view.getUint16(offset, true);
  offset += 2;
  if (version !== VERSION) throw new UnsupportedIndexVersionError(version);
  const dimensions = view.getUint32(offset, true);
  offset += 4;
  const modelId = takeStr(data, view, () => offset, (n) => {
    offset = n;
  }, 2);
  const count = view.getUint32(offset, true);
  offset += 4;
  const chunks: IndexChunk[] = [];
  for (let i = 0; i < count; i++) {
    const id = takeStr(data, view, () => offset, (n) => {
      offset = n;
    }, 2);
    const path = takeStr(data, view, () => offset, (n) => {
      offset = n;
    }, 2);
    const hash = takeStr(data, view, () => offset, (n) => {
      offset = n;
    }, 2);
    const startLine = view.getUint32(offset, true);
    const endLine = view.getUint32(offset + 4, true);
    offset += 8;
    const text = takeStr(data, view, () => offset, (n) => {
      offset = n;
    }, 4);
    const bytes = dimensions * 2;
    if (offset + bytes > data.byteLength) throw new Error('truncated vector');
    const vector = float16To32(data.subarray(offset, offset + bytes), dimensions);
    offset += bytes;
    chunks.push({ id, path, text, hash, startLine, endLine, vector });
  }
  return { version, dimensions, modelId, chunks };
}

function takeStr(
  data: Uint8Array,
  view: DataView,
  get: () => number,
  set: (n: number) => void,
  lenBytes: 2 | 4,
): string {
  let offset = get();
  const len = lenBytes === 2 ? view.getUint16(offset, true) : view.getUint32(offset, true);
  offset += lenBytes;
  if (offset + len > data.byteLength) throw new Error('truncated string');
  const text = new TextDecoder().decode(data.subarray(offset, offset + len));
  set(offset + len);
  return text;
}

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function str16(value: string): Uint8Array {
  const raw = new TextEncoder().encode(value);
  const out = new Uint8Array(2 + raw.byteLength);
  new DataView(out.buffer).setUint16(0, raw.byteLength, true);
  out.set(raw, 2);
  return out;
}

function str32(value: string): Uint8Array {
  const raw = new TextEncoder().encode(value);
  const out = new Uint8Array(4 + raw.byteLength);
  new DataView(out.buffer).setUint32(0, raw.byteLength, true);
  out.set(raw, 4);
  return out;
}

function float16Bytes(values: Float32Array): Uint8Array {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setUint16(i * 2, float32ToFloat16(values[i]), true);
  return out;
}

function float16To32(bytes: Uint8Array, dimensions: number): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(dimensions);
  for (let i = 0; i < dimensions; i++) out[i] = float16ToFloat32(view.getUint16(i * 2, true));
  return out;
}

export function float32ToFloat16(value: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const mant = x & 0x7fffff;
  const exp = (x >>> 23) & 0xff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  const halfExp = exp - 127 + 15;
  if (halfExp >= 31) return sign | 0x7c00;
  if (halfExp <= 0) {
    if (halfExp < -10) return sign;
    const m = (mant | 0x800000) >> (1 - halfExp + 13);
    return sign | m;
  }
  return sign | (halfExp << 10) | (mant >> 13);
}

export function float16ToFloat32(half: number): number {
  const sign = (half & 0x8000) << 16;
  const exp = (half >> 10) & 0x1f;
  const mant = half & 0x3ff;
  const u32 = new Uint32Array(1);
  if (exp === 0) {
    if (mant === 0) {
      u32[0] = sign;
    } else {
      let e = -1;
      let m = mant;
      while ((m & 0x400) === 0) {
        m <<= 1;
        e -= 1;
      }
      m &= 0x3ff;
      u32[0] = sign | ((127 - 15 + 1 + e) << 23) | (m << 13);
    }
  } else if (exp === 31) {
    u32[0] = sign | 0x7f800000 | (mant << 13);
  } else {
    u32[0] = sign | ((exp - 15 + 127) << 23) | (mant << 13);
  }
  return new Float32Array(u32.buffer)[0];
}
