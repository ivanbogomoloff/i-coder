import { afterEach, describe, expect, it } from 'vitest';
import {
  cachedMarkdownHtml,
  clearMarkdownHtmlCache,
  markdownHtmlCacheSize,
  MARKDOWN_HTML_CACHE_LIMIT,
  reuseRenderedHtml,
} from './markdown-cache';

describe('cachedMarkdownHtml', () => {
  afterEach(() => clearMarkdownHtmlCache());

  it('returns the same HTML string for the same kind and text', () => {
    let renders = 0;
    const render = () => {
      renders += 1;
      return `<p>${renders}</p>`;
    };
    const first = cachedMarkdownHtml('preview', 'hello', render);
    const second = cachedMarkdownHtml('preview', 'hello', render);
    expect(first).toBe('<p>1</p>');
    expect(second).toBe(first);
    expect(renders).toBe(1);
  });

  it('separates preview and chat renders of the same text', () => {
    const preview = cachedMarkdownHtml('preview', 'hello', () => '<p>preview</p>');
    const chat = cachedMarkdownHtml('chat', 'hello', () => '<p>chat</p>');
    expect(preview).toBe('<p>preview</p>');
    expect(chat).toBe('<p>chat</p>');
  });

  it('treats extra as part of the key', () => {
    const ru = cachedMarkdownHtml('chat', 'hello', () => 'ru', 'ru');
    const en = cachedMarkdownHtml('chat', 'hello', () => 'en', 'en');
    expect(ru).toBe('ru');
    expect(en).toBe('en');
    expect(cachedMarkdownHtml('chat', 'hello', () => 'miss', 'ru')).toBe('ru');
  });

  it('evicts the least recently used entry', () => {
    for (let i = 0; i < MARKDOWN_HTML_CACHE_LIMIT; i++) {
      cachedMarkdownHtml('preview', `t${i}`, () => `h${i}`);
    }
    cachedMarkdownHtml('preview', 't0', () => 'miss');
    cachedMarkdownHtml('preview', 'overflow', () => 'new');
    expect(markdownHtmlCacheSize()).toBe(MARKDOWN_HTML_CACHE_LIMIT);
    expect(cachedMarkdownHtml('preview', 't0', () => 'miss')).toBe('h0');
    expect(cachedMarkdownHtml('preview', 't1', () => 'rebuilt')).toBe('rebuilt');
  });
});

describe('reuseRenderedHtml', () => {
  it('keeps the previous string when markup is unchanged', () => {
    const prev = '<p>same</p>';
    expect(reuseRenderedHtml(prev, '<p>same</p>')).toBe(prev);
    expect(reuseRenderedHtml(prev, '<p>next</p>')).toBe('<p>next</p>');
  });
});
