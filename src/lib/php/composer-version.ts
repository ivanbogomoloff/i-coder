import { normalizeLanguageVersion } from '../lsp/prefs';

type Version = [number, number, number];

/**
 * PHP version Intelephense should target for this project.
 * `config.platform.php` wins: Composer pretends that is the runtime.
 * Otherwise the lowest version that satisfies `require.php`.
 * Upper bounds (`<`, `<=`) are ignored. Null when the file has no usable constraint.
 */
export function phpVersionFromComposer(text: string | null): string | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root) return null;
  const platform = asRecord(asRecord(root.config)?.platform)?.php;
  if (typeof platform === 'string') {
    const exact = normalizeLanguageVersion(platform);
    if (exact) return exact;
  }
  const required = asRecord(root.require)?.php;
  if (typeof required !== 'string') return null;
  return constraintFloor(required);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function constraintFloor(constraint: string): string | null {
  let best: Version | null = null;
  for (const alternative of constraint.split('||')) {
    const floor = andFloor(alternative);
    if (!floor) continue;
    if (!best || compare(floor, best) < 0) best = floor;
  }
  return best ? format(best) : null;
}

/** Most restrictive lower bound inside one AND-group. */
function andFloor(alternative: string): Version | null {
  let floor: Version | null = null;
  for (const token of alternative.split(/[\s,]+/)) {
    const bound = tokenFloor(token);
    if (!bound) continue;
    if (!floor || compare(bound, floor) > 0) floor = bound;
  }
  return floor;
}

function tokenFloor(token: string): Version | null {
  let body = token.trim().replace(/@.*$/, '');
  if (!body || body === '*') return null;
  if (body.startsWith('<') || body.startsWith('!=')) return null;
  if (body.startsWith('>=')) body = body.slice(2);
  else if (body.startsWith('>')) body = body.slice(1);
  else if (body.startsWith('=') || body.startsWith('^') || body.startsWith('~')) body = body.slice(1);
  body = body.replace(/(?:\.\*)+$/, '').replace(/\*$/, '');
  return parseVersion(body);
}

function parseVersion(raw: string): Version | null {
  const match = raw.trim().match(/^v?(\d{1,3})(?:\.(\d{1,3}))?(?:\.(\d{1,4}))?/);
  if (!match) return null;
  return [Number(match[1]), match[2] ? Number(match[2]) : 0, match[3] ? Number(match[3]) : 0];
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function format(version: Version): string {
  return `${version[0]}.${version[1]}.${version[2]}`;
}
