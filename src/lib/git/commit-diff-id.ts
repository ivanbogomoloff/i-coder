const PREFIX = '__commit__:';

export function commitDiffTabId(oid: string): string {
  return `${PREFIX}${oid}`;
}

export function isCommitDiffTab(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

export function commitDiffOid(path: string | null | undefined): string | null {
  if (!path || !path.startsWith(PREFIX)) return null;
  const oid = path.slice(PREFIX.length);
  return oid || null;
}
