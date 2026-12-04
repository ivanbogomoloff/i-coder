import { get } from 'svelte/store';
import { clearBrowserUrl } from './tab';
import { bindCloseBrowserSession, chatSessions } from '../stores/chat-sessions';
import { dropStaleBrowserTabs, removeBrowserTab } from '../fs/editor';
import { isDesktop } from '../platform/detect';

let installed = false;

/** Drop the Chrome context when its chat tab disappears. */
export function installBrowserSessionCleanup() {
  if (installed) return;
  installed = true;
  dropStaleBrowserTabs(new Set(get(chatSessions).map((session) => session.id)));
  bindCloseBrowserSession((id) => {
    clearBrowserUrl(id);
    removeBrowserTab(id);
    if (!isDesktop()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => {
      void invoke('browser_close_session', { session: id }).catch(() => {});
    });
  });
}
