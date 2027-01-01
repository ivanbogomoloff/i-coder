import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async (key: string) => store.get(key) ?? null),
  saveHandleValue: vi.fn(async (key: string, value: unknown) => {
    store.set(key, value);
  }),
}));

vi.mock('../platform/detect', () => ({
  isDesktop: () => false,
}));

import {
  copySshConnectionName,
  loadSshConnections,
  normalizeSshConnections,
  saveSshConnections,
  sshConnections,
} from './connections';
import type { SshConnection } from './types';

function conn(partial: Partial<SshConnection> = {}): SshConnection {
  return {
    id: 'conn-1',
    name: 'Prod',
    protocol: 'sftp',
    host: 'example.test',
    port: 22,
    user: 'deploy',
    auth: 'password',
    password: 'secret',
    keyPath: '',
    passphrase: '',
    remoteRoot: '/var/www',
    mappingEnabled: true,
    localRoot: '',
    ...partial,
  };
}

beforeEach(() => {
  store.clear();
  sshConnections.set([]);
});

describe('ssh connections', () => {
  it('drops invalid rows and keeps a password', () => {
    const got = normalizeSshConnections({
      connections: [
        conn(),
        { id: 'bad id', protocol: 'sftp', name: 'x', host: 'h', port: 22, user: 'u', auth: 'password', remoteRoot: '/' },
        { protocol: 'ftp' },
      ],
    });
    expect(got).toEqual([conn()]);
  });

  it('round-trips through the project key', async () => {
    await saveSshConnections('local:p', [conn({ password: 's3cret' })]);
    sshConnections.set([]);
    await loadSshConnections('local:p');
    const { get } = await import('svelte/store');
    expect(get(sshConnections)[0]?.password).toBe('s3cret');
  });

  it('names copies without collisions', () => {
    expect(copySshConnectionName('Prod', [])).toBe('Prod (copy)');
    expect(copySshConnectionName('Prod', ['Prod (copy)'])).toBe('Prod (copy 2)');
  });
});
