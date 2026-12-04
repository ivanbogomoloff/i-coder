import { describe, expect, it } from 'vitest';
import { columnToCsv, rowsToCsv } from './csv';

describe('db csv', () => {
  it('joins rows with a semicolon and quotes special fields', () => {
    expect(rowsToCsv(['id', 'note'], [['1', 'a;b'], ['2', 'say "hi"']])).toBe(
      'id;note\n1;"a;b"\n2;"say ""hi"""',
    );
  });

  it('joins one column with a semicolon', () => {
    expect(columnToCsv(['ann', 'bo;b', ''])).toBe('ann;"bo;b";');
  });
});
