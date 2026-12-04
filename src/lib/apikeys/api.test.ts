import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiKey, deleteApiKey, listApiKeys } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api keys client', () => {
  it('lists, creates and deletes keys', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ keys: [{ id: '1', name: 'Дом', tariff: 'pro', key: 'ic_abc', created_at: '2026-01-01T00:00:00Z' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '2', name: 'CI', tariff: 'lite', key: 'ic_new', created_at: '2026-01-02T00:00:00Z' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const list = await listApiKeys();
    expect(list).toEqual([
      { id: '1', name: 'Дом', tariff: 'pro', key: 'ic_abc', createdAt: '2026-01-01T00:00:00Z' },
    ]);

    const created = await createApiKey('CI', 'lite');
    expect(created.key).toBe('ic_new');
    expect(created.tariff).toBe('lite');

    await deleteApiKey('2');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const createInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(createInit.method).toBe('POST');
    expect(createInit.credentials).toBe('include');
    expect(String(createInit.body)).toContain('"tariff":"lite"');
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/api/api-keys/2');
  });

  it('raises the api error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify({ error: { code: 'invalid_name', message: 'Укажите название ключа' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    await expect(createApiKey(' ', 'lite')).rejects.toMatchObject({
      name: 'ApiKeysApiError',
      message: 'Укажите название ключа',
      code: 'invalid_name',
      status: 400,
    });
  });
});
