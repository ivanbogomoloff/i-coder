import { describe, expect, it } from 'vitest';
import { markdownChunks } from './markdown-chunks';

describe('markdownChunks', () => {
  it('splits by headings and keeps 1-based line ranges', () => {
    const src = [
      '# Title',
      'intro',
      '',
      '## Install',
      'run it',
      '',
      '```',
      '# not a heading',
      '```',
      '## Usage',
      'text',
    ].join('\n');
    const chunks = markdownChunks('README.md', src);
    expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([
      [1, 2],
      [4, 9],
      [10, 11],
    ]);
    expect(chunks[1].text.startsWith('README.md L4-9\n## Install')).toBe(true);
    expect(chunks.every((c) => c.id.startsWith('README.md#'))).toBe(true);
  });

  it('splits a long section by paragraphs and repeats its heading', () => {
    const paragraph = 'x'.repeat(300);
    const src = `## Big\n${Array.from({ length: 50 }, () => paragraph).join('\n\n')}`;
    const chunks = markdownChunks('big.md', src);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(6000);
      expect(chunk.text).toContain('## Big');
    }
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[chunks.length - 1].endLine).toBe(src.split('\n').length);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].startLine).toBeGreaterThan(chunks[i - 1].startLine);
    }
  });

  it('returns nothing for an empty file', () => {
    expect(markdownChunks('empty.md', '')).toEqual([]);
    expect(markdownChunks('blank.md', '\n\n  \n')).toEqual([]);
  });
});
