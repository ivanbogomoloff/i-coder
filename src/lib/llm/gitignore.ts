/** Lightweight .gitignore matcher for the browser (no Node APIs). */

export type GitIgnoreRule = {
  /** Negation (`!pattern`). */
  negate: boolean;
  /** Match only directories (pattern ended with `/`). */
  dirOnly: boolean;
  /** Pattern anchored to repo root (started with `/`). */
  anchored: boolean;
  re: RegExp;
};

export type GitIgnoreMatcher = {
  rules: GitIgnoreRule[];
  /** True when at least one ignore file was loaded from the workspace root. */
  fromFile: boolean;
  /** True if path (relative, `/`-separated) should be ignored. */
  ignores: (relPath: string, isDirectory?: boolean) => boolean;
};

/**
 * Root ignore files, later entries override earlier ones (last match wins).
 * `.aiexclude` does not support negation.
 */
export const IGNORE_SOURCES: { name: string; allowNegation: boolean }[] = [
  { name: '.gitignore', allowNegation: true },
  { name: '.cursorignore', allowNegation: true },
  { name: '.codeiumignore', allowNegation: true },
  { name: '.windsurfignore', allowNegation: true },
  { name: '.aiignore', allowNegation: true },
  { name: '.aiexclude', allowNegation: false },
  { name: '.geminiignore', allowNegation: true },
  { name: '.aiderignore', allowNegation: true },
  { name: '.clineignore', allowNegation: true },
  { name: '.rooignore', allowNegation: true },
  { name: '.augmentignore', allowNegation: true },
  { name: '.repomixignore', allowNegation: true },
  { name: '.icoderignore', allowNegation: true },
];

/** True for a workspace-root ignore filename (not a nested path). */
export function isRootIgnoreFile(path: string): boolean {
  return IGNORE_SOURCES.some((s) => s.name === path);
}

const HARDCODE_DIRS = new Set(['node_modules', 'dist', 'build', '.svelte-kit']);

/** VCS dirs always skipped for search indexing. */
export const ALWAYS_SKIP_DIRS = new Set(['.git', '.svn', '.hg']);

/**
 * Noise / runtime dirs always skipped for search indexing (any path segment),
 * regardless of `.gitignore`. Mirrors embedding GENERIC_DENY for caches and logs.
 */
export const SEARCH_NOISE_DIRS = new Set(['var', 'cache', 'tmp', 'temp', 'log', 'logs']);

/**
 * Popular dependency / build dirs used when the project has no `.gitignore`.
 * Applied only as a fallback for the search index.
 */
export const DEFAULT_DEP_DIRS = new Set([
  'node_modules',
  'vendor',
  'bower_components',
  'jspm_packages',
  '.venv',
  'venv',
  '__pycache__',
  '.tox',
  '.mypy_cache',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'target',
  'coverage',
  'Pods',
  '.bundle',
  '.cache',
]);

/** Built-in dirs always skipped regardless of .gitignore. */
export function isHardcodedSkip(name: string): boolean {
  return HARDCODE_DIRS.has(name);
}

/** True if any path segment is a hardcoded skip dir. */
export function pathHasHardcodedSkip(relPath: string): boolean {
  return relPath.split('/').filter(Boolean).some((seg) => HARDCODE_DIRS.has(seg));
}

function pathHasDirFromSet(relPath: string, dirs: Set<string>): boolean {
  return relPath.split('/').filter(Boolean).some((seg) => dirs.has(seg));
}

export function pathHasAlwaysSkip(relPath: string): boolean {
  return pathHasDirFromSet(relPath, ALWAYS_SKIP_DIRS);
}

export function pathHasSearchNoise(relPath: string): boolean {
  return pathHasDirFromSet(relPath, SEARCH_NOISE_DIRS);
}

export function pathHasDefaultDepDir(relPath: string): boolean {
  return pathHasDirFromSet(relPath, DEFAULT_DEP_DIRS);
}

