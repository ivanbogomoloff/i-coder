/** `ref: refs/remotes/origin/main` → `main`. Иначе null. */
export function branchFromOriginHead(text: string): string | null {
  const line = text
    .split('\n')
    .map((row) => row.trim())
    .find(Boolean);
  if (!line) return null;
  const marker = 'ref:';
  if (!line.toLowerCase().startsWith(marker)) return null;
  const ref = line.slice(marker.length).trim();
  const prefix = 'refs/remotes/origin/';
  if (!ref.startsWith(prefix)) return null;
  const name = ref.slice(prefix.length);
  if (!name || name.startsWith('/') || name.endsWith('/') || name.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    return null;
  }
  return name;
}
