import { describe, expect, it } from 'vitest';
import { editorIndentMissing, normalizeEditorPrefs } from './editor-prefs';

describe('normalizeEditorPrefs', () => {
  it('enables git gutter and uses the global indent when the project has no saved value', () => {
    expect(normalizeEditorPrefs(null, { indentType: 'tabs', tabSize: 2 })).toEqual({
      gitGutter: true,
      indentType: 'tabs',
      tabSize: 2,
    });
    expect(editorIndentMissing(null)).toBe(true);
  });

  it('keeps an explicit gutter switch and fills missing indent from the legacy settings', () => {
    expect(normalizeEditorPrefs({ gitGutter: false }, { indentType: 'tabs', tabSize: 8 })).toEqual({
      gitGutter: false,
      indentType: 'tabs',
      tabSize: 8,
    });
    expect(editorIndentMissing({ gitGutter: false })).toBe(true);
  });

  it('keeps an explicit project indent over the legacy settings', () => {
    expect(
      normalizeEditorPrefs(
        { gitGutter: false, indentType: 'spaces', tabSize: 3 },
        { indentType: 'tabs', tabSize: 8 },
      ),
    ).toEqual({ gitGutter: false, indentType: 'spaces', tabSize: 3 });
    expect(editorIndentMissing({ indentType: 'spaces', tabSize: 3 })).toBe(false);
  });

  it('clamps a bad tab size and falls back to spaces', () => {
    expect(normalizeEditorPrefs({ indentType: 'wide', tabSize: 40 })).toEqual({
      gitGutter: true,
      indentType: 'spaces',
      tabSize: 8,
    });
  });
});