/** Apply gitignore rules only (last matching rule wins; no hardcoded dirs). */
export function gitignoreRulesIgnore(
  matcher: GitIgnoreMatcher,
  relPath: string,
  isDirectory = false,
): boolean {
  const path = relPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!path) return false;

  const candidates: { path: string; isDir: boolean }[] = [];
  const parts = path.split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    candidates.push({ path: parts.slice(0, i + 1).join('/'), isDir: true });
  }
  candidates.push({ path, isDir: isDirectory });

  let ignored = false;
  for (const cand of candidates) {
    for (const rule of matcher.rules) {
      if (rule.dirOnly && !cand.isDir) continue;
      if (rule.re.test(cand.path)) {
        ignored = !rule.negate;
      }
    }
  }
  return ignored;
}

/**
 * Whether a path should be excluded from the project search index.
 * - Always skips VCS dirs (`.git`, …), noise dirs (`var`, `cache`, …) and dependency/build dirs
 *   (`vendor`, `target`, `.venv`, …), whether or not an ignore file exists.
 * - Then applies the loaded ignore rules, if any.
 */
export function shouldSkipForSearchIndex(
  relPath: string,
  isDirectory: boolean,
  gitignore?: GitIgnoreMatcher | null,
): boolean {
  if (pathHasAlwaysSkip(relPath)) return true;
  if (pathHasSearchNoise(relPath)) return true;
  if (pathHasDefaultDepDir(relPath)) return true;
  return gitignore ? gitignoreRulesIgnore(gitignore, relPath, isDirectory) : false;
}

function escapeRegex(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/** Convert a single glob (no leading `!` / trailing `/`) to RegExp source. */
export function globToRegExpSource(glob: string, anchored: boolean): string {
  let i = 0;
  let out = '';
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // ** — match across directories
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (c === '?') {
      out += '[^/]';
      i += 1;
    } else {
      out += escapeRegex(c);
      i += 1;
    }
  }
  if (anchored) {
    return `^${out}$`;
  }
  // Unanchored: match basename or any path suffix
  return `(?:^|/)${out}$`;
}

export type ParseGitignoreOpts = {
  /** When false, `!pattern` lines are skipped (e.g. Google `.aiexclude`). Default true. */
  allowNegation?: boolean;
};

export function parseGitignore(text: string, opts?: ParseGitignoreOpts): GitIgnoreRule[] {
  const allowNegation = opts?.allowNegation !== false;
  const rules: GitIgnoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine;
    if (!line || line.startsWith('#')) continue;
    // Trailing spaces unless escaped
    if (!line.endsWith('\\ ')) line = line.replace(/ +$/, '');

    let negate = false;
    if (line.startsWith('!')) {
      if (!allowNegation) continue;
      negate = true;
      line = line.slice(1);
    }
    if (!line) continue;

    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.slice(0, -1);
    }

    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    }

    // Empty after strip
    if (!line) continue;

    try {
      const re = new RegExp(globToRegExpSource(line, anchored));
      rules.push({ negate, dirOnly, anchored, re });
    } catch {
      /* skip bad patterns */
    }
  }
  return rules;
}

/**
 * Last matching rule wins (gitignore semantics).
 * Hardcoded skips always ignore (for tree / agent walks).
 */
export function createGitIgnoreMatcher(
  rules: GitIgnoreRule[],
  fromFile = false,
): GitIgnoreMatcher {
  const matcher: GitIgnoreMatcher = {
    rules,
    fromFile,
    ignores(relPath: string, isDirectory = false): boolean {
      const path = relPath.replace(/^\/+/, '').replace(/\/+$/, '');
      if (!path) return false;
      if (pathHasHardcodedSkip(path)) return true;
      return gitignoreRulesIgnore(matcher, path, isDirectory);
    },
  };
  return matcher;
}

export function emptyGitIgnoreMatcher(): GitIgnoreMatcher {
  return createGitIgnoreMatcher([], false);
}

export async function loadGitIgnoreFromFs(fs: {
  readFile: (path: string) => Promise<string>;
}): Promise<GitIgnoreMatcher> {
  const rules: GitIgnoreRule[] = [];
  let loaded = false;
  for (const src of IGNORE_SOURCES) {
    try {
      const text = await fs.readFile(src.name);
      rules.push(...parseGitignore(text, { allowNegation: src.allowNegation }));
      loaded = true;
    } catch {
      /* file missing */
    }
  }
  if (!loaded) return emptyGitIgnoreMatcher();
  return createGitIgnoreMatcher(rules, true);
}
