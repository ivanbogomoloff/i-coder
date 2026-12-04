import { writable } from 'svelte/store';
import { ui } from '../stores/app';

/** Virtual editor tab prefix. A chat browser tab is `__browser__:<sessionId>`. */
export const BROWSER_TAB = '__browser__';

export const browserUrls = writable<Record<string, string>>({});

export function setBrowserUrl(sessionId: string, url: string) {
  if (!sessionId) return;
  browserUrls.update((map) => (map[sessionId] === url ? map : { ...map, [sessionId]: url }));
}

export function clearBrowserUrl(sessionId: string) {
  browserUrls.update((map) => {
    if (!(sessionId in map)) return map;
    const next = { ...map };
    delete next[sessionId];
    return next;
  });
}

/** Bumps after the native webview is created or navigated, so the tab can measure itself. */
export const browserEpoch = writable(0);

export function browserTabId(sessionId: string): string {
  return `${BROWSER_TAB}:${sessionId}`;
}

export function browserTabSessionId(path: string | null | undefined): string | null {
  if (!path?.startsWith(`${BROWSER_TAB}:`)) return null;
  const id = path.slice(BROWSER_TAB.length + 1);
  return id || null;
}

export function isBrowserTab(path: string | null | undefined): boolean {
  return path === BROWSER_TAB || !!browserTabSessionId(path);
}

export function openBrowserTab(sessionId: string) {
  if (!sessionId) return;
  const tab = browserTabId(sessionId);
  ui.update((u) => {
    const withoutLegacy = u.openTabs.filter((path) => path !== BROWSER_TAB);
    return {
      ...u,
      editorVisible: true,
      focusedPane: 'main',
      activeTab: tab,
      openTabs: withoutLegacy.includes(tab) ? withoutLegacy : [...withoutLegacy, tab],
    };
  });
}

export function noteBrowserOpened() {
  browserEpoch.update((n) => n + 1);
}
