import { describe, expect, it } from 'vitest';
import {
  createGitIgnoreMatcher,
  parseGitignore,
  shouldSkipForSearchIndex,
} from './gitignore';

describe('shouldSkipForSearchIndex', () => {
  it('always skips .git', () => {
    expect(shouldSkipForSearchIndex('.git', true, null)).toBe(true);
    expect(shouldSkipForSearchIndex('.git/config', false, null)).toBe(true);
    const withGi = createGitIgnoreMatcher(parseGitignore('src/\n'), true);
    expect(shouldSkipForSearchIndex('.git', true, withGi)).toBe(true);
  });

  it('always skips search noise dirs (var/cache) even with .gitignore', () => {
    expect(shouldSkipForSearchIndex('var', true, null)).toBe(true);
    expect(shouldSkipForSearchIndex('var/cache/dev.php', false, null)).toBe(true);
    expect(shouldSkipForSearchIndex('tmp/out.txt', false, null)).toBe(true);
    expect(shouldSkipForSearchIndex('app/logs/app.log', false, null)).toBe(true);
    const withGi = createGitIgnoreMatcher(parseGitignore('*.log\n'), true);
    expect(shouldSkipForSearchIndex('var/cache/prod', true, withGi)).toBe(true);
    expect(shouldSkipForSearchIndex('src/cache/helper.ts', false, withGi)).toBe(true);
    expect(shouldSkipForSearchIndex('src/main.ts', false, withGi)).toBe(false);
  });

  it('without .gitignore skips known dep dirs', () => {
    const empty = createGitIgnoreMatcher([], false);
    expect(shouldSkipForSearchIndex('node_modules', true, empty)).toBe(true);
    expect(shouldSkipForSearchIndex('vendor/pkg/x.php', false, empty)).toBe(true);
    expect(shouldSkipForSearchIndex('dist/bundle.js', false, empty)).toBe(true);
    expect(shouldSkipForSearchIndex('src/App.svelte', false, empty)).toBe(false);
  });

  it('with .gitignore still skips dep dirs that the file does not list', () => {
    const m = createGitIgnoreMatcher(parseGitignore('*.log\nbuild/\n'), true);
    expect(shouldSkipForSearchIndex('debug.log', false, m)).toBe(true);
    expect(shouldSkipForSearchIndex('build/out.js', false, m)).toBe(true);
    expect(shouldSkipForSearchIndex('vendor/lib.js', false, m)).toBe(true);
    expect(shouldSkipForSearchIndex('.venv/lib/x.py', false, m)).toBe(true);
    expect(shouldSkipForSearchIndex('src/main.ts', false, m)).toBe(false);
  });

  it('respects gitignore negation', () => {
    const m = createGitIgnoreMatcher(parseGitignore('*.log\n!keep.log\n'), true);
    expect(shouldSkipForSearchIndex('a.log', false, m)).toBe(true);
    expect(shouldSkipForSearchIndex('keep.log', false, m)).toBe(false);
  });
});
