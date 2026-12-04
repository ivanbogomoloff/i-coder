import '../git/buffer-polyfill';
import { analyse } from 'chardet';
import iconv from 'iconv-lite';

export type FileEncoding =
  | 'utf-8'
  | 'utf-8-bom'
  | 'utf-16le'
  | 'utf-16be'
  | 'windows-1251'
  | 'koi8-r'
  | 'iso-8859-1'
  | 'iso-8859-5';

export type LineEnding = 'lf' | 'crlf' | 'cr';

export const FILE_ENCODINGS: { id: FileEncoding; label: string }[] = [
  { id: 'utf-8', label: 'UTF-8' },
  { id: 'utf-8-bom', label: 'UTF-8 BOM' },
  { id: 'utf-16le', label: 'UTF-16 LE' },
  { id: 'utf-16be', label: 'UTF-16 BE' },
  { id: 'windows-1251', label: 'Windows-1251' },
  { id: 'koi8-r', label: 'KOI8-R' },
  { id: 'iso-8859-1', label: 'ISO-8859-1' },
  { id: 'iso-8859-5', label: 'ISO-8859-5' },
];

const ENCODING_LABEL = new Map(FILE_ENCODINGS.map((item) => [item.id, item.label]));

const LINE_ENDING_LABEL: Record<LineEnding, string> = {
  lf: 'LF',
  crlf: 'CRLF',
  cr: 'CR',
};

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM = [0xff, 0xfe];
const UTF16BE_BOM = [0xfe, 0xff];

type IconvName = 'utf8' | 'utf16le' | 'utf16be' | 'win1251' | 'koi8r' | 'iso88591' | 'iso88595';

const CHARDET_ENCODING: Record<string, FileEncoding> = {
  ASCII: 'utf-8',
  'UTF-8': 'utf-8',
  'UTF-16LE': 'utf-16le',
  'UTF-16BE': 'utf-16be',
  'windows-1251': 'windows-1251',
  'KOI8-R': 'koi8-r',
  'ISO-8859-1': 'iso-8859-1',
  'ISO-8859-5': 'iso-8859-5',
};

export function encodingLabel(encoding: FileEncoding): string {
  return ENCODING_LABEL.get(encoding) ?? 'UTF-8';
}

export function lineEndingLabel(eol: LineEnding): string {
  return LINE_ENDING_LABEL[eol] ?? 'LF';
}

export function detectLineEnding(text: string): LineEnding {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (code === 10) {
      lf++;
    }
  }
  if (crlf >= lf && crlf >= cr && crlf > 0) return 'crlf';
  if (cr > lf) return 'cr';
  return 'lf';
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function applyLineEnding(text: string, eol: LineEnding): string {
  const lf = normalizeLineEndings(text);
  if (eol === 'crlf') return lf.replace(/\n/g, '\r\n');
  if (eol === 'cr') return lf.replace(/\n/g, '\r');
  return lf;
}

export function encodeTextFile(text: string, encoding: FileEncoding, eol: LineEnding): Uint8Array {
  const body = iconv.encode(applyLineEnding(text, eol), iconvName(encoding));
  const bytes = Uint8Array.from(body);
  const bom = bomOf(encoding);
  if (!bom) return bytes;
  const out = new Uint8Array(bom.length + bytes.length);
  out.set(bom);
  out.set(bytes, bom.length);
  return out;
}

export function decodeTextFile(bytes: Uint8Array, encoding: FileEncoding): string {
  const bom = bomOf(encoding);
  const payload = bom && startsWith(bytes, bom) ? bytes.subarray(bom.length) : bytes;
  return iconv.decode(payload, iconvName(encoding));
}

export function detectTextFile(bytes: Uint8Array): { encoding: FileEncoding; eol: LineEnding; text: string } {
  const encoding = detectEncoding(bytes);
  const decoded = decodeTextFile(bytes, encoding);
  return {
    encoding,
    eol: detectLineEnding(decoded),
    text: normalizeLineEndings(decoded),
  };
}

function detectEncoding(bytes: Uint8Array): FileEncoding {
  if (startsWith(bytes, UTF8_BOM)) return 'utf-8-bom';
  if (startsWith(bytes, UTF16LE_BOM)) return 'utf-16le';
  if (startsWith(bytes, UTF16BE_BOM)) return 'utf-16be';
  if (isUtf8(bytes)) return 'utf-8';
  for (const match of analyse(bytes)) {
    const mapped = CHARDET_ENCODING[match.name];
    if (mapped && mapped !== 'utf-8') return mapped;
  }
  return 'utf-8';
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function iconvName(encoding: FileEncoding): IconvName {
  switch (encoding) {
    case 'utf-8':
    case 'utf-8-bom':
      return 'utf8';
    case 'utf-16le':
      return 'utf16le';
    case 'utf-16be':
      return 'utf16be';
    case 'windows-1251':
      return 'win1251';
    case 'koi8-r':
      return 'koi8r';
    case 'iso-8859-1':
      return 'iso88591';
    case 'iso-8859-5':
      return 'iso88595';
  }
}

function bomOf(encoding: FileEncoding): number[] | null {
  if (encoding === 'utf-8-bom') return UTF8_BOM;
  if (encoding === 'utf-16le') return UTF16LE_BOM;
  if (encoding === 'utf-16be') return UTF16BE_BOM;
  return null;
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}
