import { describe, expect, it } from 'vitest';
import { compilePathFilter } from './path-glob';
import { compileTextQuery, matchTextLines, searchTextInContents } from './text-search-matcher';

describe('compileTextQuery', () => {
  it('is case-insensitive until Aa is on', () => {
    const loose = compileTextQuery({ query: 'Needle', caseSensitive: false, wholeWord: false, regex: false });
    expect(loose.ok).toBe(true);
    if (!loose.ok) return;
    expect(loose.re.test('needle')).toBe(true);

    const strict = compileTextQuery({ query: 'Needle', caseSensitive: true, wholeWord: false, regex: false });
    expect(strict.ok).toBe(true);
    if (!strict.ok) return;
    expect(strict.re.test('needle')).toBe(false);
    expect(strict.re.test('Needle')).toBe(true);
  });

  it('matches a whole word and still finds cyrillic literals', () => {
    const word = compileTextQuery({ query: 'needle', caseSensitive: false, wholeWord: true, regex: false });
    expect(word.ok).toBe(true);
    if (!word.ok) return;
    expect(word.re.test('a needle here')).toBe(true);
    word.re.lastIndex = 0;
    expect(word.re.test('needless')).toBe(false);

    const cyr = compileTextQuery({ query: 'привет', caseSensitive: false, wholeWord: true, regex: false });
    expect(cyr.ok).toBe(true);
    if (!cyr.ok) return;
    expect(cyr.re.test('привет')).toBe(true);
  });

  it('uses the query as a regular expression and reports an invalid pattern', () => {
    const re = compileTextQuery({ query: 'nee+dle', caseSensitive: false, wholeWord: false, regex: true });
    expect(re.ok).toBe(true);
    if (!re.ok) return;
    expect(re.re.test('neeedle')).toBe(true);

    const bad = compileTextQuery({ query: '(', caseSensitive: false, wholeWord: false, regex: true });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.length).toBeGreaterThan(0);
  });
});

describe('matchTextLines', () => {
  it('returns every match on a line with UTF-16 columns', () => {
    const compiled = compileTextQuery({ query: 'needle', caseSensitive: false, wholeWord: false, regex: false });
    if (!compiled.ok) throw new Error('query');
    const found = matchTextLines('привет needle and needle\nnext', compiled.re, 10);
    expect(found.limited).toBe(false);
    expect(found.matches).toHaveLength(2);
    expect(found.matches[0]).toMatchObject({ line: 1, column: 7, endColumn: 13, matchStart: 7, matchEnd: 13 });
    expect(found.matches[1]).toMatchObject({ line: 1, column: 18, endColumn: 24 });
    expect(found.matches[0].text.slice(found.matches[0].matchStart, found.matches[0].matchEnd)).toBe('needle');
  });

  it('counts an emoji as two UTF-16 code units', () => {
    const compiled = compileTextQuery({ query: 'needle', caseSensitive: true, wholeWord: false, regex: false });
    if (!compiled.ok) throw new Error('query');
    const found = matchTextLines('a👍b needle', compiled.re, 5);
    expect(found.matches[0].column).toBe(5);
    expect(found.matches[0].endColumn).toBe(11);
  });

  it('clips a long line and keeps the original columns', () => {
    const compiled = compileTextQuery({ query: 'NEEDLE', caseSensitive: true, wholeWord: false, regex: false });
    if (!compiled.ok) throw new Error('query');
    const pad = 'x'.repeat(400);
    const line = `${pad}NEEDLE${pad}`;
    const found = matchTextLines(line, compiled.re, 5);
    expect(found.matches).toHaveLength(1);
    const hit = found.matches[0];
    expect(hit.column).toBe(400);
    expect(hit.endColumn).toBe(406);
    expect(hit.text.length).toBeLessThanOrEqual(240);
    expect(hit.text.slice(hit.matchStart, hit.matchEnd)).toBe('NEEDLE');
  });

  it('skips empty regular-expression matches and honors the limit', () => {
    const compiled = compileTextQuery({ query: 'a*', caseSensitive: true, wholeWord: false, regex: true });
    if (!compiled.ok) throw new Error('query');
    const found = matchTextLines('ba\nba\nba', compiled.re, 2);
    expect(found.matches).toHaveLength(2);
    expect(found.matches.every((hit) => hit.endColumn > hit.column)).toBe(true);
    expect(found.limited).toBe(true);
  });
});

describe('searchTextInContents', () => {
  it('groups matches by file and applies the path filter', () => {
    const compiled = compileTextQuery({ query: 'needle', caseSensitive: false, wholeWord: false, regex: false });
    if (!compiled.ok) throw new Error('query');
    const result = searchTextInContents(
      [
        { path: 'src/b.ts', content: 'needle\n' },
        { path: 'src/a.ts', content: 'nope\nneedle needle\n' },
        { path: 'notes.md', content: 'needle\n' },
      ],
      { re: compiled.re, filter: compilePathFilter('*.ts', ''), maxResults: 10, maxFiles: 10 },
    );
    expect(result.fileCount).toBe(2);
    expect(result.matchCount).toBe(3);
    expect(result.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.truncated).toBe(false);
  });
});
