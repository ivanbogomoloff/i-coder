/**
 * A query that is a relative file path (`dir/name.ext`), not free text.
 * Returns the normalized path, or null when fuzzy search should stay in charge.
 */
export function explicitFilePath(query: string): string | null {
  let q = query.trim().replaceAll('\\', '/');
  if (q.startsWith('./')) q = q.slice(2);
  q = q.replace(/^\/+/, '').replace(/\/+/g, '/');
  if (!q || q.endsWith('/') || /\s/.test(q) || !q.includes('/')) return null;
  const name = q.slice(q.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1);
  if (!ext || ext.length > 10 || !/^[A-Za-z0-9]+$/.test(ext)) return null;
  return q;
}

/** Case-insensitive full path or a path suffix bounded by `/`. */
export function pathMatchesExplicit(path: string, explicit: string): boolean {
  const hay = path.replaceAll('\\', '/').toLowerCase();
  const needle = explicit.toLowerCase();
  return hay === needle || hay.endsWith(`/${needle}`);
}

/**
 * Paths that are exactly this file. `null` means the query is not an explicit
 * path and the caller should keep the normal search. An empty list means the
 * file is not in the index.
 */
export function explicitFileMatches(paths: readonly string[], query: string): string[] | null {
  const explicit = explicitFilePath(query);
  if (!explicit) return null;
  return paths.filter((path) => pathMatchesExplicit(path, explicit));
}
