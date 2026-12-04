import { invoke } from '@tauri-apps/api/core';

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export type DesktopFetchInit = RequestInit & {
  /** Optional outbound HTTP proxy for this request only (HTTP client). */
  proxyUrl?: string;
};

/** Headers for the single native fetch to the Rust loopback. The body is not copied. */
export function loopbackHeaders(
  source: Headers,
  target: string,
  credentials: RequestCredentials,
  redirect: RequestRedirect,
  proxyUrl?: string,
): Headers {
  const headers = new Headers(source);
  headers.delete('content-length');
  headers.set('X-Desktop-Target', target);
  headers.set('X-Desktop-Credentials', credentials);
  headers.set('X-Desktop-Redirect', redirect);
  if (proxyUrl?.trim()) headers.set('X-Desktop-Proxy', proxyUrl.trim());
  else headers.delete('X-Desktop-Proxy');
  return headers;
}

let loopbackPort: Promise<number> | null = null;

function desktopPort(): Promise<number> {
  if (!loopbackPort) {
    loopbackPort = invoke<number>('http_loopback').catch((error: unknown) => {
      loopbackPort = null;
      throw error;
    });
  }
  return loopbackPort;
}

/**
 * Fetch through the local Rust proxy. The webview reads the response as a normal
 * HTTP stream, so SSE is not base64'd through a Tauri channel.
 * Only `X-Desktop-Credentials: include` uses the Rust cookie jar.
 */
export async function desktopFetch(input: RequestInfo | URL, init?: DesktopFetchInit): Promise<Response> {
  const source = input instanceof Request ? input : null;
  const url = requestUrl(input);
  const method = init?.method ?? source?.method ?? 'GET';
  const headers = new Headers(source?.headers);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  const credentials = init?.credentials ?? source?.credentials ?? 'same-origin';
  const redirect = init?.redirect ?? source?.redirect ?? 'follow';
  const signal = init?.signal ?? source?.signal;
  if (signal?.aborted) throw abortError();
  const body = init && 'body' in init ? init.body : (source?.body ?? undefined);
  const proxyUrl = init?.proxyUrl;

  const port = await desktopPort();
  if (signal?.aborted) throw abortError();
  return fetch(`http://127.0.0.1:${port}/`, {
    method,
    headers: loopbackHeaders(headers, url, credentials, redirect, proxyUrl),
    body: body ?? undefined,
    signal,
    credentials: 'omit',
    redirect: 'manual',
  });
}
