import { describe, expect, it } from 'vitest';
import { activeLangsFromSaved, normalizeLanguageVersion, prefsWithActiveLangs, prefsWithVersion } from './prefs';

describe('activeLangsFromSaved', () => {
  it('uses every connected server when the project has no list', () => {
    expect(activeLangsFromSaved(null, ['php', 'typescript'])).toEqual(['php', 'typescript']);
    expect(activeLangsFromSaved({}, ['php'])).toEqual(['php']);
  });

  it('keeps an explicit list, including an empty one', () => {
    expect(activeLangsFromSaved({ activeLangs: ['typescript'] }, ['php', 'typescript'])).toEqual(['typescript']);
    expect(activeLangsFromSaved({ activeLangs: [] }, ['php'])).toEqual([]);
  });
});

describe('normalizeLanguageVersion', () => {
  it('pads a minor version to three components', () => {
    expect(normalizeLanguageVersion('8.2')).toBe('8.2.0');
    expect(normalizeLanguageVersion(' v8.2.14 ')).toBe('8.2.14');
  });

  it('rejects a value that is not a version', () => {
    expect(normalizeLanguageVersion('')).toBe('');
    expect(normalizeLanguageVersion('latest')).toBe('');
    expect(normalizeLanguageVersion('8')).toBe('');
  });
});

describe('lsp prefs versions', () => {
  it('keeps versions when the active language list is saved', () => {
    expect(prefsWithActiveLangs({ activeLangs: ['php'], versions: { php: '8.2' } }, ['typescript'])).toEqual({
      activeLangs: ['typescript'],
      versions: { php: '8.2.0' },
    });
  });

  it('keeps an explicit language list when a version is saved', () => {
    expect(prefsWithVersion({ activeLangs: ['php'] }, 'php', '8.2')).toEqual({
      activeLangs: ['php'],
      versions: { php: '8.2.0' },
    });
    expect(prefsWithVersion({ versions: { php: '8.1.0' } }, 'php', '8.3.0')).toEqual({
      versions: { php: '8.3.0' },
    });
  });

  it('drops an empty version and does not invent a language list', () => {
    expect(prefsWithVersion({ activeLangs: ['php'], versions: { php: '8.2.0' } }, 'php', '')).toEqual({
      activeLangs: ['php'],
    });
    expect(prefsWithVersion(null, 'php', '')).toEqual({});
    expect(prefsWithVersion(null, 'php', 'nope')).toEqual({});
  });
});
