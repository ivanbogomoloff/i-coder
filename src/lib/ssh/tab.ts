/** File tab for a path on a saved SSH/SFTP connection. Not a local project path. */
export const REMOTE_TAB_PREFIX = '__remote__:';

export type RemoteTabRef = {
  connectionId: string;
  relPath: string;
};

export function remoteTabId(connectionId: string, relPath: string): string {
  return `${REMOTE_TAB_PREFIX}${connectionId}:${relPath}`;
}

export function isRemoteTab(path: string | null | undefined): boolean {
  return !!path?.startsWith(REMOTE_TAB_PREFIX);
}

export function remoteTabRef(path: string | null | undefined): RemoteTabRef | null {
  if (!path?.startsWith(REMOTE_TAB_PREFIX)) return null;
  const rest = path.slice(REMOTE_TAB_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const connectionId = rest.slice(0, sep);
  const relPath = rest.slice(sep + 1);
  if (!connectionId || !relPath) return null;
  return { connectionId, relPath };
}

export function remoteTabRelPath(path: string | null | undefined): string | null {
  return remoteTabRef(path)?.relPath ?? null;
}

export function remoteTabBaseName(path: string): string {
  const rel = remoteTabRelPath(path) ?? path;
  const i = rel.lastIndexOf('/');
  return i >= 0 ? rel.slice(i + 1) : rel;
}
