import { describe, expect, it } from 'vitest';
import { pdfDocumentTitle } from './pdf-title';

describe('pdfDocumentTitle', () => {
  it('prefers a frontmatter title over the first heading', () => {
    const markdown = ['---', 'title: "Из метаданных"', '---', '# Заголовок', 'текст'].join('\n');
    expect(pdfDocumentTitle(markdown)).toBe('Из метаданных');
  });

  it('uses the first ATX heading outside a fence and strips inline marks', () => {
    const markdown = [
      '---',
      'author: ivan',
      '---',
      '```md',
      '# Не заголовок',
      '```',
      'Вступление',
      '# Hello **world** and `code` plus [ссылка](https://example.com) #',
    ].join('\n');
    expect(pdfDocumentTitle(markdown)).toBe('Hello world and code plus ссылка');
  });

  it('falls back to the opening text when there is no title', () => {
    const words = Array.from({ length: 20 }, () => 'слово').join(' ');
    const markdown = ['```mermaid', 'graph TD', 'A --> B', '```', words].join('\n');
    const title = pdfDocumentTitle(markdown);
    expect(title.startsWith('слово слово')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(81);
    expect(title).not.toContain('graph');
  });

  it('returns a short opening unchanged and an empty string for a blank document', () => {
    expect(pdfDocumentTitle('Короткий абзац без заголовка.')).toBe('Короткий абзац без заголовка.');
    expect(pdfDocumentTitle('')).toBe('');
    expect(pdfDocumentTitle('---\ntitle:\n---\n')).toBe('');
  });
});
