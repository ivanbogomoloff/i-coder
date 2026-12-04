import { describe, expect, it } from 'vitest';
import { buildStrictRegex, extractSnippet } from './snippet';

describe('buildStrictRegex', () => {
  it('matches a whole identifier and skips longer names', () => {
    const re = buildStrictRegex('myFunction');
    expect(re.test('function myFunction()')).toBe(true);
    expect(re.test('myFunction(player);')).toBe(true);
    expect(re.test('enemyMyFunction')).toBe(false);
    expect(re.test('myFunctionCall')).toBe(false);
    expect(re.test('MYFUNCTION')).toBe(true);
  });

  it('treats the query as a literal', () => {
    const re = buildStrictRegex('foo.bar');
    expect(re.test('foo.bar')).toBe(true);
    expect(re.test('fooXbar')).toBe(false);
    expect(re.test('xfoo.bar')).toBe(false);
  });

  it('escapes operators and keeps boundaries only on word edges', () => {
    const plus = buildStrictRegex('a+b');
    expect(plus.test('a+b')).toBe(true);
    expect(plus.test('aabb')).toBe(false);
    expect(plus.test('xa+b')).toBe(false);

    const eq = buildStrictRegex('===');
    expect(eq.test('a === b')).toBe(true);
    expect(eq.test('a == b')).toBe(false);
  });
});

describe('extractSnippet', () => {
  it('returns up to 10 lines around the match', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
    lines[9] = 'call myFunction()';
    const snip = extractSnippet(lines.join('\n'), buildStrictRegex('myFunction'));
    expect(snip?.line).toBe(10);
    expect(snip?.snippet.map((row) => row.line)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(snip?.snippet[4]?.text).toContain('myFunction');
    expect(snip?.preview).toContain('myFunction');
  });

  it('ignores matches that are only part of a longer word', () => {
    const content = ['enemyMyFunction', 'myFunctionCall', 'const myFunction = 1'].join('\n');
    const snip = extractSnippet(content, buildStrictRegex('myFunction'));
    expect(snip?.line).toBe(3);
    expect(snip?.snippet.map((row) => row.text)).toEqual([
      'enemyMyFunction',
      'myFunctionCall',
      'const myFunction = 1',
    ]);
  });

  it('pads toward the end when the match is near the start', () => {
    const content = ['myFunction', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].join('\n');
    const snip = extractSnippet(content, 'myFunction');
    expect(snip?.line).toBe(1);
    expect(snip?.snippet).toHaveLength(10);
    expect(snip?.snippet[0]?.line).toBe(1);
    expect(snip?.snippet[9]?.line).toBe(10);
  });

  it('pads toward the start when the match is near the end', () => {
    const content = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'myFunction'].join('\n');
    const snip = extractSnippet(content, buildStrictRegex('myFunction'));
    expect(snip?.line).toBe(11);
    expect(snip?.snippet.map((row) => row.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('matches a plain string without case', () => {
    const snip = extractSnippet('alpha\nFindMe\nomega', 'findme');
    expect(snip?.line).toBe(2);
    expect(snip?.snippet).toHaveLength(3);
  });

  it('returns null when nothing matches', () => {
    expect(extractSnippet('enemyMyFunction', buildStrictRegex('myFunction'))).toBeNull();
    expect(extractSnippet('alpha', '')).toBeNull();
  });
});
