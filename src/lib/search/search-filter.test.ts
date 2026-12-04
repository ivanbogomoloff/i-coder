import { describe, expect, it } from 'vitest';
import { createGitIgnoreMatcher, emptyGitIgnoreMatcher, parseGitignore } from '../llm/gitignore';
import { PHP_VENDOR_RULES } from './rules';
import {
  createSearchFilter,
  isSearchJunkFile,
  looksBinaryContent,
  negationDirPrefixes,
  withVendorLast,
} from './search-filter';

const rootWith = (text: string) => createGitIgnoreMatcher(parseGitignore(text), true);

describe('createSearchFilter: root .gitignore', () => {
  it('skips ignored dirs and files from the root matcher', () => {
    const filter = createSearchFilter({ root: rootWith('out-*/\n*.secret.ts\n') });
    expect(filter.allowsDir('out-x')).toBe(false);
    expect(filter.allowsFile('config.secret.ts')).toBe(false);
    expect(filter.allowsFile('src/main.ts')).toBe(true);
  });

  it('skips dep dirs even when the root .gitignore does not list them', () => {
    const filter = createSearchFilter({ root: rootWith('*.log\n') });
    expect(filter.allowsDir('vendor')).toBe(false);
    expect(filter.allowsFile('target/lib.rs')).toBe(false);
    expect(filter.allowsFile('src/lib.rs')).toBe(true);
  });
});

describe('createSearchFilter: nested .gitignore', () => {
  it('applies a nested .gitignore only inside its folder', async () => {
    const files: Record<string, string> = { 'packages/app/.gitignore': 'generated/\n*.gen.ts\n' };
    const filter = createSearchFilter({
      root: emptyGitIgnoreMatcher(),
      readText: async (path) => {
        if (!(path in files)) throw new Error('missing');
        return files[path];
      },
    });

    await filter.enterDir('packages/app', [
      { name: '.gitignore', path: 'packages/app/.gitignore', kind: 'file' },
      { name: 'generated', path: 'packages/app/generated', kind: 'directory' },
    ]);

    expect(filter.allowsDir('packages/app/generated')).toBe(false);
    expect(filter.allowsFile('packages/app/generated/x.ts')).toBe(false);
    expect(filter.allowsFile('packages/app/src/x.gen.ts')).toBe(false);
    expect(filter.allowsFile('packages/app/src/a.ts')).toBe(true);
    // Outside the nested folder the same names are allowed.
    expect(filter.allowsFile('packages/other/generated/x.ts')).toBe(true);
    expect(filter.allowsFile('packages/other/src/x.gen.ts')).toBe(true);
  });

  it('does nothing when the listing has no .gitignore', async () => {
    let reads = 0;
    const filter = createSearchFilter({
      root: emptyGitIgnoreMatcher(),
      readText: async () => {
        reads += 1;
        return 'x\n';
      },
    });
    await filter.enterDir('pkg', [{ name: 'a.ts', path: 'pkg/a.ts', kind: 'file' }]);
    expect(reads).toBe(0);
    expect(filter.allowsFile('pkg/x.ts')).toBe(true);
  });

  it('ignores nested files when no readText is provided', async () => {
    const filter = createSearchFilter({ root: emptyGitIgnoreMatcher() });
    await filter.enterDir('pkg', [{ name: '.gitignore', path: 'pkg/.gitignore', kind: 'file' }]);
    expect(filter.allowsFile('pkg/x.gen.ts')).toBe(true);
  });
});

describe('isSearchJunkFile', () => {
  it('flags lock files, source maps and editor or OS leftovers', () => {
    expect(isSearchJunkFile('package-lock.json')).toBe(true);
    expect(isSearchJunkFile('web/yarn.lock')).toBe(true);
    expect(isSearchJunkFile('Cargo.lock')).toBe(true);
    expect(isSearchJunkFile('dist-src/app.js.map')).toBe(true);
    expect(isSearchJunkFile('src/.main.ts.swp')).toBe(true);
    expect(isSearchJunkFile('notes.md~')).toBe(true);
    expect(isSearchJunkFile('.DS_Store')).toBe(true);
    expect(isSearchJunkFile('logs/app.log')).toBe(true);
  });

  it('keeps regular source and config files', () => {
    expect(isSearchJunkFile('src/main.ts')).toBe(false);
    expect(isSearchJunkFile('package.json')).toBe(false);
    expect(isSearchJunkFile('.eslintrc')).toBe(false);
  });

  it('is applied through allowsFile', () => {
    const filter = createSearchFilter({ root: emptyGitIgnoreMatcher() });
    expect(filter.allowsFile('package-lock.json')).toBe(false);
    expect(filter.allowsFile('.DS_Store')).toBe(false);
    expect(filter.allowsFile('src/app.ts')).toBe(true);
  });
});

