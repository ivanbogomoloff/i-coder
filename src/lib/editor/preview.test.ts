import { describe, expect, it } from 'vitest';
import { previewKind } from './languages';
import { editorThemeChrome, isLightEditorTheme, normalizeEditorTheme } from './themes';

function hexLuma(hex: string): number {
  const n = hex.replace('#', '');
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('previewKind', () => {
  it('returns markdown for md files', () => {
    expect(previewKind('docs/readme.md')).toBe('markdown');
    expect(previewKind('a.markdown')).toBe('markdown');
    expect(previewKind('notes.mkd')).toBe('markdown');
  });

  it('does not preview html files', () => {
    expect(previewKind('index.html')).toBeNull();
    expect(previewKind('page.htm')).toBeNull();
  });

  it('returns null for other files', () => {
    expect(previewKind('app.ts')).toBeNull();
    expect(previewKind(null)).toBeNull();
  });
});

describe('isLightEditorTheme', () => {
  it('marks light editor themes', () => {
    expect(isLightEditorTheme('github-light')).toBe(true);
    expect(isLightEditorTheme('vscode-light')).toBe(true);
    expect(isLightEditorTheme('solarized-light')).toBe(true);
    expect(isLightEditorTheme('xcode-light')).toBe(true);
  });

  it('marks dark themes as not light', () => {
    expect(isLightEditorTheme('purple-icoder')).toBe(false);
    expect(isLightEditorTheme('github-dark')).toBe(false);
  });

  it('falls back unknown themes to github-light', () => {
    expect(normalizeEditorTheme('unknown')).toBe('github-light');
    expect(isLightEditorTheme(normalizeEditorTheme('unknown'))).toBe(true);
  });
});

describe('editorThemeChrome', () => {
  it('uses dark text on a light background for light editor themes', () => {
    for (const id of ['github-light', 'vscode-light', 'solarized-light', 'xcode-light'] as const) {
      const chrome = editorThemeChrome(id);
      expect(hexLuma(chrome.foreground)).toBeLessThan(hexLuma(chrome.background));
      expect(hexLuma(chrome.muted)).toBeLessThan(hexLuma(chrome.background));
    }
  });

  it('uses light text on a dark background for dark editor themes', () => {
    for (const id of ['github-dark', 'github-dark-dimmed', 'purple-icoder', 'vscode-dark'] as const) {
      const chrome = editorThemeChrome(id);
      expect(hexLuma(chrome.foreground)).toBeGreaterThan(hexLuma(chrome.background));
      expect(hexLuma(chrome.muted)).toBeGreaterThan(hexLuma(chrome.background));
    }
  });

  it('keeps the custom chrome of built-in editor themes', () => {
    expect(editorThemeChrome('github-light')).toEqual({
      background: '#ffffff',
      foreground: '#24292e',
      muted: '#6e7781',
    });
    expect(editorThemeChrome('github-dark')).toEqual({
      background: '#0d1117',
      foreground: '#c9d1d9',
      muted: '#8b949e',
    });
    expect(editorThemeChrome('purple-icoder').background).toBe('#0f0820');
  });
});
