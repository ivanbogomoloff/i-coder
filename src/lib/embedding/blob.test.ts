import { describe, expect, it } from 'vitest';
import { decodeIndexBlob, encodeIndexBlob, UnsupportedIndexVersionError } from './blob';

function sampleBlob() {
  return encodeIndexBlob({
    version: 2,
    dimensions: 4,
    modelId: 'embed-small',
    chunks: [
      {
        id: 'a.ts#0',
        path: 'a.ts',
        hash: 'ab',
        startLine: 3,
        endLine: 40,
        text: 'a.ts L3-40\nL3 function hi()',
        vector: new Float32Array([0.5, -1, 0.25, 0]),
      },
    ],
  });
}

describe('index blob', () => {
  it('round-trips vectors, texts and line ranges', () => {
    const decoded = decodeIndexBlob(sampleBlob());
    expect(decoded.modelId).toBe('embed-small');
    expect(decoded.dimensions).toBe(4);
    expect(decoded.chunks[0].text).toContain('L3 function hi()');
    expect(decoded.chunks[0].startLine).toBe(3);
    expect(decoded.chunks[0].endLine).toBe(40);
    expect(decoded.chunks[0].vector.length).toBe(4);
    expect(decoded.chunks[0].vector[0]).toBeCloseTo(0.5, 2);
    expect(decoded.chunks[0].vector[1]).toBeCloseTo(-1, 2);
  });

  it('rejects a foreign file', () => {
    expect(() => decodeIndexBlob(new Uint8Array([1, 2, 3, 4]))).toThrow(/not an index/);
  });

  it('reports a version 1 blob as unsupported so the caller can rebuild', () => {
    const bytes = sampleBlob();
    // Version is a little-endian u16 right after the 4-byte magic.
    bytes[4] = 1;
    bytes[5] = 0;
    expect(() => decodeIndexBlob(bytes)).toThrow(UnsupportedIndexVersionError);
  });
});
