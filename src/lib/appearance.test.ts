/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EDITOR_TYPOGRAPHY_EVENT,
  applyAppearance,
  editorLineHeightPx,
  normalizeEditorFont,
  normalizeIdeFont,
  type AppearanceUiSlice,
  type FontSizeId,
} from './appearance';

const base = (): AppearanceUiSlice => ({
  ideTheme: 'github-light',
  ideFont: 'jetbrains-mono',
  ideFontSize: 'default',
  editorFont: 'jetbrains-mono',
  editorFontSize: 'default',
  chatFont: 'default',
  chatFontSize: 'default',
  treeFont: 'default',
  treeFontSize: 'default',
});

describe('normalizeIdeFont', () => {
  it('uses JetBrains Mono when the value is missing, default, or unknown', () => {
    expect(normalizeIdeFont(undefined)).toBe('jetbrains-mono');
    expect(normalizeIdeFont('')).toBe('jetbrains-mono');
    expect(normalizeIdeFont('default')).toBe('jetbrains-mono');
    expect(normalizeIdeFont('comic-sans')).toBe('jetbrains-mono');
  });

  it('keeps an explicit IDE font', () => {
    expect(normalizeIdeFont('inter')).toBe('inter');
    expect(normalizeIdeFont('system')).toBe('system');
  });
});

describe('normalizeEditorFont', () => {
  it('uses JetBrains Mono when the value is missing, default, or unknown', () => {
    expect(normalizeEditorFont(undefined)).toBe('jetbrains-mono');
    expect(normalizeEditorFont('')).toBe('jetbrains-mono');
    expect(normalizeEditorFont('default')).toBe('jetbrains-mono');
    expect(normalizeEditorFont('comic-sans')).toBe('jetbrains-mono');
  });

  it('keeps an explicit editor font', () => {
    expect(normalizeEditorFont('fira-code')).toBe('fira-code');
    expect(normalizeEditorFont('system')).toBe('system');
  });
});

describe('editorLineHeightPx', () => {
  it('returns a whole pixel height for every size', () => {
    const expected: Record<FontSizeId, number> = {
      default: 21,
      '12': 18,
      '13': 20,
      '14': 21,
      '15': 23,
      '16': 24,
      '18': 27,
    };
    for (const size of Object.keys(expected) as FontSizeId[]) {
      const px = editorLineHeightPx(size);
      expect(px).toBe(expected[size]);
      expect(Number.isInteger(px)).toBe(true);
    }
  });
});

describe('applyAppearance', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-ide-theme');
  });

  it('sets JetBrains Mono and a whole line height', () => {
    applyAppearance(base());
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--font-sans')).toContain('JetBrains Mono');
    expect(style.getPropertyValue('--editor-font')).toContain('JetBrains Mono');
    expect(style.getPropertyValue('--editor-font-size')).toBe('');
    expect(style.getPropertyValue('--editor-line-height')).toBe('21px');
  });

  it('pairs a chosen size with its line height', () => {
    applyAppearance({ ...base(), editorFont: 'system', editorFontSize: '16' });
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--editor-font')).toContain('ui-monospace');
    expect(style.getPropertyValue('--editor-font-size')).toBe('16px');
    expect(style.getPropertyValue('--editor-line-height')).toBe('24px');
  });

  it('asks open editors to remeasure when the line height changes', () => {
    applyAppearance(base());
    const heard = vi.fn();
    window.addEventListener(EDITOR_TYPOGRAPHY_EVENT, heard);
    try {
      applyAppearance({ ...base(), editorFontSize: '18' });
      expect(heard).toHaveBeenCalledTimes(1);
      expect(document.documentElement.style.getPropertyValue('--editor-line-height')).toBe('27px');
    } finally {
      window.removeEventListener(EDITOR_TYPOGRAPHY_EVENT, heard);
    }
  });
});
