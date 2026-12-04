import { describe, expect, it } from 'vitest';
import {
  decodeTextFile,
  detectLineEnding,
  detectTextFile,
  encodeTextFile,
  type FileEncoding,
  type LineEnding,
} from './text-encoding';

const CYRILLIC = 'Привет, мир! Это тестовый файл.\nВторая строка.\n';

function roundTrip(text: string, encoding: FileEncoding, eol: LineEnding) {
  const bytes = encodeTextFile(text, encoding, eol);
  const decoded = decodeTextFile(bytes, encoding);
  expect(detectLineEnding(decoded)).toBe(eol);
  expect(decoded.replace(/\r\n/g, '\n').replace(/\r/g, '\n')).toBe(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
  const detected = detectTextFile(bytes);
  expect(detected.text).toBe(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
  expect(detected.eol).toBe(eol);
  return detected;
}

describe('text encoding', () => {
  it('round-trips UTF-8, BOM and UTF-16 with the chosen line ending', () => {
    expect(roundTrip(CYRILLIC, 'utf-8', 'lf').encoding).toBe('utf-8');
    expect(roundTrip(CYRILLIC, 'utf-8-bom', 'crlf').encoding).toBe('utf-8-bom');
    expect(roundTrip(CYRILLIC, 'utf-16le', 'cr').encoding).toBe('utf-16le');
    expect(roundTrip('a\nb\n', 'utf-16be', 'crlf').encoding).toBe('utf-16be');
  });

  it('round-trips single-byte encodings', () => {
    expect(decodeTextFile(encodeTextFile(CYRILLIC, 'windows-1251', 'crlf'), 'windows-1251')).toBe(
      CYRILLIC.replace(/\n/g, '\r\n'),
    );
    expect(decodeTextFile(encodeTextFile(CYRILLIC, 'koi8-r', 'lf'), 'koi8-r')).toBe(CYRILLIC);
    expect(decodeTextFile(encodeTextFile(CYRILLIC, 'iso-8859-5', 'lf'), 'iso-8859-5')).toBe(CYRILLIC);
    expect(decodeTextFile(encodeTextFile('café\nnaïve\n', 'iso-8859-1', 'lf'), 'iso-8859-1')).toBe('café\nnaïve\n');
  });

  it('detects UTF-8 cyrillic and does not relabel it as a single-byte encoding', () => {
    const detected = detectTextFile(encodeTextFile(CYRILLIC, 'utf-8', 'lf'));
    expect(detected.encoding).toBe('utf-8');
    expect(detected.text).toBe(CYRILLIC);
  });

  it('detects Windows-1251 when the bytes are not valid UTF-8', () => {
    const detected = detectTextFile(encodeTextFile(CYRILLIC, 'windows-1251', 'lf'));
    expect(detected.encoding).toBe('windows-1251');
    expect(detected.text).toBe(CYRILLIC);
  });

  it('detects a BOM and strips it from the text', () => {
    const detected = detectTextFile(encodeTextFile('hello\n', 'utf-8-bom', 'lf'));
    expect(detected.encoding).toBe('utf-8-bom');
    expect(detected.text).toBe('hello\n');
    expect(detected.text.includes('\uFEFF')).toBe(false);
  });

  it('picks the predominant line ending and defaults empty files to LF', () => {
    expect(detectTextFile(encodeTextFile('a\nb\nc\r\n', 'utf-8', 'lf')).eol).toBe('lf');
    expect(detectTextFile(new TextEncoder().encode('a\r\nb\r\nc\n')).eol).toBe('crlf');
    expect(detectTextFile(new TextEncoder().encode('a\rb\r')).eol).toBe('cr');
    expect(detectTextFile(new Uint8Array()).encoding).toBe('utf-8');
    expect(detectTextFile(new Uint8Array()).eol).toBe('lf');
    expect(detectTextFile(new Uint8Array()).text).toBe('');
  });
});
