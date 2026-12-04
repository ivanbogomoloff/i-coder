import { get } from 'svelte/store';
import { tr } from '../i18n';
import { isAuthenticated } from '../stores/auth';
import { isDesktop } from '../platform/detect';
import { apiBase } from '../types';

/** Relative path shown in the Proxy field and used as the web gateway. */
export const WEB_HTTP_CLIENT_PROXY = '/http-client';

const FWD_UA = 'X-ICoder-Forward-User-Agent';
const FWD_COOKIE = 'X-ICoder-Forward-Cookie';
const PROXY_MARK = 'X-ICoder-Http-Proxy';

/** Default proxy for the web HTTP client when the user is signed in. */
export function defaultWebHttpProxy(authenticated = get(isAuthenticated)): string {
  if (isDesktop()) return '';
  return authenticated ? WEB_HTTP_CLIENT_PROXY : '';
}

/**
 * Toolbar override, then env `proxy`, then web default `/http-client` when signed in.
 * Desktop has no automatic default (only override / env).
 */
export function effectiveHttpProxy(
  proxyOverride: string | null | undefined,
  envProxy: string | null | undefined,
  authenticated = get(isAuthenticated),
): string | null {
  const override = proxyOverride?.trim() || '';
  if (override) return override;
  const fromEnv = envProxy?.trim() || '';
  if (fromEnv) return fromEnv;
  const webDefault = defaultWebHttpProxy(authenticated);
  return webDefault || null;
}

/** True when this proxy is the i-coder authenticated HTTP client gateway. */
export function isIcoderHttpClientProxy(proxy: string): boolean {
  const p = proxy.trim().replace(/\/$/, '') || '';
  if (!p) return false;
  if (p === WEB_HTTP_CLIENT_PROXY) return true;
  try {
    const u = new URL(p, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    return u.pathname.replace(/\/$/, '') === WEB_HTTP_CLIENT_PROXY;
  } catch {
    return false;
  }
}

/**
 * Absolute URL to fetch for a gateway proxy.
 * Relative `/http-client` on Vite :5173 must go to the local proxy (:8787), not Vite.
 */
export function resolveHttpClientProxyUrl(proxy: string): string {
  const trimmed = proxy.trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/$/, '');
  const path = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (isIcoderHttpClientProxy(path)) {
    return `${apiBase()}${WEB_HTTP_CLIENT_PROXY}`;
  }
  if (typeof window !== 'undefined') {
    return `${window.location.origin}${path}`.replace(/\/$/, '');
  }
  return path;
}

/** Move forbidden browser headers onto forward headers for the gateway. */
export function applyGatewayForwardHeaders(headers: Headers): void {
  const ua = headers.get('User-Agent');
  if (ua) {
    headers.set(FWD_UA, ua);
    headers.delete('User-Agent');
  }
  const cookie = headers.get('Cookie');
  if (cookie) {
    headers.set(FWD_COOKIE, cookie);
    headers.delete('Cookie');
  }
}

export function isGatewayErrorResponse(res: Response): boolean {
  return res.headers.get(PROXY_MARK) === '1';
}

export async function gatewayErrorMessage(res: Response, bodyText: string): Promise<string> {
  try {
    const json = JSON.parse(bodyText) as { error?: { message?: string; code?: string } };
    if (json.error?.message) {
      const code = json.error.code ? ` (${json.error.code})` : '';
      return tr('modules.http.proxyError', { message: json.error.message, code });
    }
  } catch {
    /* ignore */
  }
  return tr('modules.http.proxyStatus', { status: res.status, statusText: res.statusText }).trim();
}
