import { describe, expect, it } from 'vitest';
import { chooseRestoreTarget } from './restore-target';

describe('chooseRestoreTarget', () => {
  it('reopens an unsaved in-browser project when nothing else is current', () => {
    expect(
      chooseRestoreTarget({
        hasLocalHandle: false,
        hasCloudSession: false,
        authenticated: false,
        hasMemorySession: true,
      }),
    ).toBe('memory');
  });

  it('prefers a local folder and a cloud project over the in-browser project', () => {
    expect(
      chooseRestoreTarget({
        hasLocalHandle: true,
        hasCloudSession: true,
        authenticated: true,
        hasMemorySession: true,
      }),
    ).toBe('local');
    expect(
      chooseRestoreTarget({
        hasLocalHandle: false,
        hasCloudSession: true,
        authenticated: true,
        hasMemorySession: true,
      }),
    ).toBe('cloud');
  });

  it('does not fall back to the in-browser project when cloud auth is missing', () => {
    expect(
      chooseRestoreTarget({
        hasLocalHandle: false,
        hasCloudSession: true,
        authenticated: false,
        hasMemorySession: true,
      }),
    ).toBe('none');
  });

  it('stays on the welcome screen when no session exists', () => {
    expect(
      chooseRestoreTarget({
        hasLocalHandle: false,
        hasCloudSession: false,
        authenticated: true,
        hasMemorySession: false,
      }),
    ).toBe('none');
  });
});
