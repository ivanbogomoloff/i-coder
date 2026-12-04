import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/http', () => ({
  httpFetch: vi.fn(),
}));

const { isDesktopMock, authState } = vi.hoisted(() => ({
  isDesktopMock: vi.fn(() => false),
  authState: { authenticated: false },
}));

vi.mock('../platform/detect', () => ({
  isDesktop: () => isDesktopMock(),
}));

vi.mock('../stores/auth', async () => {
  const { writable, derived } = await import('svelte/store');
  const state = writable({ status: 'anonymous' as const, user: null, usage: null, plan: null });
  return {
    authState: state,
    isAuthenticated: derived(state, () => authState.authenticated),
  };
});

vi.mock('../types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../types')>();
  return {
    ...actual,
    apiBase: () => 'http://localhost:8787',
  };
});

import { httpFetch } from '../platform/http';
import { clearRunHistory, getRunHistory } from './history';
import { parseHttpFile } from './parse';
import { runHttpRequest, runVisibleHttpBlock } from './run';
import { clearFileVars, getFileVars, setFileVars } from './vars';

const fetchMock = vi.mocked(httpFetch);
const projectKey = 'http-pre-script';
const httpFilePath = 'api.http';

const PRE_REQUEST = `
### Patch settings
< {%
const settings = JSON.parse(client.global.get("activitySettings"));
settings.loss_location_id = client.global.get("lossLocationId");
client.global.set("activitySettings", JSON.stringify(settings));
%}
# @name patchActivitySettings
PATCH https://example.test/activities/{{activityId}}
Authorization: Bearer {{accessToken}}
Content-Type: application/json

{{activitySettings}}
`.trim();

describe('runHttpRequest web proxy', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    isDesktopMock.mockReset();
    isDesktopMock.mockReturnValue(false);
    authState.authenticated = false;
    clearFileVars(projectKey, httpFilePath);
  });

  it('sends through /http-client gateway when proxyOverride is set on web', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const [block] = parseHttpFile('GET https://example.test/a\nUser-Agent: Jet/1\nCookie: a=1\n');
    const { result } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: 'http://127.0.0.1:8888',
      proxyOverride: '/http-client',
    });

    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8787/http-client');
    expect(init?.credentials).toBe('include');
    expect(init?.redirect).toBe('manual');
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Target-URL')).toBe('https://example.test/a');
    expect(headers.get('X-ICoder-Forward-User-Agent')).toBe('Jet/1');
    expect(headers.get('X-ICoder-Forward-Cookie')).toBe('a=1');
    expect(headers.get('User-Agent')).toBeNull();
    expect(init?.proxyUrl).toBeUndefined();
  });

  it('uses default /http-client when authenticated and no override', async () => {
    authState.authenticated = true;
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const [block] = parseHttpFile('GET https://example.test/a\n');
    const { result, resolved } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: null,
      proxyOverride: null,
    });
    expect(result.error).toBeNull();
    expect(resolved?.proxy).toBe('/http-client');
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8787/http-client');
  });

  it('surfaces gateway errors marked with X-ICoder-Http-Proxy', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Too many' } }), {
        status: 429,
        headers: { 'X-ICoder-Http-Proxy': '1' },
      }),
    );
    const [block] = parseHttpFile('GET https://example.test/a\n');
    const { result } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: null,
      proxyOverride: '/http-client',
    });
    expect(result.error).toContain('Too many');
    expect(result.error).toContain('rate_limit_exceeded');
    expect(result.status).toBe(429);
  });

  it('passes proxyUrl to httpFetch on desktop', async () => {
    isDesktopMock.mockReturnValue(true);
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const [block] = parseHttpFile('GET https://example.test/a\n');
    const { result } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: null,
      proxyOverride: 'http://proxy.example:8080',
    });

    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/a');
    expect(init?.proxyUrl).toBe('http://proxy.example:8080');
  });
});

describe('runHttpRequest pre-request', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    isDesktopMock.mockReset();
    isDesktopMock.mockReturnValue(false);
    authState.authenticated = false;
    clearFileVars(projectKey, httpFilePath);
  });

  it('substitutes vars written by the pre-request script', async () => {
    setFileVars(projectKey, httpFilePath, {
      activitySettings: JSON.stringify({ a: 1 }),
      lossLocationId: 'cell-9',
    });
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const [block] = parseHttpFile(PRE_REQUEST);
    const { result, resolved } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: { activityId: '42', accessToken: 'tok' },
      envProxy: null,
      proxyOverride: null,
    });

    expect(result.error).toBeNull();
    expect(resolved?.url).toBe('https://example.test/activities/42');
    expect(resolved?.bodyText).toBe(JSON.stringify({ a: 1, loss_location_id: 'cell-9' }));
    expect(getFileVars(projectKey, httpFilePath).activitySettings).toBe(
      JSON.stringify({ a: 1, loss_location_id: 'cell-9' }),
    );
  });

  it('stops before fetch when the pre-request script throws', async () => {
    const text = `
### Bad
< {%
throw new Error("boom");
%}
GET https://example.test/x
`.trim();
    const [block] = parseHttpFile(text);
    const { result } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: null,
      proxyOverride: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.scriptError).toMatch(/boom/);
    expect(result.error).toBeNull();
  });

  it('substitutes request.variables into the body without persisting them', async () => {
    setFileVars(projectKey, httpFilePath, { markingActivityId: 'act-9' });
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const text = `
### # @name cisesInfoOverLimit
< {%
const activityId = client.global.get("markingActivityId");
const cises = Array.from({length: 3}, (_, i) => "CIS-" + i);
request.variables.set("cisesInfoOverLimitBody", JSON.stringify({
  activityId: activityId,
  cises: cises
}));
%}
POST https://example.test/cises-info
Authorization: Bearer {{accessToken}}
Content-Type: application/json

{{cisesInfoOverLimitBody}}
`.trim();
    const [block] = parseHttpFile(text);
    const { result, resolved } = await runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env: { accessToken: 'tok', cisesInfoOverLimitBody: 'from-env' },
      envProxy: null,
      proxyOverride: null,
    });

    expect(result.error).toBeNull();
    expect(resolved?.bodyText).toBe(
      JSON.stringify({ activityId: 'act-9', cises: ['CIS-0', 'CIS-1', 'CIS-2'] }),
    );
    expect(getFileVars(projectKey, httpFilePath)).toEqual({ markingActivityId: 'act-9' });
    expect(getFileVars(projectKey, httpFilePath)).not.toHaveProperty('cisesInfoOverLimitBody');
  });
});

