import { describe, expect, it } from 'vitest';
import {
  REVIEW_THREAD_SYSTEM_NOTE,
  excerptAroundLine,
  formatReviewAnchor,
  reviewUserMessage,
} from './review-context';

describe('review context', () => {
  it('marks the requested line and rejects a line that is gone', () => {
    const around = excerptAroundLine('a\nb\nc', 2, 1);
    expect(around.found).toBe(true);
    expect(around.lineText).toBe('b');
    expect(around.excerpt).toContain('> 2 | b');
    expect(around.excerpt).toContain('  1 | a');
    expect(excerptAroundLine('a\nb', 5).found).toBe(false);
  });

  it('marks every line of a selected range', () => {
    const around = excerptAroundLine('a\nb\nc\nd', 2, 1, 3);
    expect(around.excerpt).toContain('> 2 | b');
    expect(around.excerpt).toContain('> 3 | c');
    expect(around.excerpt).not.toContain('> 1 |');
    expect(around.excerpt).not.toContain('> 4 |');
  });

  it('puts the anchor in the model text and keeps the typed comment visible', () => {
    const block = formatReviewAnchor({
      path: 'src/a.ts',
      side: 'new',
      line: 12,
      lineText: 'const x = 1',
      excerpt: '> 12 | const x = 1',
      missing: false,
    });
    expect(block).toContain('file="src/a.ts"');
    expect(block).toContain('side="new"');
    expect(block).toContain('line="12"');
    expect(block).toContain('> 12 | const x = 1');
    const message = reviewUserMessage('поправь это', block);
    expect(message.displayContent).toBe('поправь это');
    expect(message.content.startsWith('<review_anchor')).toBe(true);
    expect(message.content.endsWith('поправь это')).toBe(true);
    expect(message.displayContent).not.toContain('line="12"');
    const range = formatReviewAnchor({
      path: 'app.ts',
      side: 'new',
      line: 123,
      endLine: 321,
      lineText: 'first\nlast',
      excerpt: '> 123 | first',
      missing: false,
    });
    expect(range).toContain('line="123"');
    expect(range).toContain('end="321"');
    expect(range).toContain('Lines 123-321');
  });

  it('escapes the path and says when the line left the diff', () => {
    const block = formatReviewAnchor({
      path: 'a"b',
      side: 'old',
      line: 3,
      lineText: 'old line',
      excerpt: null,
      missing: true,
    });
    expect(block).toContain('file="a&quot;b"');
    expect(block).toContain('not in the diff anymore');
    expect(block).toContain('old line');
  });

  it('keeps the system note identical for every thread', () => {
    expect(REVIEW_THREAD_SYSTEM_NOTE).toContain('<review_anchor>');
    expect(REVIEW_THREAD_SYSTEM_NOTE).toContain('Do not open editor tabs');
    expect(REVIEW_THREAD_SYSTEM_NOTE).not.toMatch(/line="\d/);
  });
});
