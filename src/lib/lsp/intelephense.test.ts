import { describe, expect, it } from 'vitest';
import { intelephensePhpVersionParams } from './intelephense';

describe('intelephensePhpVersionParams', () => {
  it('builds intelephense.environment.phpVersion', () => {
    expect(intelephensePhpVersionParams('8.2')).toEqual({
      settings: { intelephense: { environment: { phpVersion: '8.2.0' } } },
    });
  });

  it('sends nothing for the server default', () => {
    expect(intelephensePhpVersionParams('')).toBeNull();
    expect(intelephensePhpVersionParams('latest')).toBeNull();
  });
});
