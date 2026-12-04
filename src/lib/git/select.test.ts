import { describe, expect, it } from 'vitest';
import { useNativeGit } from './backend';

describe('useNativeGit', () => {
  it('uses system git only for a desktop folder when git exists', () => {
    expect(
      useNativeGit({
        desktop: true,
        backend: 'native',
        rootPath: '/work/app',
        gitAvailable: true,
      }),
    ).toBe(true);
  });

  it('keeps the browser and cloud projects on isomorphic-git', () => {
    expect(
      useNativeGit({ desktop: false, backend: 'fsa', rootPath: undefined, gitAvailable: true }),
    ).toBe(false);
    expect(
      useNativeGit({ desktop: false, backend: 'native', rootPath: '/work/app', gitAvailable: true }),
    ).toBe(false);
    expect(
      useNativeGit({ desktop: true, backend: 'idb', rootPath: undefined, gitAvailable: true }),
    ).toBe(false);
    expect(
      useNativeGit({ desktop: true, backend: 'native', rootPath: '/work/app', gitAvailable: false }),
    ).toBe(false);
    expect(
      useNativeGit({ desktop: true, backend: 'native', rootPath: '', gitAvailable: true }),
    ).toBe(false);
  });
});
