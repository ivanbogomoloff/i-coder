export type Psr4Entry = {
  /** Namespace prefix, with a trailing `\`. Empty string is the fallback prefix. */
  prefix: string;
  /** Project-relative directories, without a trailing slash. */
  dirs: string[];
};

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.replace(/^\\+/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('\\') ? trimmed : `${trimmed}\\`;
}

function normalizeDir(dir: string): string {
  return dir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function addPsr4(out: Psr4Entry[], section: unknown): void {
  if (!section || typeof section !== 'object') return;
  const psr4 = (section as { 'psr-4'?: unknown })['psr-4'];
  if (!psr4 || typeof psr4 !== 'object') return;
  for (const [prefix, dest] of Object.entries(psr4 as Record<string, unknown>)) {
    const raw = Array.isArray(dest) ? dest : [dest];
    const dirs = raw.filter((item): item is string => typeof item === 'string').map(normalizeDir);
    if (dirs.length) out.push({ prefix: normalizePrefix(prefix), dirs });
  }
}

/** PSR-4 entries from a composer.json `autoload` and `autoload-dev` sections. */
export function parseComposerAutoload(json: string): Psr4Entry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const rec = parsed as { autoload?: unknown; 'autoload-dev'?: unknown };
  const out: Psr4Entry[] = [];
  addPsr4(out, rec.autoload);
  addPsr4(out, rec['autoload-dev']);
  return out;
}

function unescapePhpSingle(value: string): string {
  return value.replace(/\\([\\'])/g, '$1');
}

function dirsFromPhpArray(body: string): string[] {
  const dirs: string[] = [];
  const re = /\$(baseDir|vendorDir)\s*\.\s*'([^']*)'/g;
  for (const match of body.matchAll(re)) {
    const rel = match[2].replace(/^\/+/, '').replace(/\/+$/, '');
    dirs.push(match[1] === 'vendorDir' ? (rel ? `vendor/${rel}` : 'vendor') : rel);
  }
  return dirs;
}

/** PSR-4 map from Composer's generated `vendor/composer/autoload_psr4.php`. */
export function parseAutoloadPsr4Php(php: string): Psr4Entry[] {
  const out: Psr4Entry[] = [];
  const re = /'((?:[^'\\]|\\.)*)'\s*=>\s*array\(([^)]*)\)/g;
  for (const match of php.matchAll(re)) {
    const dirs = dirsFromPhpArray(match[2]);
    if (!dirs.length) continue;
    out.push({ prefix: normalizePrefix(unescapePhpSingle(match[1])), dirs });
  }
  return out;
}

/** Combine maps. Directories for the same prefix stay in first-seen order. */
export function mergeAutoload(parts: Psr4Entry[][]): Psr4Entry[] {
  const byPrefix = new Map<string, string[]>();
  for (const list of parts) {
    for (const entry of list) {
      const prev = byPrefix.get(entry.prefix) ?? [];
      for (const dir of entry.dirs) {
        if (!prev.includes(dir)) prev.push(dir);
      }
      byPrefix.set(entry.prefix, prev);
    }
  }
  return [...byPrefix.entries()].map(([prefix, dirs]) => ({ prefix, dirs }));
}

/** Candidate PHP files for a class, longest matching prefix first. */
export function resolveClassFiles(fqcn: string, map: Psr4Entry[]): string[] {
  const name = fqcn.replace(/^\\+/, '');
  if (!name) return [];
  let best: Psr4Entry | null = null;
  for (const entry of map) {
    const matches = entry.prefix === '' || name.startsWith(entry.prefix);
    if (!matches) continue;
    if (!best || entry.prefix.length > best.prefix.length) best = entry;
  }
  if (!best) return [];
  const rest = name.slice(best.prefix.length).replace(/\\/g, '/');
  if (!rest || rest.endsWith('/')) return [];
  return best.dirs.map((dir) => (dir ? `${dir}/${rest}.php` : `${rest}.php`));
}
