/**
 * Include / exclude patterns for the sidebar text search.
 * Comma-separated list. `./` and `.` mean the project root.
 * A path without glob characters is a file or a directory (the directory and everything inside it).
 * A name without `/` also matches that file or directory anywhere in the tree.
 * `*`, `?`, `**` and `{a,b}` are globs. `!pattern` in the include list rejects a path.
 */

export type PathFilter = {
  allowsFile(path: string): boolean;
  /** False when the directory cannot contain a matching file. */
  allowsDir(path: string): boolean;
};

type Compiled = {
  negate: boolean;
  /** `./`, `.` or an empty pattern: the project root, not a concrete filter. */
  matchAll: boolean;
  hasSlash: boolean;
  glob: boolean;
  /** Normalized pattern without a leading `!` or `./`. */
  body: string;
  test(path: string): boolean;
};

const ALWAYS: PathFilter = {
  allowsFile: () => true,
  allowsDir: () => true,
};

export function splitGlobPatterns(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  for (const ch of input) {
    if (ch === '{') depth += 1;
    else if (ch === '}' && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const trimmed = current.trim();
  if (trimmed) parts.push(trimmed);
  return parts;
}

export function compilePathFilter(include: string, exclude: string): PathFilter {
  const inc = splitGlobPatterns(include)
    .map((pattern) => compilePattern(pattern, true))
    .filter((pattern): pattern is Compiled => pattern != null);
  const exc = splitGlobPatterns(exclude)
    .map((pattern) => compilePattern(pattern, false))
    .filter((pattern): pattern is Compiled => pattern != null && !pattern.matchAll);

  const negations = inc.filter((pattern) => pattern.negate && !pattern.matchAll);
  const concrete = inc.filter((pattern) => !pattern.negate && !pattern.matchAll);
  if (!concrete.length && !negations.length && !exc.length) return ALWAYS;

  const globIncludes = concrete.filter((pattern) => pattern.glob);
  const rootedIncludes = concrete.filter((pattern) => !pattern.glob && pattern.hasSlash);

  return {
    allowsFile(path: string) {
      const rel = normalizePath(path);
      if (!rel) return false;
      if (exc.some((pattern) => pattern.test(rel))) return false;
      if (negations.some((pattern) => pattern.test(rel))) return false;
      if (!concrete.length) return true;
      return concrete.some((pattern) => pattern.test(rel));
    },
    allowsDir(path: string) {
      const rel = normalizePath(path);
      if (!rel) return true;
      if (exc.some((pattern) => dirCoveredByExclude(pattern, rel))) return false;
      if (globIncludes.length || !concrete.length) return true;
      if (concrete.some((pattern) => !pattern.hasSlash)) return true;
      return rootedIncludes.some(
        (pattern) => covers(pattern.body, rel) || covers(rel, pattern.body),
      );
    },
  };
}

function compilePattern(raw: string, honorNegate: boolean): Compiled | null {
  let source = raw.trim().replace(/\\/g, '/');
  let negate = false;
  if (source.startsWith('!')) {
    negate = honorNegate;
    source = source.slice(1).trim();
  }
  while (source.startsWith('./')) source = source.slice(2);
  if (source.startsWith('/')) source = source.slice(1);
  source = source.replace(/\/+$/, '');
  if (!source || source === '.') {
    return { negate, matchAll: true, hasSlash: false, glob: false, body: '', test: () => true };
  }
  const hasSlash = source.includes('/');
  const glob = /[*?[{]/.test(source);
  if (!glob) {
    const body = source;
    return {
      negate,
      matchAll: false,
      hasSlash,
      glob: false,
      body,
      test: (path) => plainMatches(path, body),
    };
  }
  let matchers: RegExp[];
  try {
    matchers = expandBraces(source).map((item) => globToRegExp(item));
  } catch {
    return null;
  }
  return {
    negate,
    matchAll: false,
    hasSlash,
    glob: true,
    body: source,
    test: (path) => matchers.some((re) => re.test(path)),
  };
}

function dirCoveredByExclude(pattern: Compiled, dir: string): boolean {
  if (pattern.glob || !pattern.body) return false;
  if (pattern.hasSlash) return covers(pattern.body, dir);
  return dir.split('/').includes(pattern.body);
}

function covers(prefix: string, path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function plainMatches(path: string, pattern: string): boolean {
  if (path === pattern || path.startsWith(`${pattern}/`)) return true;
  if (pattern.includes('/')) return false;
  const parts = path.split('/');
  if (parts[parts.length - 1] === pattern) return true;
  const at = parts.indexOf(pattern);
  return at >= 0 && at < parts.length - 1;
}

function normalizePath(path: string): string {
  let rel = path.replace(/\\/g, '/').trim();
  while (rel.startsWith('./')) rel = rel.slice(2);
  return rel.replace(/^\/+/, '').replace(/\/+$/, '');
}

function expandBraces(pattern: string): string[] {
  const start = pattern.indexOf('{');
  if (start < 0) return [pattern];
  let depth = 0;
  let end = -1;
  for (let i = start; i < pattern.length; i++) {
    if (pattern[i] === '{') depth += 1;
    else if (pattern[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return [pattern];
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  const alts = splitGlobPatterns(pattern.slice(start + 1, end));
  if (!alts.length) return [pattern];
  const out: string[] = [];
  for (const alt of alts) {
    out.push(...expandBraces(prefix + alt + suffix));
  }
  return out;
}

function globToRegExp(glob: string): RegExp {
  const source = globSource(glob);
  const anchored = glob.includes('/') ? `^${source}$` : `(?:^|/)${source}$`;
  return new RegExp(anchored);
}

function globSource(glob: string): string {
  let i = 0;
  let out = '';
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    out += escapeRegex(ch);
    i += 1;
  }
  return out;
}

function escapeRegex(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}
