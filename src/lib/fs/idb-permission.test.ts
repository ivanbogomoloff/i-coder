import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_PERMISSION_DENIED, DirectoryPermissionDenied, ensurePermission, openWithDirectoryPermission } from './idb';

type PermissionResult = 'granted' | 'denied' | 'prompt' | 'hang' | 'throw';

function permissionHandle(query: PermissionResult, request: PermissionResult = 'denied'): FileSystemDirectoryHandle & {
  requested: boolean;
} {
  const handle = {
    requested: false,
    queryPermission: () => {
      if (query === 'hang') return new Promise(() => {});
      if (query === 'throw') return Promise.reject(new Error('query failed'));
      return Promise.resolve(query);
    },
    requestPermission: () => {
      handle.requested = true;
      if (request === 'hang') return new Promise(() => {});
      if (request === 'throw') return Promise.reject(new Error('request failed'));
      return Promise.resolve(request);
    },
  };
  return handle as FileSystemDirectoryHandle & { requested: boolean };
}

const fast = { queryMs: 1000, requestMs: 1000 };

describe('ensurePermission', () => {
  it('returns true when access is already granted', async () => {
    const dir = permissionHandle('granted');
    await expect(ensurePermission(dir, 'readwrite', fast)).resolves.toBe(true);
    expect(dir.requested).toBe(false);
  });

  it('asks for access when the query is not granted', async () => {
    const dir = permissionHandle('prompt', 'granted');
    await expect(ensurePermission(dir, 'readwrite', fast)).resolves.toBe(true);
    expect(dir.requested).toBe(true);
  });

  it('returns false when access is denied', async () => {
    const dir = permissionHandle('prompt', 'denied');
    await expect(ensurePermission(dir, 'readwrite', fast)).resolves.toBe(false);
  });

  it('asks for access when queryPermission never settles', async () => {
    vi.useFakeTimers();
    try {
      const dir = permissionHandle('hang', 'granted');
      const pending = ensurePermission(dir, 'readwrite', fast);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toBe(true);
      expect(dir.requested).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns false when requestPermission never settles', async () => {
    vi.useFakeTimers();
    try {
      const dir = permissionHandle('prompt', 'hang');
      const pending = ensurePermission(dir, 'readwrite', fast);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('openWithDirectoryPermission', () => {
  function requestHandle(request: PermissionResult): FileSystemDirectoryHandle {
    return {
      requestPermission: () => {
        if (request === 'hang') return new Promise(() => {});
        if (request === 'throw') return Promise.reject(new Error('request failed'));
        return Promise.resolve(request);
      },
    } as FileSystemDirectoryHandle;
  }

  it('calls requestPermission before the project open starts', async () => {
    const order: string[] = [];
    const handle = {
      requestPermission: () => {
        order.push('request');
        return Promise.resolve('granted');
      },
    } as FileSystemDirectoryHandle;
    const pending = openWithDirectoryPermission(handle, async () => {
      order.push('open');
      return 'opened';
    });
    expect(order).toEqual(['request']);
    await expect(pending).resolves.toBe('opened');
    expect(order).toEqual(['request', 'open']);
  });

  it('does not open the project when access is denied', async () => {
    let opened = false;
    const error = await openWithDirectoryPermission(requestHandle('denied'), async () => {
      opened = true;
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DirectoryPermissionDenied);
    expect((error as Error).message).toBe(DIRECTORY_PERMISSION_DENIED);
    expect(opened).toBe(false);
  });

  it('does not open the project when the permission request never settles', async () => {
    vi.useFakeTimers();
    try {
      let opened = false;
      const pending = openWithDirectoryPermission(
        requestHandle('hang'),
        async () => {
          opened = true;
        },
        1000,
      );
      const assertion = expect(pending).rejects.toThrow(DIRECTORY_PERMISSION_DENIED);
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(opened).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
