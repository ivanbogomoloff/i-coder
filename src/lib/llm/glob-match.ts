import { globToRegExpSource } from './gitignore';

/** Expand a single `{a,b}` group (Cursor-style). Patterns without braces stay as-is. */
export function expandBraces(pattern: string): string[] {
  const m = pattern.match(/\{([^{}]+)\}/);
  if (!m || m.index == null || !m[1].includes(',')) return [pattern];
  const alts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  if (!alts.length) return [pattern];
  const pre = pattern.slice(0, m.index);
  const post = pattern.slice(m.index + m[0].length);
  return alts.flatMap((alt) => expandBraces(pre + alt + post));
}

function matchOne(pattern: string, relPath: string): boolean {
  let pat = pattern.trim();
  if (!pat) return false;
  if (pat.startsWith('/')) pat = pat.slice(1);
  if (pat.endsWith('/')) pat = pat.slice(0, -1);
  if (!pat) return false;
  const path = relPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!path) return false;
  // Patterns with a slash are rooted at the workspace; bare names match any suffix.
  const anchored = pat.includes('/');
  try {
    return new RegExp(globToRegExpSource(pat, anchored)).test(path);
  } catch {
    return false;
  }
}

/** True when a Cursor-style glob matches a workspace-relative path. */
export function matchGlob(pattern: string, relPath: string): boolean {
  return expandBraces(pattern).some((p) => matchOne(p, relPath));
}
