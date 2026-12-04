import { isDesktop } from './detect';
import type { DesktopFetchInit } from './http-desktop';

/** Browser `fetch` on the web. Inside Tauri, the Rust HTTP client (cookie jar + streamed body). */
export async function httpFetch(input: RequestInfo | URL, init?: DesktopFetchInit): Promise<Response> {
  if (!isDesktop()) return fetch(input, init);
  const { desktopFetch } = await import('./http-desktop');
  return desktopFetch(input, init);
}
