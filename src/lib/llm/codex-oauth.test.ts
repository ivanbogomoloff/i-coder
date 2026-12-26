import { describe, expect, it, vi } from 'vitest';
import { mapCodexError } from './codex-oauth';

vi.mock('../platform/detect', () => ({
  isDesktop: () => false,
}));

describe('mapCodexError', () => {
  it('translates known desktop error codes', () => {
    expect(mapCodexError('node_missing').message.length).toBeGreaterThan(0);
    expect(mapCodexError(new Error('login_timeout')).message).not.toBe('login_timeout');
  });

  it('keeps unknown errors', () => {
    expect(mapCodexError(new Error('boom')).message).toBe('boom');
  });
});
