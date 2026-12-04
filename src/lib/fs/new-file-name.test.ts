import { describe, expect, it } from 'vitest';
import { PLAN_TAB, SETTINGS_TAB } from './editor';
import { fileExtension, isExtensionOnlyName, pickNewFileExtension } from './new-file-name';

const php = Array.from({ length: 8 }, (_, i) => `a${i}.php`);
const md = Array.from({ length: 3 }, (_, i) => `b${i}.md`);

describe('pickNewFileExtension', () => {
  it('picks the extension that appears most often in the folder', () => {
    expect(pickNewFileExtension([...php, ...md], ['notes.md'], 'notes.md')).toBe('php');
  });

  it('breaks a tie with open tabs and ignores virtual tabs', () => {
    const tied = ['a.php', 'b.php', 'c.php', 'd.php', 'a.md', 'b.md', 'c.md', 'd.md'];
    expect(pickNewFileExtension(tied, [SETTINGS_TAB, PLAN_TAB, 'src/page.php'], null)).toBe('php');
  });

  it('uses the active tab when tabs do not break the tie', () => {
    const tied = ['a.php', 'b.php', 'a.ts', 'b.ts'];
    expect(pickNewFileExtension(tied, ['a.php', 'a.ts'], 'a.ts')).toBe('ts');
  });

  it('prefers md when nothing else breaks the tie', () => {
    expect(pickNewFileExtension(['a.php', 'a.md'], [], null)).toBe('md');
  });

  it('falls back to md when the folder has no extensions', () => {
    expect(pickNewFileExtension(['Makefile', '.gitignore'], [], null)).toBe('md');
  });

  it('counts the last segment and ignores case', () => {
    expect(fileExtension('dir/Foo.TEST.TS')).toBe('ts');
    expect(fileExtension('.gitignore')).toBeNull();
    expect(isExtensionOnlyName('.php')).toBe(true);
    expect(isExtensionOnlyName('a.php')).toBe(false);
  });
});
