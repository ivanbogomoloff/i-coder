import { describe, expect, it } from 'vitest';
import { explicitFileMatches, explicitFilePath } from './explicit-path';

const DOC = 'vendor/nikic/php-parser/lib/PhpParser/Comment/Doc.php';

describe('explicitFilePath', () => {
  it('accepts a relative path with an extension', () => {
    expect(explicitFilePath(DOC)).toBe(DOC);
    expect(explicitFilePath(`./${DOC}`)).toBe(DOC);
    expect(explicitFilePath(DOC.replaceAll('/', '\\'))).toBe(DOC);
  });

  it('leaves filenames and directories to the normal search', () => {
    expect(explicitFilePath('Doc.php')).toBeNull();
    expect(explicitFilePath('vendor/nikic/php-parser/lib')).toBeNull();
    expect(explicitFilePath('vendor/nikic/php-parser/lib/')).toBeNull();
    expect(explicitFilePath('foo/.gitignore')).toBeNull();
    expect(explicitFilePath('src/file name.ts')).toBeNull();
  });
});

describe('explicitFileMatches', () => {
  const paths = [
    DOC,
    'vendor/nikic/php-parser/lib/PhpParser/Comment.php',
    'vendor/nikic/php-parser/lib/PhpParser/Node/Arg.php',
    'src/main.ts',
  ];

  it('returns only the file the path names', () => {
    expect(explicitFileMatches(paths, DOC)).toEqual([DOC]);
    expect(explicitFileMatches(paths, 'PhpParser/Comment/Doc.php')).toEqual([DOC]);
    expect(explicitFileMatches(paths, DOC.toUpperCase())).toEqual([DOC]);
  });

  it('returns no hits when that file is absent', () => {
    expect(explicitFileMatches(paths, 'vendor/nikic/php-parser/lib/Missing.php')).toEqual([]);
  });

  it('does not take over a filename query', () => {
    expect(explicitFileMatches(paths, 'Doc.php')).toBeNull();
  });
});
