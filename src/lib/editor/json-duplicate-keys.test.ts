import { describe, expect, it } from 'vitest';
import { findDuplicateJsonKeys } from './json-duplicate-keys';

describe('findDuplicateJsonKeys', () => {
  it('flags the second and third copy of a key', () => {
    const text = '{"a":1,"a":2,"a":3}';
    const errors = findDuplicateJsonKeys(text);
    expect(errors.map((e) => text.slice(e.from, e.to))).toEqual(['"a"', '"a"']);
    expect(errors.map((e) => e.message)).toEqual(['Дублируется ключ «a»', 'Дублируется ключ «a»']);
    expect(errors[0].from).toBe(text.indexOf('"a":2'));
    expect(errors[1].from).toBe(text.lastIndexOf('"a"'));
  });

  it('allows the same key in a nested object', () => {
    expect(findDuplicateJsonKeys('{"a":{"a":1}}')).toEqual([]);
  });

  it('flags a duplicate inside a nested object only', () => {
    const text = '{"a":{"b":1,"b":2},"a":3}';
    const errors = findDuplicateJsonKeys(text);
    expect(errors.map((e) => text.slice(e.from, e.to))).toEqual(['"a"', '"b"']);
    expect(errors[0].message).toBe('Дублируется ключ «a»');
    expect(errors[1].message).toBe('Дублируется ключ «b»');
    expect(errors[0].from).toBe(text.lastIndexOf('"a"'));
    expect(errors[1].from).toBe(text.lastIndexOf('"b"'));
  });

  it('treats a unicode escape as the same key', () => {
    const text = '{"a":1,"\\u0061":2}';
    const errors = findDuplicateJsonKeys(text);
    expect(errors).toHaveLength(1);
    expect(text.slice(errors[0].from, errors[0].to)).toBe('"\\u0061"');
    expect(errors[0].message).toBe('Дублируется ключ «a»');
  });

  it('accepts an empty object', () => {
    expect(findDuplicateJsonKeys('{}')).toEqual([]);
  });

  it('allows the same key in different array elements', () => {
    expect(findDuplicateJsonKeys('[{"a":1},{"a":2}]')).toEqual([]);
  });

  it('still flags a duplicate when a comma is missing', () => {
    const text = '{"a":1 "a":2}';
    const errors = findDuplicateJsonKeys(text);
    expect(errors).toHaveLength(1);
    expect(text.slice(errors[0].from, errors[0].to)).toBe('"a"');
    expect(errors[0].from).toBe(text.lastIndexOf('"a"'));
  });

  it('reads keys from a parallel string of the same length', () => {
    const parsed = '{"______":1,"______":2}';
    const keys = '{"{{aa}}":1,"{{bb}}":2}';
    expect(parsed).toHaveLength(keys.length);
    expect(findDuplicateJsonKeys(parsed, keys)).toEqual([]);
    expect(findDuplicateJsonKeys(parsed)).toHaveLength(1);
  });
});
