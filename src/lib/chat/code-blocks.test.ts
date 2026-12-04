import { describe, expect, it } from 'vitest';
import { extForFence, langForFence } from '../editor/languages';
import { renderChatMarkdown } from './code-blocks';

describe('extForFence / langForFence', () => {
  it('maps common fence languages to extensions', () => {
    expect(extForFence('typescript')).toBe('.ts');
    expect(extForFence('ts')).toBe('.ts');
    expect(extForFence('python')).toBe('.py');
    expect(extForFence('bash')).toBe('.sh');
    expect(extForFence('bsl')).toBe('.bsl');
    expect(extForFence('1c')).toBe('.bsl');
    expect(extForFence('os')).toBe('.os');
    expect(extForFence(undefined)).toBe('.txt');
  });

  it('returns a CodeMirror extension (or empty) for fences', () => {
    expect(langForFence('ts')).toBeTruthy();
    expect(langForFence('1c')).toBeTruthy();
    expect(langForFence('unknownlangxyz')).toEqual([]);
  });
});

describe('renderChatMarkdown', () => {
  it('wraps fenced code in collapsed details with toolbar', () => {
    const html = renderChatMarkdown('See:\n\n```ts\nconst x = 1;\n```\n');
    expect(html).toContain('details class="chat-code"');
    expect(html).toContain('data-chat-code-copy');
    expect(html).toContain('data-chat-code-insert');
    expect(html).toContain('language-ts');
    expect(html).toContain('const x = 1;');
    expect(html).not.toContain(' open');
  });
});
