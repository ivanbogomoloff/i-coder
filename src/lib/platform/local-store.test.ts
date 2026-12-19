import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

vi.mock('./detect', () => ({
  isDesktop: () => true,
}));

import {
  desktopHandleGet,
  desktopHandleSet,
  hydrateDesktopLocalStore,
  storageGet,
  storageSet,
} from './local-store';

describe('desktop local store', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
  });

  it('loads the sqlite snapshot before reads', async () => {
    invoke.mockResolvedValueOnce([['ai-coder:settings', '{"version":1}']]);
    await hydrateDesktopLocalStore();
    expect(invoke).toHaveBeenCalledWith('local_kv_dump', undefined);
    expect(storageGet('ai-coder:settings')).toBe('{"version":1}');
  });

  it('writes settings through sqlite commands', async () => {
    invoke.mockResolvedValueOnce([]);
    await hydrateDesktopLocalStore();
    storageSet('ai-context:had-session', '1');
    expect(storageGet('ai-context:had-session')).toBe('1');
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('local_kv_set', {
        key: 'ai-context:had-session',
        value: '1',
      });
    });
  });

  it('stores project handle values as json', async () => {
    invoke.mockResolvedValueOnce([]);
    await hydrateDesktopLocalStore();
    await desktopHandleSet('automationPrefs:local:1', { enabled: true });
    expect(await desktopHandleGet('automationPrefs:local:1')).toEqual({ enabled: true });
    expect(invoke).toHaveBeenCalledWith('local_kv_set', {
      key: 'handle:automationPrefs:local:1',
      value: '{"enabled":true}',
    });
  });
});
