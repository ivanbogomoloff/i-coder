import { tr } from './i18n';

/** Build metadata from VITE_* (docker/release) or vite.config (dev). */

function normalizeCommit(raw: string | undefined): string {
  const v = raw?.trim() || '';
  if (!v || v === 'unknown') return '';
  return v;
}

const gitCommit = normalizeCommit(import.meta.env.VITE_GIT_COMMIT as string | undefined);
const buildDateRaw = (import.meta.env.VITE_BUILD_DATE as string | undefined)?.trim() || '';

export const APP_GIT_COMMIT = gitCommit;
export const APP_BUILD_DATE = buildDateRaw;

/** Format ISO / Date input as DD.MM.YYYY. */
export function formatBuildDate(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    // Already DD.MM.YYYY?
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(raw)) return raw;
    return raw;
  }
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

/** Label: `версия 27.09.2026 - a1b2c3d` */
export function buildLabel(): string {
  const date = formatBuildDate(buildDateRaw);
  const hash = gitCommit;
  if (date && hash) return tr('shell.build.dateHash', { date, hash });
  if (date) return tr('shell.build.date', { date });
  if (hash) return tr('shell.build.hash', { hash });
  return tr('shell.build.version');
}
