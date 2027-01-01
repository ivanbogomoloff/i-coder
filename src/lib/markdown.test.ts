import { afterEach, describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';
import { clearMarkdownHtmlCache } from './markdown-cache';

describe('renderMarkdown', () => {
  afterEach(() => clearMarkdownHtmlCache());

  it('returns the cached HTML for the same source', () => {
    const source = 'Use `const x = 1` here.\n';
    expect(renderMarkdown(source)).toBe(renderMarkdown(source));
  });

  it('keeps mermaid fences escaped and unhighlighted', () => {
    const html = renderMarkdown('```mermaid\ngraph TD\n  A["a < b"] --> B\n```\n');
    expect(html).toContain('data-md-mermaid-zoom');
    expect(html).toContain('<pre class="mermaid">');
    expect(html).toContain('a &lt; b');
    expect(html).not.toContain('a < b');
    expect(html).not.toContain('tok-');
  });

  it('highlights a typescript fence and escapes angle brackets', () => {
    const html = renderMarkdown('```ts\nconst x = a < b;\n```\n');
    expect(html).toContain('data-md-code-copy');
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('tok-keyword');
    expect(html).toContain('const');
    expect(html).toContain('&lt;');
    expect(html).not.toContain('a < b');
  });

  it('marks function names and html tags', () => {
    const ts = renderMarkdown('```ts\nfunction greet() { return 1; }\n```\n');
    expect(ts).toContain('tok-function');
    expect(ts).toContain('greet');
    expect(ts).toContain('tok-number');

    const html = renderMarkdown('```html\n<div></div>\n```\n');
    expect(html).toContain('tok-tag');
    expect(html).toContain('div');
  });

  it('leaves an unknown fence as escaped text', () => {
    const html = renderMarkdown('```nope\n<a>\n```\n');
    expect(html).toContain('&lt;a&gt;');
    expect(html).not.toContain('tok-');
    expect(html).not.toContain('<a>');
  });

  it('does not highlight inline code', () => {
    const html = renderMarkdown('Use `const x = 1` here.\n');
    expect(html).toContain('<code>const x = 1</code>');
    expect(html).not.toContain('tok-');
  });
});
