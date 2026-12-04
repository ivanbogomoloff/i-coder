const PREFIX = 'diff:';

export function isDiffTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

/** Stable tab id. `key` is `work`, a commit oid, or `agent:` plus a turn id. */
export function diffTabId(filePath: string, key: string): string {
  return `${PREFIX}${encodeURIComponent(filePath)}:${encodeURIComponent(key)}`;
}

export function diffTabFilePath(id: string): string | null {
  if (!isDiffTab(id)) return null;
  const rest = id.slice(PREFIX.length);
  const colon = rest.lastIndexOf(':');
  const encoded = colon === -1 ? rest : rest.slice(0, colon);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}
