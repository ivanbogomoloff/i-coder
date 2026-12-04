/** Directory of a relative project path (no trailing slash). */
export function dirOf(filePath: string): string {
  const i = filePath.lastIndexOf('/');
  return i < 0 ? '' : filePath.slice(0, i);
}

/** Join project-relative segments; collapses `.` and rejects escape above root. */
export function resolveProjectPath(httpFilePath: string, ref: string): string | null {
  const base = dirOf(httpFilePath);
  const raw = ref.trim().replace(/\\/g, '/');
  const joined = raw.startsWith('/')
    ? raw.slice(1)
    : base
      ? `${base}/${raw}`
      : raw;
  const parts: string[] = [];
  for (const seg of joined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}
