import { describe, expect, it, vi } from 'vitest';
import { sameDirectoryEntry } from './idb';

function handle(result: boolean | 'hang' | 'throw'): FileSystemDirectoryHandle {
  return {
    isSameEntry: () => {
      if (result === 'hang') return new Promise<boolean>(() => {});
      if (result === 'throw') return Promise.reject(new Error('revoked'));
      return Promise.resolve(result);
    },
  } as FileSystemDirectoryHandle;
}

describe('sameDirectoryEntry', () => {
  it('returns the compare result when it settles', async () => {
    await expect(sameDirectoryEntry(handle(true), handle(true), 1000)).resolves.toBe(true);
    await expect(sameDirectoryEntry(handle(false), handle(false), 1000)).resolves.toBe(false);
  });

  it('treats a rejected compare as a different folder', async () => {
    await expect(sameDirectoryEntry(handle('throw'), handle(true), 1000)).resolves.toBe(false);
  });

  it('treats a compare that never settles as a different folder', async () => {
    vi.useFakeTimers();
    const pending = sameDirectoryEntry(handle('hang'), handle(true), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toBe(false);
    vi.useRealTimers();
  });
});
