import { describe, expect, it } from 'vitest';
import { packFromWorkspaceFs, packTarGz, unpackTarGz } from './archive';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import type { ProjectFs } from '../fs/workspace';
import { gunzipSync, strToU8 } from 'fflate';

function tarHasPaxPath(archive: Uint8Array): boolean {
  return new TextDecoder('utf-8', { fatal: false }).decode(gunzipSync(archive)).includes(' path=');
}

describe('archive tar.gz', () => {
  it('round-trips text files', () => {
    const packed = packTarGz([
      { path: 'readme.md', data: strToU8('# hello') },
      { path: 'src/main.ts', data: strToU8('export const x = 1;\n') },
    ]);
    expect(packed.byteLength).toBeGreaterThan(0);
    const entries = unpackTarGz(packed);
    const files = entries.filter((e) => e.kind === 'file');
    expect(files.find((f) => f.path === 'readme.md')?.content).toBe('# hello');
    expect(files.find((f) => f.path === 'src/main.ts')?.content).toBe('export const x = 1;\n');
  });

  it('round-trips binary media as bytes, not decoded text', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);
    const packed = packTarGz([
      { path: 'shots/screen.png', data: png },
      { path: 'docs/manual.pdf', data: pdf },
      { path: 'readme.md', data: strToU8('hi') },
    ]);
    const entries = unpackTarGz(packed);
    expect(entries.find((e) => e.path === 'shots/screen.png')?.bytes).toEqual(png);
    expect(entries.find((e) => e.path === 'shots/screen.png')?.content).toBeUndefined();
    expect(entries.find((e) => e.path === 'docs/manual.pdf')?.bytes).toEqual(pdf);
    expect(entries.find((e) => e.path === 'readme.md')?.content).toBe('hi');
    expect(entries.find((e) => e.path === 'readme.md')?.bytes).toBeUndefined();
  });

  it('packs binary files from a workspace that can read bytes', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff]);
    const fs = {
      gitignore: emptyGitIgnoreMatcher(),
      listDir: async (rel = '') =>
        rel
          ? []
          : [
              { name: 'readme.md', path: 'readme.md', kind: 'file' as const },
              { name: 'shot.png', path: 'shot.png', kind: 'file' as const },
            ],
      readFile: async (path: string) => {
        if (path === 'readme.md') return 'hello';
        throw new Error('not text');
      },
      readBytes: async (path: string) => {
        if (path === 'shot.png') return png;
        throw new Error('missing');
      },
      exists: async () => false,
    } as unknown as ProjectFs;
    const entries = unpackTarGz(await packFromWorkspaceFs(fs));
    expect(entries.find((e) => e.path === 'readme.md')?.content).toBe('hello');
    expect(entries.find((e) => e.path === 'shot.png')?.bytes).toEqual(png);
  });

  it('round-trips git bytes and paths longer than 100 bytes', () => {
    const payload = new Uint8Array([0, 1, 2, 255, 10]);
    const longPath = `.git/refs/heads/${'feature/'.repeat(12)}name`;
    expect(longPath.length).toBeGreaterThan(100);
    const packed = packTarGz([
      { path: '.git/objects/ab/cdef', data: payload },
      { path: longPath, data: strToU8('ref\n') },
      { path: 'readme.md', data: strToU8('hi') },
    ]);
    const entries = unpackTarGz(packed);
    expect(entries.find((e) => e.path === '.git/objects/ab/cdef')?.bytes).toEqual(payload);
    const ref = entries.find((e) => e.path === longPath);
    const refText = ref?.bytes ? new TextDecoder().decode(ref.bytes) : ref?.content;
    expect(refText).toBe('ref\n');
    expect(entries.find((e) => e.path === 'readme.md')?.content).toBe('hi');
  });

  it('round-trips cyrillic file and directory names', () => {
    const path = 'Документы/Файл с кирилическим названием.md';
    const packed = packTarGz([{ path, data: strToU8('привет') }]);
    const entries = unpackTarGz(packed);
    expect(entries.find((e) => e.kind === 'file' && e.path === path)?.content).toBe('привет');
    expect(entries.some((e) => e.kind === 'directory' && e.path === 'Документы')).toBe(true);
    expect(tarHasPaxPath(packed)).toBe(false);
  });

  it('round-trips a cyrillic path whose UTF-8 form exceeds 100 bytes', () => {
    const dir = 'я'.repeat(40);
    const file = `${'б'.repeat(40)}.md`;
    const path = `${dir}/${file}`;
    expect(path.length).toBeLessThanOrEqual(100);
    expect(strToU8(path).byteLength).toBeGreaterThan(100);
    const packed = packTarGz([{ path, data: strToU8('длинное') }]);
    const entries = unpackTarGz(packed);
    expect(entries.find((e) => e.kind === 'file' && e.path === path)?.content).toBe('длинное');
    expect(entries.some((e) => e.kind === 'directory' && e.path === dir)).toBe(true);
    expect(tarHasPaxPath(packed)).toBe(false);
  });

  it('stores a single cyrillic component longer than 100 bytes in a PAX header', () => {
    const path = `${'я'.repeat(60)}.md`;
    expect(path.length).toBeLessThanOrEqual(100);
    expect(strToU8(path).byteLength).toBeGreaterThan(100);
    const packed = packTarGz([{ path, data: strToU8('pax') }]);
    expect(tarHasPaxPath(packed)).toBe(true);
    const entries = unpackTarGz(packed);
    expect(entries.find((e) => e.kind === 'file' && e.path === path)?.content).toBe('pax');
    expect(entries.some((e) => e.path.startsWith('PaxHeaders'))).toBe(false);
  });
});
