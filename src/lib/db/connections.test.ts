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

import { copyConnectionName, dbConnections, loadDbConnections, normalizeDbConnections, saveDbConnections } from './connections';
import type { DbConnection } from './types';

function conn(partial: Partial<DbConnection> = {}): DbConnection {
  return {
    id: 'conn-1',
    name: 'Local',
    engine: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    user: 'app',
    password: 'secret',
    database: 'app',
    ssl: false,
    ...partial,
  };
}

beforeEach(() => {
  store.clear();
  dbConnections.set([]);
});

describe('db connections', () => {
  it('drops invalid rows and keeps a password', () => {
    const got = normalizeDbConnections({
      connections: [conn(), { id: 'bad id', engine: 'postgresql', name: 'x', host: 'h', port: 1, user: 'u', database: 'd' }, { engine: 'sqlite' }],
    });
    expect(got).toEqual([conn()]);
  });

  it('round-trips through the project key', async () => {
    await saveDbConnections('local:p', [conn({ password: 's3cret' })]);
    dbConnections.set([]);
    await loadDbConnections('local:p');
    expect(dbConnections).toBeTruthy();
    const { get } = await import('svelte/store');
    expect(get(dbConnections)[0]?.password).toBe('s3cret');
  });

  it('names copies without collisions', () => {
    expect(copyConnectionName('Local', [])).toBe('Local (копия)');
    expect(copyConnectionName('Local', ['Local (копия)'])).toBe('Local (копия 2)');
    expect(copyConnectionName('Local', ['Local (копия)', 'Local (копия 2)'])).toBe('Local (копия 3)');
  });
});
