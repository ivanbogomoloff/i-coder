import { describe, expect, it } from 'vitest';
import { isRemoteTab, remoteTabBaseName, remoteTabId, remoteTabRef } from './tab';

describe('remote tabs', () => {
  it('round-trips connection id and relative path', () => {
    const id = remoteTabId('conn-1', 'src/app.ts');
    expect(isRemoteTab(id)).toBe(true);
    expect(remoteTabRef(id)).toEqual({ connectionId: 'conn-1', relPath: 'src/app.ts' });
    expect(remoteTabBaseName(id)).toBe('app.ts');
  });

  it('rejects local paths', () => {
    expect(isRemoteTab('src/app.ts')).toBe(false);
    expect(remoteTabRef('src/app.ts')).toBeNull();
  });
});
