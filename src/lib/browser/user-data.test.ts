import { beforeEach, describe, expect, it } from 'vitest';
import { ANONYMOUS_OWNER, LOCAL_OWNER_KEY, clearBrowserStorage, ownerSyncAction } from './user-data';

describe('ownerSyncAction', () => {
  it('claims the first anonymous visit without a wipe', () => {
    expect(ownerSyncAction(null, null)).toBe('claim');
  });

  it('keeps data when the session ends', () => {
    expect(ownerSyncAction('user-a', null)).toBe('keep');
    expect(ownerSyncAction(ANONYMOUS_OWNER, null)).toBe('keep');
  });

  it('keeps data on the first login after anonymous', () => {
    expect(ownerSyncAction(ANONYMOUS_OWNER, 'user-b')).toBe('claim');
    expect(ownerSyncAction(null, 'user-a')).toBe('claim');
  });

  it('wipes when a different user signs in', () => {
    expect(ownerSyncAction('user-a', 'user-b')).toBe('wipe');
  });

  it('keeps data when the same user reloads', () => {
    expect(ownerSyncAction('user-a', 'user-a')).toBe('keep');
    expect(ownerSyncAction(ANONYMOUS_OWNER, null)).toBe('keep');
  });
});

describe('clearBrowserStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('removes every localStorage key', async () => {
    localStorage.setItem('ai-context:project', '{"version":1}');
    localStorage.setItem(LOCAL_OWNER_KEY, 'user-a');
    await clearBrowserStorage();
    expect(localStorage.length).toBe(0);
  });
});
