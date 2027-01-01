/** Normalize a project- or remote-relative POSIX path. Rejects `..`. */
export function normalizeRelPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter((seg) => seg && seg !== '.');
  if (parts.some((seg) => seg === '..')) {
    throw new Error(`Path must not contain "..": ${path}`);
  }
  return parts.join('/');
}

export function joinRelPath(parent: string, name: string): string {
  const base = normalizeRelPath(parent);
  const leaf = normalizeRelPath(name);
  if (!leaf || leaf.includes('/')) {
    throw new Error(`Invalid name: ${name}`);
  }
  return base ? `${base}/${leaf}` : leaf;
}

export function parentRelPath(path: string): string {
  const normalized = normalizeRelPath(path);
  const i = normalized.lastIndexOf('/');
  return i >= 0 ? normalized.slice(0, i) : '';
}

export function isPathInside(path: string, root: string): boolean {
  const rel = normalizeRelPath(path);
  const base = normalizeRelPath(root);
  if (!base) return true;
  return rel === base || rel.startsWith(`${base}/`);
}

/** Map a local project path onto a path relative to the connection remoteRoot. */
export function mapLocalToRemoteRel(localPath: string, localRoot: string): string | null {
  const path = normalizeRelPath(localPath);
  const root = normalizeRelPath(localRoot);
  if (!root) return path;
  if (path === root) return '';
  if (!path.startsWith(`${root}/`)) return null;
  return path.slice(root.length + 1);
}
