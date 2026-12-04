import { describe, expect, it } from 'vitest';
import type { EmbeddingSearchHit } from '../embedding/service';
import { embeddingHitsToSearchHits } from './embedding-hits';

function hit(patch: Partial<EmbeddingSearchHit> & Pick<EmbeddingSearchHit, 'text'>): EmbeddingSearchHit {
  return {
    id: 'file.ts#0',
    path: 'src/file.ts',
    startLine: 1,
    endLine: 1,
    ...patch,
  };
}

describe('embeddingHitsToSearchHits', () => {
  it('strips the chunk header and reads skeleton line numbers', () => {
    const [found] = embeddingHitsToSearchHits([
      hit({
        id: 'src/pay.ts#0',
        path: 'src/pay.ts',
        startLine: 10,
        endLine: 40,
        text: 'src/pay.ts L10-40\nL10 export function settle()\nL22   async charge()',
      }),
    ]);

    expect(found).toMatchObject({
      kind: 'content',
      id: 'src/pay.ts#0',
      path: 'src/pay.ts',
      score: 1,
      line: 10,
      endLine: 40,
      preview: 'export function settle()',
    });
    expect(found.snippet).toEqual([
      { line: 10, text: 'export function settle()' },
      { line: 22, text: '  async charge()' },
    ]);
  });

  it('numbers markdown and plain chunks from the chunk start', () => {
    const [markdown] = embeddingHitsToSearchHits([
      hit({
        id: 'docs/pay.md#0',
        path: 'docs/pay.md',
        startLine: 1,
        endLine: 4,
        text: 'docs/pay.md L1-4\n# Payments\n\nMoney moves here',
      }),
    ]);
    expect(markdown.line).toBe(1);
    expect(markdown.snippet).toEqual([
      { line: 1, text: '# Payments' },
      { line: 2, text: '' },
      { line: 3, text: 'Money moves here' },
    ]);

    const [plain] = embeddingHitsToSearchHits([
      hit({
        path: 'notes.txt',
        startLine: 5,
        endLine: 6,
        text: 'plain line\nsecond',
      }),
    ]);
    expect(plain.snippet).toEqual([
      { line: 5, text: 'plain line' },
      { line: 6, text: 'second' },
    ]);
  });

  it('keeps the first eight lines, clips long ones, and ranks earlier hits higher', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `L${i + 1} row ${i + 1}`);
    const long = `L1 ${'a'.repeat(300)}`;
    const [clipped, later] = embeddingHitsToSearchHits([
      hit({ id: 'a#0', path: 'a.ts', startLine: 1, endLine: 12, text: `a.ts L1-12\n${long}\n${lines.slice(1).join('\n')}` }),
      hit({ id: 'b#0', path: 'b.ts', startLine: 2, endLine: 2, text: 'b.ts L2-2\nL2 tail' }),
    ]);

    expect(clipped.snippet).toHaveLength(8);
    expect(clipped.snippet?.[0].text).toHaveLength(240);
    expect(clipped.snippet?.[0].line).toBe(1);
    expect(clipped.snippet?.[7]).toEqual({ line: 8, text: 'row 8' });
    expect(clipped.score).toBe(2);
    expect(later.score).toBe(1);
    expect(later.line).toBe(2);
  });
});
