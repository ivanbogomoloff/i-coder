import { describe, expect, it } from 'vitest';
import { branchFromOriginHead } from './origin-head';

describe('branchFromOriginHead', () => {
  it('reads the short name from origin/HEAD', () => {
    expect(branchFromOriginHead('ref: refs/remotes/origin/main\n')).toBe('main');
    expect(branchFromOriginHead('ref: refs/remotes/origin/release/1.0')).toBe('release/1.0');
  });

  it('rejects anything that is not origin HEAD', () => {
    expect(branchFromOriginHead('ref: refs/heads/main')).toBeNull();
    expect(branchFromOriginHead('ref: refs/remotes/origin/')).toBeNull();
    expect(branchFromOriginHead('ref: refs/remotes/origin/../main')).toBeNull();
    expect(branchFromOriginHead('')).toBeNull();
  });
});
