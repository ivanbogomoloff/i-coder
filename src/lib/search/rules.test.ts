import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_RULES_HELP, maybeAppendPhpRules, searchRules, withPhpVendorRules } from './rules';

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async () => null),
  saveHandleValue: vi.fn(async () => {}),
}));

import { saveHandleValue } from '../fs/idb';

describe('withPhpVendorRules', () => {
  beforeEach(() => {
    searchRules.set({ enabled: true, text: SEARCH_RULES_HELP, customized: false });
    vi.mocked(saveHandleValue).mockClear();
  });

  it('appends the vendor block under the help text once', () => {
    const next = withPhpVendorRules(SEARCH_RULES_HELP);
    expect(next.startsWith(SEARCH_RULES_HELP)).toBe(true);
    expect(next).toContain('# PHP: skip vendor except .php sources.');
    expect(withPhpVendorRules(next)).toBe(next);
  });

  it('does not rewrite rules the user already edited', async () => {
    searchRules.set({ enabled: true, text: SEARCH_RULES_HELP, customized: true });
    await maybeAppendPhpRules('local:1', true);
    expect(get(searchRules).text).toBe(SEARCH_RULES_HELP);
    expect(saveHandleValue).not.toHaveBeenCalled();
  });

  it('saves the PHP block for a Composer project that has not been edited', async () => {
    await maybeAppendPhpRules('local:1', true);
    expect(get(searchRules).text).toContain('!vendor/**/*.php');
    expect(get(searchRules).customized).toBe(false);
    expect(saveHandleValue).toHaveBeenCalledOnce();
  });
});
