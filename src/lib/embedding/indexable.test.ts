import { describe, expect, it } from 'vitest';
import { dirState, excludeGlobsFor, isIndexableDir, isIndexableFile, mayHoldIndexable, withDirRule } from './indexable';
import type { DirRules } from './indexable';

const none: DirRules = {};

describe('indexable: preset heuristics', () => {
  it('rejects a php file under a cache folder', () => {
    expect(isIndexableFile('var/cache/test.php', none)).toBe(false);
  });

  it('rejects files under var/log, even markdown', () => {
    expect(isIndexableFile('var/log/x.md', none)).toBe(false);
  });

  it('rejects vendor and node_modules folders for any language', () => {
    expect(isIndexableFile('vendor/lib/a.php', none)).toBe(false);
    expect(isIndexableFile('web/node_modules/pkg/index.ts', none)).toBe(false);
  });

  it('accepts code, markdown and yaml outside denied folders', () => {
    expect(isIndexableFile('src/app.ts', none)).toBe(true);
    expect(isIndexableFile('server/main.go', none)).toBe(true);
    expect(isIndexableFile('docs/readme.md', none)).toBe(true);
    expect(isIndexableFile('deploy/app.yaml', none)).toBe(true);
    expect(isIndexableFile('deploy/app.yml', none)).toBe(true);
  });

  it('rejects logs, json and other non-language files', () => {
    expect(isIndexableFile('app.log', none)).toBe(false);
    expect(isIndexableFile('config/app.json', none)).toBe(false);
    expect(isIndexableFile('notes.txt', none)).toBe(false);
  });

  it('rejects AI instruction files and their folders by default', () => {
    expect(isIndexableFile('AGENTS.md', none)).toBe(false);
    expect(isIndexableFile('src/AGENTS.md', none)).toBe(false);
    expect(isIndexableFile('CLAUDE.md', none)).toBe(false);
    expect(isIndexableFile('src/CONTEXT.md', none)).toBe(false);
    expect(isIndexableFile('GEMINI.md', none)).toBe(false);
    expect(isIndexableFile('.github/copilot-instructions.md', none)).toBe(false);
    expect(isIndexableFile('.cursor/rules/x.md', none)).toBe(false);
    expect(isIndexableFile('.agents/skills/foo/SKILL.md', none)).toBe(false);
    expect(isIndexableFile('.github/skills/review/SKILL.md', none)).toBe(false);
    expect(dirState('.cursor', none)).toEqual({ on: false, source: 'preset' });
    expect(dirState('.github/skills', none)).toEqual({ on: false, source: 'preset' });
    expect(mayHoldIndexable('.cursor', none)).toBe(false);
    expect(mayHoldIndexable('.github/skills', none)).toBe(false);
  });

  it('still indexes ordinary markdown and GitHub workflows', () => {
    expect(isIndexableFile('docs/readme.md', none)).toBe(true);
    expect(isIndexableFile('.github/workflows/ci.yml', none)).toBe(true);
    expect(isIndexableDir('.github', none)).toBe(true);
  });
});

describe('indexable: user rules', () => {
  it('excludeGlobs on a folder apply to its subfolders', () => {
    const rules: DirRules = { src: { excludeGlobs: ['*.test.ts'] } };
    expect(isIndexableFile('src/app.ts', rules)).toBe(true);
    expect(isIndexableFile('src/app.test.ts', rules)).toBe(false);
    expect(isIndexableFile('src/deep/nested/app.test.ts', rules)).toBe(false);
    expect(isIndexableFile('other/app.test.ts', rules)).toBe(true);
  });

  it('a root-level glob excludes matching files everywhere', () => {
    const rules: DirRules = { '': { excludeGlobs: ['*.json'] } };
    expect(isIndexableFile('package-lock.json', rules)).toBe(false);
    expect(isIndexableFile('src/a.ts', rules)).toBe(true);
  });

  it('include on a denied folder overrides the preset for that subtree', () => {
    const rules: DirRules = { 'var/cache/keep': { include: true } };
    expect(isIndexableFile('var/cache/keep/a.ts', rules)).toBe(true);
    expect(isIndexableFile('var/cache/other/a.ts', rules)).toBe(false);
    expect(mayHoldIndexable('var', rules)).toBe(true);
  });

  it('include on an AI folder indexes files inside it', () => {
    const rules: DirRules = { '.cursor': { include: true } };
    expect(isIndexableFile('.cursor/rules/x.md', rules)).toBe(true);
    expect(isIndexableFile('.cursor/AGENTS.md', rules)).toBe(true);
    expect(isIndexableFile('AGENTS.md', rules)).toBe(false);
    expect(mayHoldIndexable('.cursor', rules)).toBe(true);
  });

  it('include false excludes the whole subtree, nearest explicit rule wins', () => {
    const rules: DirRules = { src: { include: false }, 'src/core': { include: true } };
    expect(isIndexableDir('src', rules)).toBe(false);
    expect(isIndexableFile('src/x/a.ts', rules)).toBe(false);
    expect(isIndexableFile('src/core/a.ts', rules)).toBe(true);
  });

  it('reports the source of each folder state', () => {
    const rules: DirRules = { src: { include: false } };
    expect(dirState('src/inner', rules)).toEqual({ on: false, source: 'user' });
    expect(dirState('var', rules)).toEqual({ on: false, source: 'preset' });
    expect(dirState('lib', rules)).toEqual({ on: true, source: 'default' });
  });

  it('lists exclusion globs with the folder that sets them', () => {
    const rules: DirRules = { '': { excludeGlobs: ['*.md'] }, src: { excludeGlobs: ['*.gen.ts'] } };
    expect(excludeGlobsFor('src/a', rules)).toEqual([
      { glob: '*.md', from: '' },
      { glob: '*.gen.ts', from: 'src' },
    ]);
  });
});

describe('indexable: rule updates', () => {
  it('removes a rule once it is empty', () => {
    const rules = withDirRule({ src: { include: false } }, 'src', { include: undefined });
    expect(rules).toEqual({});
  });

  it('keeps glob rules and merges patches', () => {
    const rules = withDirRule({ src: { include: false } }, 'src', { excludeGlobs: ['*.json'] });
    expect(rules).toEqual({ src: { include: false, excludeGlobs: ['*.json'] } });
  });
});
