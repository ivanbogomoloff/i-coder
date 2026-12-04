const BY_EXT: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  php: 'php',
  phtml: 'php',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  c: 'c',
  h: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  cs: 'c_sharp',
  rb: 'ruby',
  kt: 'kotlin',
  kts: 'kotlin',
  lua: 'lua',
  scala: 'scala',
  zig: 'zig',
  dart: 'dart',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
};

function basename(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? path.slice(i + 1) : path;
}

export function languageIdForPath(path: string): string | null {
  const name = basename(path);
  if (/^Dockerfile$/i.test(name)) return null;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  return BY_EXT[ext] ?? null;
}

const MODULE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.php',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.rb',
];

/** Resolve a relative import specifier against project paths. */
export function resolveModulePath(
  fromPath: string,
  spec: string,
  hasPath: (path: string) => boolean,
): string | null {
  const raw = spec.trim();
  if (!raw.startsWith('.')) return null;
  const fromParts = fromPath.split('/');
  fromParts.pop();
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') fromParts.pop();
    else fromParts.push(part);
  }
  const joined = fromParts.join('/');
  const candidates = [joined];
  const stripped = joined.replace(/\.(tsx?|mts|cts|jsx?|mjs|cjs)$/i, '');
  for (const ext of MODULE_EXTS) {
    candidates.push(stripped + ext);
    candidates.push(`${stripped}/index${ext}`);
  }
  for (const candidate of candidates) {
    if (hasPath(candidate)) return candidate;
  }
  return null;
}
