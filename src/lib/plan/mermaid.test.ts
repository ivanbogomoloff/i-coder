import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../markdown';
import { renderPlanMarkdown } from './mermaid';

describe('renderPlanMarkdown', () => {
  it('renders a mermaid fence as an escaped pre and leaves other fences alone', () => {
    const html = renderPlanMarkdown('```mermaid\ngraph TD\n  A["a < b"] --> B\n```\n');
    expect(html).toContain('data-md-mermaid-zoom');
    expect(html).toContain('<pre class="mermaid">');
    expect(html).toContain('a &lt; b');
    expect(html).not.toContain('a < b');

    const ts = renderPlanMarkdown('```ts\nconst x = 1;\n```\n');
    expect(ts).not.toContain('class="mermaid"');
    expect(ts).toContain('const x = 1;');
    const preview = renderMarkdown('```mermaid\ngraph TD\n  A["a < b"] --> B\n```\n');
    expect(preview).toContain('data-md-mermaid-zoom');
    expect(preview).toContain('<pre class="mermaid">');
  });
});
