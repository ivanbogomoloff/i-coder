import { describe, expect, it } from 'vitest';
import { completionDetail } from './completion';

describe('completionDetail', () => {
  it('prefers the namespace path over detail', () => {
    expect(
      completionDetail({
        detail: 'class',
        labelDetails: { description: 'Symfony\\Component\\HttpFoundation' },
      }),
    ).toBe('Symfony\\Component\\HttpFoundation');
  });

  it('falls back to detail when the path is missing or blank', () => {
    expect(completionDetail({ detail: 'string', labelDetails: { description: '  ' } })).toBe('string');
    expect(completionDetail({ detail: 'int' })).toBe('int');
  });

  it('returns nothing when the server sent no path and no detail', () => {
    expect(completionDetail({})).toBeUndefined();
    expect(completionDetail({ detail: '   ', labelDetails: { description: '' } })).toBeUndefined();
  });
});
