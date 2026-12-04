/** Shared attribute and path checks for the XML tool protocol. */

export function assertSafePath(path: string, allowEmpty = false): string {
  const p = path.trim().replace(/\\/g, '/');
  if (!p) {
    if (allowEmpty) return '';
    throw new Error('Empty path');
  }
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) {
    throw new Error(`Absolute paths are not allowed: ${path}`);
  }
  const parts = p.split('/').filter((seg) => seg && seg !== '.');
  if (parts.some((seg) => seg === '..')) {
    throw new Error(`Path must not contain "..": ${path}`);
  }
  const joined = parts.join('/');
  if (!joined) {
    if (allowEmpty) return '';
    throw new Error('Empty path');
  }
  return joined;
}

export function attrValue(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"|\\b${name}\\s*=\\s*'([^']*)'`);
  const m = re.exec(attrs);
  if (!m) return null;
  return m[1] ?? m[2] ?? null;
}

export function parseLineAttr(
  attrs: string,
  name: string,
): { ok: true; value?: number } | { ok: false; raw: string } {
  const raw = attrValue(attrs, name);
  if (raw == null || raw.trim() === '') return { ok: true };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return { ok: false, raw };
  return { ok: true, value: n };
}

export function pathFromAttrs(attrs: string, allowEmpty = false): string {
  const m = /\bpath\s*=\s*"([^"]*)"/.exec(attrs) ?? /\bpath\s*=\s*'([^']*)'/.exec(attrs);
  if (!m) {
    if (allowEmpty) return '';
    throw new Error('Missing path attribute');
  }
  return assertSafePath(m[1], allowEmpty);
}
