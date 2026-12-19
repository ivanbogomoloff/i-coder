import { tr } from '../i18n';
import { desktopAuthStateFromLocation } from './api';
import { httpFetch } from '../platform/http';
import { isDesktop } from '../platform/detect';
import { storageGet, storageRemove, storageSet } from '../platform/local-store';
import { markHadSession, refreshAuth } from '../stores/auth';
import { apiBase } from '../types';

const pendingKey = 'icoder-desktop-auth-state';

let pendingState: string | null = null;
let listening = false;
let listenerReady: Promise<void> = Promise.resolve();
let onSignedIn: (() => void) | null = null;
let onError: ((err: unknown) => void) | null = null;

export function setDesktopAuthErrorHandler(handler: (err: unknown) => void) {
  onError = handler;
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function openExternal(url: string): Promise<void> {
  const { openUrl } = await import('@tauri-apps/plugin-opener');
  await openUrl(url);
}

/** Open the system browser on the site login that returns into this app. */
export async function openDesktopLogin(): Promise<void> {
  await listenerReady;
  const state = randomState();
  pendingState = state;
  storageSet(pendingKey, state);
  const url = new URL(`${apiBase()}/desktop-auth`);
  url.searchParams.set('state', state);
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const port = await invoke<number>('listen_desktop_auth');
    url.searchParams.set('port', String(port));
  } catch (err) {
    onError?.(err);
  }
  await openExternal(url.toString());
}

/** Open the site profile in the system browser. */
export async function openDesktopProfile(): Promise<void> {
  await openExternal(`${apiBase()}/profile/`);
}

/** Open the site payments page in the system browser. */
export async function openDesktopPayments(): Promise<void> {
  await openExternal(`${apiBase()}/payments/`);
}

export function startDesktopAuthListener(signedIn?: () => void): void {
  if (!isDesktop() || listening) return;
  listening = true;
  onSignedIn = signedIn ?? null;
  listenerReady = (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<{ code: string; state: string }>('desktop-auth-callback', (event) => {
      void finishDesktopAuth(event.payload.code, event.payload.state);
    });
    const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
    const handle = (urls: string[]) => {
      for (const raw of urls) void acceptDesktopAuthUrl(raw);
    };
    await onOpenUrl(handle);
    const current = await getCurrent();
    if (current?.length) handle(current);
  })();
  void listenerReady.catch((err) => onError?.(err));
}

async function acceptDesktopAuthUrl(raw: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== 'icoder:' || url.hostname !== 'auth') return;
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code') ?? '';
  await finishDesktopAuth(code, state);
}

async function finishDesktopAuth(code: string, state: string): Promise<void> {
  const expected = pendingState ?? storageGet(pendingKey);
  if (!expected || state !== expected || !desktopAuthStateFromLocation(`?desktop_auth=${state}`) || !code) {
    return;
  }
  pendingState = null;
  storageRemove(pendingKey);
  try {
    const res = await httpFetch(`${apiBase()}/api/auth/desktop/exchange`, {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    });
    if (!res.ok) throw new Error(tr('shell.auth.desktopFailed'));
    markHadSession();
    await refreshAuth();
    onSignedIn?.();
  } catch (err) {
    onError?.(err);
  }
}
