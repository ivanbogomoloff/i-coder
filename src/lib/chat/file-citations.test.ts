/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from 'vitest';
import { renderChatMarkdown } from './code-blocks';
import {
  enhanceExistingFilePaths,
  linkifyFileCitationsHtml,
  looksLikeProjectFilePath,
  normalizeProjectFilePath,
} from './file-citations';

describe('looksLikeProjectFilePath', () => {
  it('accepts relative paths with an extension', () => {
    expect(looksLikeProjectFilePath('src/Calculator.php')).toBe(true);
    expect(looksLikeProjectFilePath('./src/lib/foo.ts')).toBe(true);
    expect(looksLikeProjectFilePath('auto.go')).toBe(true);
  });

  it('rejects code-like and bare tokens', () => {
    expect(looksLikeProjectFilePath('multiply')).toBe(false);
    expect(looksLikeProjectFilePath('divide(int $a, int $b): float')).toBe(false);
    expect(looksLikeProjectFilePath('\\DivisionByZeroError')).toBe(false);
    expect(looksLikeProjectFilePath('Foo::bar')).toBe(false);
    expect(looksLikeProjectFilePath('$x')).toBe(false);
  });

  it('normalizes a leading ./', () => {
    expect(normalizeProjectFilePath('./src/a.ts')).toBe('src/a.ts');
  });
});

describe('enhanceExistingFilePaths', () => {
  it('promotes an existing path-like code span to a file-cite button', async () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p>В файл <code>src/Calculator.php</code> и <code>multiply</code>.</p>';
    document.body.appendChild(root);
    const exists = vi.fn(async (path: string) => path === 'src/Calculator.php');
    const dispose = enhanceExistingFilePaths(root, exists);
    await vi.waitFor(() => {
      expect(root.querySelector('.file-cite')).toBeTruthy();
    });
    const btn = root.querySelector<HTMLButtonElement>('.file-cite');
    expect(btn?.dataset.path).toBe('src/Calculator.php');
    expect(root.querySelector('code')?.textContent).toBe('multiply');
    expect(exists).toHaveBeenCalledWith('src/Calculator.php');
    dispose();
    root.remove();
  });

  it('leaves a path-like code span alone when the file is missing', async () => {
    const root = document.createElement('div');
    root.innerHTML = '<p><code>src/Missing.php</code></p>';
    document.body.appendChild(root);
    const exists = vi.fn(async () => false);
    const dispose = enhanceExistingFilePaths(root, exists);
    await vi.waitFor(() => {
      expect(exists).toHaveBeenCalledWith('src/Missing.php');
    });
    expect(root.querySelector('.file-cite')).toBeNull();
    expect(root.querySelector('code')?.textContent).toBe('src/Missing.php');
    dispose();
    root.remove();
  });

  it('does not touch code inside a fenced chat block', async () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<details class="chat-code"><div class="chat-code-body"><pre><code>src/Calculator.php</code></pre></div></details>';
    document.body.appendChild(root);
    const exists = vi.fn(async () => true);
    const dispose = enhanceExistingFilePaths(root, exists);
    await new Promise((r) => setTimeout(r, 20));
    expect(root.querySelector('.file-cite')).toBeNull();
    expect(exists).not.toHaveBeenCalled();
    dispose();
    root.remove();
  });
});

describe('linkifyFileCitationsHtml', () => {
  it('links a path with slashes and a single line', () => {
    const html = linkifyFileCitationsHtml(
      '<p>Вызов <code>internal/handlers/api.go L712:712</code> и <code>auto.go L52:52</code>.</p>',
    );
    expect(html).toContain('data-path="internal/handlers/api.go"');
    expect(html).toContain('data-start="712"');
    expect(html).toContain('data-end="712"');
    expect(html).toContain('>api.go L712:712</button>');
    expect(html).toContain('data-path="auto.go"');
    expect(html).toContain('data-start="52"');
    expect(html).toContain('data-end="52"');
    expect(html).toContain('title="internal/handlers/api.go:712-712"');
  });

  it('does not link citations inside a fenced code block', () => {
    const html = renderChatMarkdown(
      'Смотри `internal/handlers/api.go L10:12`.\n\n```go\ninternal/handlers/api.go L1:1\n```\n',
    );
    expect(html).toContain('data-path="internal/handlers/api.go"');
    expect(html).toContain('data-start="10"');
    expect(html).toContain('data-end="12"');
    const fence = html.slice(html.indexOf('<details class="chat-code"'));
    expect(fence).toContain('internal/handlers/api.go L1:1');
    expect(fence).not.toContain('file-cite');
  });

  it('ignores a version-like token', () => {
    const html = linkifyFileCitationsHtml('<p>Сборка 1.2 L3:4 готова.</p>');
    expect(html).not.toContain('file-cite');
    expect(html).toContain('1.2 L3:4');
  });
});
