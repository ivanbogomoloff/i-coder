import { describe, expect, it } from 'vitest';
import { formatDbResultForModel } from './agent-run';

describe('formatDbResultForModel', () => {
  it('prints the semicolon table from the database prompt', () => {
    expect(
      formatDbResultForModel({
        columns: ['n'],
        rows: [['42']],
        truncated: false,
        affected: null,
      }),
    ).toBe('columns: n\nrows: 1\ntruncated: false\naffected: null\nn\n42');
  });
});