describe('script {{ }} interpolation', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    isDesktopMock.mockReset();
    isDesktopMock.mockReturnValue(false);
    authState.authenticated = false;
    clearFileVars(projectKey, httpFilePath);
  });

  async function run(text: string, env: Record<string, string> = {}) {
    const [block] = parseHttpFile(text.trim());
    return runHttpRequest({
      projectKey,
      httpFilePath,
      block,
      env,
      envProxy: null,
      proxyOverride: null,
    });
  }

  it('interpolates a pre-request string, including quotes in the value', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const { result } = await run(
      `
< {%
client.global.set("who", "{{username}}");
%}
GET https://example.test/users
`,
      { username: 'a"b' },
    );
    expect(result.error).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
    expect(getFileVars(projectKey, httpFilePath).who).toBe('a"b');
  });

  it('does not fetch when a pre-request placeholder is missing', async () => {
    const { result } = await run(`
< {%
const row = rows.find((row) => row.name === "{{username}}");
%}
GET https://example.test/x
`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.error).toBe('Не заданы переменные: username');
    expect(result.scriptError).toBeNull();
  });

  it('ignores a missing placeholder in a pre-request comment', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const { result } = await run(`
< {%
// {{missing}}
client.global.set("ok", "1");
%}
GET https://example.test/x
`);
    expect(result.error).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
    expect(getFileVars(projectKey, httpFilePath).ok).toBe('1');
  });

  it('does not see request.variables written by the same pre-request script', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const { result, resolved } = await run(
      `
< {%
request.variables.set("username", "from-request");
client.global.set("who", "{{username}}");
%}
GET https://example.test/{{username}}
`,
      { username: 'from-env' },
    );
    expect(result.error).toBeNull();
    expect(getFileVars(projectKey, httpFilePath).who).toBe('from-env');
    expect(resolved?.url).toBe('https://example.test/from-request');
  });

  it('interpolates {{ }} in a post-response script', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const { result } = await run(
      `
GET https://example.test/x

> {%
const rows = [{ name: "alice" }, { name: "bob" }];
const row = rows.find((row) => row.name === "{{username}}");
client.global.set("found", row ? row.name : "");
%}
`,
      { username: 'bob' },
    );
    expect(result.status).toBe(200);
    expect(result.error).toBeNull();
    expect(result.scriptError).toBeNull();
    expect(getFileVars(projectKey, httpFilePath).found).toBe('bob');
  });

  it('keeps the response when a post-response placeholder is missing', async () => {
    fetchMock.mockResolvedValue(new Response('body', { status: 200 }));
    const { result } = await run(`
GET https://example.test/x

> {%
client.global.set("found", "{{nope}}");
%}
`);
    expect(result.status).toBe(200);
    expect(result.bodyText).toBe('body');
    expect(result.error).toBeNull();
    expect(result.scriptError).toBe('Не заданы переменные: nope');
    expect(getFileVars(projectKey, httpFilePath)).not.toHaveProperty('found');
  });

  it('lets a post-response script read request.variables from the pre-request script', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const { result } = await run(`
< {%
request.variables.set("username", "carol");
%}
GET https://example.test/x

> {%
client.global.set("who", "{{username}}");
%}
`);
    expect(result.error).toBeNull();
    expect(result.scriptError).toBeNull();
    expect(getFileVars(projectKey, httpFilePath).who).toBe('carol');
  });
});

describe('runVisibleHttpBlock', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    isDesktopMock.mockReset();
    isDesktopMock.mockReturnValue(false);
    authState.authenticated = false;
    clearFileVars(projectKey, httpFilePath);
    clearRunHistory(httpFilePath);
  });

  it('replaces the pending history row', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const [block] = parseHttpFile('GET https://example.test/a\n');
    const result = await runVisibleHttpBlock({
      projectKey,
      httpFilePath,
      block,
      env: {},
      envProxy: null,
      proxyOverride: null,
    });
    expect(result.pending).toBe(false);
    expect(result.status).toBe(200);
    const hist = getRunHistory(httpFilePath);
    expect(hist.items).toHaveLength(1);
    expect(hist.items[0]?.id).toBe(result.id);
  });
});
