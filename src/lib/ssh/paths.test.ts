import { describe, expect, it } from 'vitest';
import { isPathInside, mapLocalToRemoteRel, normalizeRelPath } from './paths';

describe('ssh paths', () => {
  it('normalizes and rejects parent segments', () => {
    expect(normalizeRelPath('/src/./app.ts')).toBe('src/app.ts');
    expect(() => normalizeRelPath('src/../secret')).toThrow(/must not contain/);
  });

  it('maps a local root onto the remote tree', () => {
    expect(mapLocalToRemoteRel('app/src/a.ts', 'app')).toBe('src/a.ts');
    expect(mapLocalToRemoteRel('other/a.ts', 'app')).toBeNull();
    expect(mapLocalToRemoteRel('src/a.ts', '')).toBe('src/a.ts');
  });

  it('checks containment', () => {
    expect(isPathInside('app/src', 'app')).toBe(true);
    expect(isPathInside('lib', 'app')).toBe(false);
  });
});
