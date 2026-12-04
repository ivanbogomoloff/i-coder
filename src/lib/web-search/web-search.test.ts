import { describe, expect, it, vi } from 'vitest';

vi.mock('../platform/http', () => ({
  httpFetch: vi.fn(),
}));

import { httpFetch } from '../platform/http';
import { normalizeWebSearchHits } from './hits';
import { httpJsonWebSearchProvider } from './http-json';
import { resolveActiveProvider } from './registry';
import { normalizeWebSearchSettings } from './settings';
import { BUILTIN_WEB_SEARCH_ID, defaultWebSearchSettings, type WebSearchSettings } from './types';

const httpFetchMock = vi.mocked(httpFetch);

describe('normalizeWebSearchSettings', () => {
  it('turns search on for desktop until the user sets the switch', () => {
    expect(normalizeWebSearchSettings(undefined)).toEqual(defaultWebSearchSettings());
    expect(normalizeWebSearchSettings(undefined, true).enabled).toBe(true);
    expect(normalizeWebSearchSettings({ enabled: false }, true)).toMatchObject({
      enabled: true,
      userSet: false,
      builtinEngine: 'google',
    });
    expect(normalizeWebSearchSettings({ enabled: false, userSet: true }, true).enabled).toBe(false);
    expect(normalizeWebSearchSettings({ builtinEngine: 'mail' }).builtinEngine).toBe('google');
    expect(normalizeWebSearchSettings({ builtinEngine: 'yandex' }).builtinEngine).toBe('yandex');
  });

  it('keeps a valid custom provider and drops a broken one', () => {
    const settings = normalizeWebSearchSettings({
      enabled: true,
      activeProviderId: 'brave',
      providers: [
        {
          id: 'brave',
          label: 'Brave',
          kind: 'http_json',
          endpoint: 'https://search.example/q={query}',
          apiKey: 'secret',
          enabled: true,
        },
        { id: 'builtin', label: 'nope', kind: 'http_json', endpoint: 'https://x', enabled: true },
        { id: 'bad', label: 'Bad', kind: 'script', endpoint: 'ftp://no', enabled: true },
      ],
    });
    expect(settings.providers.map((item) => item.id)).toEqual(['brave']);
    expect(settings.activeProviderId).toBe('brave');
    expect(settings.providers[0].apiKey).toBe('secret');
  });
});

describe('normalizeWebSearchHits', () => {
  it('reads results and items, and skips rows without an http url', () => {
    expect(
      normalizeWebSearchHits({
        results: [
          { title: 'A', link: 'https://a.test', description: 'snippet' },
          { title: 'skip', url: '/relative' },
        ],
      }),
    ).toEqual([{ title: 'A', url: 'https://a.test', snippet: 'snippet' }]);
  });
});

describe('resolveActiveProvider', () => {
  const base: WebSearchSettings = {
    enabled: true,
    userSet: true,
    activeProviderId: BUILTIN_WEB_SEARCH_ID,
    builtinEngine: 'google',
    providers: [
      {
        id: 'brave',
        label: 'Brave',
        kind: 'http_json',
        endpoint: 'https://search.example/?q={query}',
        enabled: true,
      },
    ],
  };

  it('uses builtin only when that id is active', () => {
    expect(resolveActiveProvider(base)?.id).toBe(BUILTIN_WEB_SEARCH_ID);
  });

  it('uses the custom provider instead of builtin', () => {
    expect(resolveActiveProvider({ ...base, activeProviderId: 'brave' })?.id).toBe('brave');
  });

  it('does not fall back when the custom provider is missing or disabled', () => {
    expect(resolveActiveProvider({ ...base, activeProviderId: 'missing' })).toBeNull();
    const disabled = {
      ...base,
      activeProviderId: 'brave',
      providers: [{ ...base.providers[0], enabled: false }],
    };
    expect(resolveActiveProvider(disabled)).toBeNull();
  });
});

describe('httpJsonWebSearchProvider', () => {
  it('GETs a templated endpoint and POSTs otherwise', async () => {
    httpFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ title: 'A', url: 'https://a.test', snippet: 's' }]), { status: 200 }),
    );
    const templated = httpJsonWebSearchProvider({
      id: 'brave',
      label: 'Brave',
      kind: 'http_json',
      endpoint: 'https://search.example/?q={query}',
      apiKey: 'k',
      enabled: true,
    });
    await expect(templated.search('rust lang')).resolves.toEqual([
      { title: 'A', url: 'https://a.test', snippet: 's' },
    ]);
    const [url, init] = httpFetchMock.mock.calls[0];
    expect(url).toBe('https://search.example/?q=rust%20lang');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer k');

    httpFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const posted = httpJsonWebSearchProvider({
      id: 'post',
      label: 'Post',
      kind: 'http_json',
      endpoint: 'https://search.example/search',
      enabled: true,
    });
    await posted.search('go');
    expect(httpFetchMock.mock.calls[1][1]?.method).toBe('POST');
    expect(httpFetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify({ query: 'go' }));
  });
});
