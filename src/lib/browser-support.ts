import { tr } from './i18n';

/** Client-side browser support heuristics for payments / tech-requirements. */

const CHROMIUM_MIN = 100; // ~2 years back from 2026
const FIREFOX_MIN = 100;
const SAFARI_MIN = 15;

export type BrowserSupport = {
  ok: boolean;
  reason?: string;
};

function majorFromUa(ua: string, re: RegExp): number | null {
  const m = ua.match(re);
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function unsupportedMsg() {
  return tr('shell.browser.unsupported');
}

/** True when browser is acceptable for using / paying for the service. */
export function checkBrowserSupport(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): BrowserSupport {
  const u = ua || '';

  // IE / legacy Edge
  if (/MSIE |Trident\//i.test(u) || (/Edge\/\d+/i.test(u) && !/Edg\//i.test(u))) {
    return { ok: false, reason: unsupportedMsg() };
  }

  // Chromium Edge
  const edge = majorFromUa(u, /Edg\/(\d+)/i);
  if (edge != null) {
    return edge >= CHROMIUM_MIN ? { ok: true } : { ok: false, reason: unsupportedMsg() };
  }

  // Firefox
  const firefox = majorFromUa(u, /Firefox\/(\d+)/i);
  if (firefox != null) {
    return firefox >= FIREFOX_MIN ? { ok: true } : { ok: false, reason: unsupportedMsg() };
  }

  // Safari (no Chrome token)
  if (/Safari\//i.test(u) && !/Chrome\//i.test(u) && !/Chromium\//i.test(u)) {
    const safari = majorFromUa(u, /Version\/(\d+)/i);
    if (safari != null) {
      return safari >= SAFARI_MIN ? { ok: true } : { ok: false, reason: unsupportedMsg() };
    }
  }

  // Chrome / Chromium / Opera / Yandex Browser etc.
  const chrome = majorFromUa(u, /Chrome\/(\d+)/i);
  if (chrome != null) {
    return chrome >= CHROMIUM_MIN ? { ok: true } : { ok: false, reason: unsupportedMsg() };
  }

  // Unknown UA — allow (avoid blocking exotic clients)
  return { ok: true };
}

/**
 * Payments page interpolates this as text. `toString` resolves the active locale
 * so the existing `{TECH_REQUIREMENTS_HINT}` binding stays a string at the type level.
 */
export const TECH_REQUIREMENTS_HINT = {
  toString(): string {
    return tr('shell.browser.techRequirements');
  },
} as unknown as string;
