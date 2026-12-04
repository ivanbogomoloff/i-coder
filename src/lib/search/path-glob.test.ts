import { describe, expect, it } from 'vitest';
import { compilePathFilter, splitGlobPatterns } from './path-glob';

describe('splitGlobPatterns', () => {
  it('splits on commas and keeps braces together', () => {
    expect(splitGlobPatterns('*.ts, *.svelte')).toEqual(['*.ts', '*.svelte']);
    expect(splitGlobPatterns(' **/*.{ts,svelte} , *.md ')).toEqual(['**/*.{ts,svelte}', '*.md']);
    expect(splitGlobPatterns('')).toEqual([]);
    expect(splitGlobPatterns(' , , ')).toEqual([]);
  });
});

describe('compilePathFilter', () => {
  it('treats an empty include and ./ as the whole project', () => {
    const all = compilePathFilter('', '');
    expect(all.allowsFile('src/a.ts')).toBe(true);
    expect(all.allowsDir('src')).toBe(true);

    const root = compilePathFilter('./', '');
    expect(root.allowsFile('src/a.ts')).toBe(true);
    expect(compilePathFilter('.', '').allowsFile('a.ts')).toBe(true);
    expect(compilePathFilter('./, *.md', '').allowsFile('src/a.ts')).toBe(false);
    expect(compilePathFilter('./, *.md', '').allowsFile('src/a.md')).toBe(true);
  });

  it('matches a directory and everything inside it', () => {
    const filter = compilePathFilter('src', '');
    expect(filter.allowsFile('src/a.ts')).toBe(true);
    expect(filter.allowsFile('src')).toBe(true);
    expect(filter.allowsFile('packages/src/index.ts')).toBe(true);
    expect(filter.allowsFile('source/a.ts')).toBe(false);
    expect(filter.allowsDir('lib')).toBe(true);
    expect(filter.allowsDir('packages/src')).toBe(true);

    const nested = compilePathFilter('client/src', '');
    expect(nested.allowsFile('client/src/App.svelte')).toBe(true);
    expect(nested.allowsFile('client/src')).toBe(true);
    expect(nested.allowsFile('src/App.svelte')).toBe(false);
    expect(nested.allowsDir('client')).toBe(true);
    expect(nested.allowsDir('client/src/lib')).toBe(true);
    expect(nested.allowsDir('other')).toBe(false);
    expect(compilePathFilter('src/', '').allowsFile('src/a.ts')).toBe(true);
  });

  it('matches globs, braces and comma lists', () => {
    const ts = compilePathFilter('*.ts', '');
    expect(ts.allowsFile('a.ts')).toBe(true);
    expect(ts.allowsFile('dir/b.ts')).toBe(true);
    expect(ts.allowsFile('a.js')).toBe(false);

    const both = compilePathFilter('**/*.{ts,svelte}', '');
    expect(both.allowsFile('a.ts')).toBe(true);
    expect(both.allowsFile('x/b.svelte')).toBe(true);
    expect(both.allowsFile('a.js')).toBe(false);
    expect(both.allowsDir('x')).toBe(true);

    const list = compilePathFilter('*.ts, *.svelte', '');
    expect(list.allowsFile('a.ts')).toBe(true);
    expect(list.allowsFile('a.svelte')).toBe(true);
    expect(list.allowsFile('a.js')).toBe(false);
  });

  it('rejects negated include patterns and exclude patterns', () => {
    const negated = compilePathFilter('src, !src/secret.ts', '');
    expect(negated.allowsFile('src/a.ts')).toBe(true);
    expect(negated.allowsFile('src/secret.ts')).toBe(false);
    expect(negated.allowsFile('lib/a.ts')).toBe(false);

    const excluded = compilePathFilter('src', '*.test.ts, dist');
    expect(excluded.allowsFile('src/a.ts')).toBe(true);
    expect(excluded.allowsFile('src/a.test.ts')).toBe(false);
    expect(excluded.allowsFile('dist/a.ts')).toBe(false);
    expect(excluded.allowsDir('dist')).toBe(false);
    expect(excluded.allowsDir('pkg/dist/sub')).toBe(false);
    expect(excluded.allowsDir('src')).toBe(true);
  });

  it('matches a file name without a slash anywhere in the tree', () => {
    const filter = compilePathFilter('readme.md', '');
    expect(filter.allowsFile('readme.md')).toBe(true);
    expect(filter.allowsFile('docs/readme.md')).toBe(true);
    expect(filter.allowsFile('docs/guide.md')).toBe(false);
  });
});