describe('createSearchFilter: project rules over gitignore', () => {
  it('keeps vendor PHP and drops tests, docs and noise', () => {
    const filter = createSearchFilter({ root: rootWith('vendor/\n'), rules: PHP_VENDOR_RULES });
    expect(filter.allowsDir('vendor')).toBe(true);
    expect(filter.allowsFile('vendor/symfony/http-kernel/HttpKernel.php')).toBe(true);
    expect(filter.allowsFile('vendor/pkg/tests/Foo.php')).toBe(false);
    expect(filter.allowsFile('vendor/pkg/test/Foo.php')).toBe(false);
    expect(filter.allowsFile('vendor/pkg/docs/readme.php')).toBe(false);
    expect(filter.allowsFile('vendor/pkg/migrations/init.php')).toBe(false);
    expect(filter.allowsFile('vendor/pkg/node_modules/x.js')).toBe(false);
    expect(filter.allowsDir('vendor/pkg/.git')).toBe(false);
    expect(filter.allowsDir('vendor/pkg/cache')).toBe(false);
    expect(filter.allowsFile('src/App.php')).toBe(true);
  });

  it('ignores comment lines and lets a later line win', () => {
    const filter = createSearchFilter({
      root: emptyGitIgnoreMatcher(),
      rules: '# src/main.ts\nsrc/secret.ts\n!src/secret.ts\n',
    });
    expect(filter.allowsFile('src/main.ts')).toBe(true);
    expect(filter.allowsFile('src/secret.ts')).toBe(true);
  });

  it('re-includes a gitignored file and still applies a nested ignore when no rule matches', async () => {
    const filter = createSearchFilter({
      root: rootWith('hidden.txt\n'),
      rules: '!hidden.txt\n',
      readText: async () => 'skip.ts\n',
    });
    await filter.enterDir('packages/app', [
      { name: '.gitignore', path: 'packages/app/.gitignore', kind: 'file' },
    ]);
    expect(filter.allowsFile('hidden.txt')).toBe(true);
    expect(filter.allowsFile('packages/app/skip.ts')).toBe(false);
    expect(filter.allowsFile('packages/app/keep.ts')).toBe(true);
  });
});

describe('negationDirPrefixes', () => {
  it('keeps the directory a whitelist has to enter', () => {
    expect(negationDirPrefixes(PHP_VENDOR_RULES)).toContain('vendor');
    expect(negationDirPrefixes('# !dist/**/\n!dist/**/*.map\n')).toContain('dist');
  });
});

describe('withVendorLast', () => {
  const items = [
    { name: 'vendor', kind: 'directory' },
    { name: 'src', kind: 'directory' },
    { name: 'composer.json', kind: 'file' },
  ];

  it('walks the root vendor directory after the rest of the project', () => {
    expect(withVendorLast('', items, true).map((item) => item.name)).toEqual([
      'src',
      'composer.json',
      'vendor',
    ]);
  });

  it('leaves nested listings and ordinary projects alone', () => {
    expect(withVendorLast('src', items, true)).toBe(items);
    expect(withVendorLast('', items, false)).toBe(items);
  });
});

describe('looksBinaryContent', () => {
  it('detects NUL bytes in the leading part of the content', () => {
    expect(looksBinaryContent('ELF\u0000\u0001 binary')).toBe(true);
    expect(looksBinaryContent('plain text\nline 2')).toBe(false);
  });

  it('does not look past the sniff window', () => {
    const text = 'a'.repeat(9_000) + '\u0000';
    expect(looksBinaryContent(text)).toBe(false);
  });
});
