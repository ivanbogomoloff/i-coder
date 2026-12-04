import { describe, expect, it } from 'vitest';
import { IdbWorkspaceFs } from './idbFs';

describe('IdbWorkspaceFs.collectFiles', () => {
  it('packs stored bytes instead of an empty text body', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const fs = new IdbWorkspaceFs('p1', 'demo', [
      { path: 'shot.png', kind: 'file', bytes: png },
      { path: 'readme.md', kind: 'file', content: 'hi' },
    ]);
    const files = fs.collectFiles();
    expect(files.find((f) => f.path === 'shot.png')?.data).toEqual(png);
    expect(files.find((f) => f.path === 'readme.md')?.data).toEqual(new TextEncoder().encode('hi'));
  });
});
