import { describe, expect, it } from 'vitest';
import { previewKind } from './languages';
import { isLightEditorTheme, normalizeEditorTheme } from './themes';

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
