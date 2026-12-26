import { afterEach, describe, expect, it, vi } from 'vitest';
import { terminalEnter } from './detect';

describe('terminalEnter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('submits with LF on Unix', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'Macintosh' });
    expect(terminalEnter()).toBe('\n');
  });

  it('submits with CR on Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'Windows' });
    expect(terminalEnter()).toBe('\r');
  });
});
