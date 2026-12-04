import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchLspManifest, parseManifestEntry } from './manifest';

const httpFetchMock = vi.hoisted(() => vi.fn());
vi.mock('../platform/http', () => ({ httpFetch: httpFetchMock }));

const SHA = 'a'.repeat(64);

function row(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'gopls-v0.18.1-darwin-x64',
    key: 'go',
    version: 'v0.18.1',
    platform: 'darwin-x64',
    url: '/api/v1/lsp/artifacts/gopls-v0.18.1-darwin-x64',
    sha256: SHA,
    size: 9700430,
    command: 'gopls',
    args: [],
    runtime: null,
    sourceUrl: 'https://pkg.go.dev/golang.org/x/tools/gopls',
    license: 'BSD-3-Clause',
    ...extra,
  };
}

describe('fetchLspManifest', () => {
  beforeEach(() => {
    httpFetchMock.mockReset();
  });

  it('sends the session cookie (credentials include) so the desktop bridge forwards it', async () => {
    httpFetchMock.mockResolvedValue(
      new Response(JSON.stringify({ entries: [row({ format: 'tar.gz' })] }), { status: 200 }),
    );
    const entries = await fetchLspManifest('darwin-x64');
    expect(entries).toHaveLength(1);
    const [url, init] = httpFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/lsp/manifest?platform=darwin-x64');
    expect(init.credentials).toBe('include');
  });

  it('throws on 401 instead of returning an empty list', async () => {
    httpFetchMock.mockResolvedValue(new Response('{}', { status: 401 }));
    await expect(fetchLspManifest('darwin-x64')).rejects.toThrow('401');
  });
});

describe('parseManifestEntry', () => {
  it('keeps the archive format sent by the backend', () => {
    expect(parseManifestEntry(row({ format: 'tar.gz' }))?.format).toBe('tar.gz');
    expect(parseManifestEntry(row({ format: 'zip' }))?.format).toBe('zip');
    expect(parseManifestEntry(row({ format: 'file' }))?.format).toBe('file');
  });

  it('falls back to a single file for missing or unknown format', () => {
    expect(parseManifestEntry(row())?.format).toBe('file');
    expect(parseManifestEntry(row({ format: 'rar' }))?.format).toBe('file');
  });

  it('makes the url absolute against the API base', () => {
    const entry = parseManifestEntry(row({ format: 'tar.gz' }));
    expect(entry?.url).toMatch(/\/api\/v1\/lsp\/artifacts\/gopls-v0\.18\.1-darwin-x64$/);
    expect(entry?.url.startsWith('http')).toBe(true);
  });

  it('drops rows without a valid sha256 or command', () => {
    expect(parseManifestEntry(row({ sha256: 'xyz' }))).toBeNull();
    expect(parseManifestEntry(row({ command: '' }))).toBeNull();
    expect(parseManifestEntry(null)).toBeNull();
  });
});
