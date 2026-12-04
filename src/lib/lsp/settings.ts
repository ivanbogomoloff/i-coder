import { tr } from '../i18n';

/**
 * Global LSP connections (`UiState.lsp`). Activation per project lives in IndexedDB (`prefs.ts`).
 *
 * - `custom`: user's own `wss://` address. Works in web and desktop.
 * - `builtin`: desktop only. Official server downloaded from the backend manifest into app data.
 * - `path`: desktop only. Server found in the user's PATH (or picked by the user) and probed.
 */

export type LspMode = 'custom' | 'builtin' | 'path';

export type LspConnection = {
  /** Whether the user enabled this language for use at all (global switch). */
  enabled: boolean;
  mode: LspMode;
  /** `wss://` (or `ws://` for local dev) address when mode is `custom`. */
  url: string;
  /** Path of the binary chosen from PATH or picked by the user (desktop, mode `path`). */
  path: string;
  /** Version reported by the last successful self-check. */
  version: string;
  /** Self-check status captured when the dialog was saved last. */
  checked: boolean;
};

export type LspSettings = Record<string, LspConnection>;

export function defaultLspConnection(): LspConnection {
  return { enabled: false, mode: 'custom', url: '', path: '', version: '', checked: false };
}

const MODES: readonly LspMode[] = ['custom', 'builtin', 'path'];

export function normalizeLspSettings(raw: unknown): LspSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: LspSettings = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !value || typeof value !== 'object') continue;
    const rec = value as Record<string, unknown>;
    const mode = MODES.includes(rec.mode as LspMode) ? (rec.mode as LspMode) : 'custom';
    out[id] = {
      enabled: rec.enabled === true,
      mode,
      url: typeof rec.url === 'string' ? rec.url.trim() : '',
      path: typeof rec.path === 'string' ? rec.path : '',
      version: typeof rec.version === 'string' ? rec.version : '',
      checked: rec.checked === true,
    };
  }
  return out;
}

/**
 * Custom server address. Web pages are served over https, so only `wss://` (or `ws://localhost`
 * for local dev) can work there. The desktop webview may also reach plain `ws://` servers.
 */
export function validateCustomUrl(raw: string, allowPlainWs = false): string | null {
  const url = raw.trim();
  if (!url) return tr('settings.lsp.url.required');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return tr('settings.lsp.url.invalid');
  }
  if (parsed.protocol === 'wss:') return null;
  if (parsed.protocol === 'ws:' && (allowPlainWs || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
    return null;
  }
  return tr(allowPlainWs ? 'settings.lsp.url.needWs' : 'settings.lsp.url.needWss');
}
