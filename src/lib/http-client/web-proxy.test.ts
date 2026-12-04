import { beforeEach, describe, expect, it, vi } from 'vitest';

const { isDesktopMock } = vi.hoisted(() => ({
  isDesktopMock: vi.fn(() => false),
}));

vi.mock('../platform/detect', () => ({
  isDesktop: () => isDesktopMock(),
}));

vi.mock('../types', () => ({
  apiBase: () => 'http://localhost:8787',
}));

import {
  WEB_HTTP_CLIENT_PROXY,
  defaultWebHttpProxy,
  effectiveHttpProxy,
  isIcoderHttpClientProxy,
  resolveHttpClientProxyUrl,
  applyGatewayForwardHeaders,
  isGatewayErrorResponse,
  gatewayErrorMessage,
} from './web-proxy';

describe('web http client proxy helpers', () => {
  beforeEach(() => {
    isDesktopMock.mockReturnValue(false);
  });

  it('defaults to empty when anonymous on web', () => {
    expect(defaultWebHttpProxy(false)).toBe('');
    expect(effectiveHttpProxy(null, null, false)).toBeNull();
  });

  it('defaults to /http-client when authenticated on web', () => {
    expect(defaultWebHttpProxy(true)).toBe(WEB_HTTP_CLIENT_PROXY);
    expect(effectiveHttpProxy('', null, true)).toBe('/http-client');
  });

  it('prefers override and env over web default', () => {
    expect(effectiveHttpProxy('http://custom:1', 'http://env:2', true)).toBe('http://custom:1');
    expect(effectiveHttpProxy(null, 'http://env:2', true)).toBe('http://env:2');
  });

  it('does not default on desktop', () => {
    isDesktopMock.mockReturnValue(true);
    expect(defaultWebHttpProxy(true)).toBe('');
    expect(effectiveHttpProxy(null, null, true)).toBeNull();
  });

  it('detects the icoder gateway path', () => {
    expect(isIcoderHttpClientProxy('/http-client')).toBe(true);
    expect(isIcoderHttpClientProxy('http://localhost:8787/http-client')).toBe(true);
    expect(isIcoderHttpClientProxy('http://proxy.example:8080')).toBe(false);
  });

  it('resolves relative gateway through apiBase', () => {
    expect(resolveHttpClientProxyUrl('/http-client')).toBe('http://localhost:8787/http-client');
  });

  it('moves User-Agent and Cookie onto forward headers', () => {
    const h = new Headers({
      'User-Agent': 'Jet/1',
      Cookie: 'a=1',
      Authorization: 'Bearer x',
    });
    applyGatewayForwardHeaders(h);
    expect(h.get('User-Agent')).toBeNull();
    expect(h.get('Cookie')).toBeNull();
    expect(h.get('X-ICoder-Forward-User-Agent')).toBe('Jet/1');
    expect(h.get('X-ICoder-Forward-Cookie')).toBe('a=1');
    expect(h.get('Authorization')).toBe('Bearer x');
  });

  it('detects gateway error mark', async () => {
    const res = new Response('{"error":{"code":"rate_limit_exceeded","message":"slow down"}}', {
      status: 429,
      headers: { 'X-ICoder-Http-Proxy': '1' },
    });
    expect(isGatewayErrorResponse(res)).toBe(true);
    const msg = await gatewayErrorMessage(res, await res.clone().text());
    expect(msg).toContain('slow down');
    expect(msg).toContain('rate_limit_exceeded');
  });
});
