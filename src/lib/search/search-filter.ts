import { isTextLikePath } from '../llm/context-filter';
import {
  createGitIgnoreMatcher,
  gitignoreRulesIgnore,
  parseGitignore,
  pathHasAlwaysSkip,
  pathHasSearchNoise,
  shouldSkipForSearchIndex,
  type GitIgnoreMatcher,
  type GitIgnoreRule,
} from '../llm/gitignore';

/** Files above this size are never indexed (bundles, dumps, data exports). */
export const MAX_INDEX_FILE_BYTES = 1024 * 1024;

/** Leading characters checked for NUL bytes to detect binary content. */
const BINARY_SNIFF_CHARS = 8_192;

/** Exact file names that are generated or OS noise. */
const JUNK_NAMES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.DS_Store', 'Thumbs.db']);

/** Name suffixes of lock files, source maps, editor swap files and temp files. */
const JUNK_SUFFIXES = ['.lock', '.map', '.swp', '~', '.bak', '.tmp', '.log'];

type Entry = { name: string; path: string; kind: 'file' | 'directory' };

export type SearchFilter = {
  /**
   * Loads the `.gitignore` of a nested folder when the listing contains one.
   * Must be awaited before the folder's children are checked.
   */
  enterDir(relDir: string, items: Entry[]): Promise<void>;
  /** Folder may be walked and indexed. */
  allowsDir(relPath: string): boolean;
  /** File may be read and indexed (path-only checks, content is checked separately). */
  allowsFile(relPath: string): boolean;
};

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/** Heuristic junk by name: lock files, source maps, OS and editor leftovers. */
export function isSearchJunkFile(relPath: string): boolean {
  const base = basename(relPath);
  if (JUNK_NAMES.has(base)) return true;
  const lower = base.toLowerCase();
  return JUNK_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** True when the leading part of the text contains a NUL byte (binary file read as text). */
export function looksBinaryContent(content: string): boolean {
  const head = content.length > BINARY_SNIFF_CHARS ? content.slice(0, BINARY_SNIFF_CHARS) : content;
  return head.includes('\u0000');
}

/**
 * Put the root `vendor` directory after the rest of the project so the file cap
 * keeps application sources when search rules re-include part of vendor.
 */
export function withVendorLast<T extends { name: string; kind: string }>(
  relDir: string,
  items: T[],
  deferVendor: boolean,
): T[] {
  if (!deferVendor || relDir) return items;
  const rest: T[] = [];
  const vendor: T[] = [];
  for (const item of items) {
    if (item.kind === 'directory' && item.name === 'vendor') vendor.push(item);
    else rest.push(item);
  }
  return vendor.length ? rest.concat(vendor) : items;
}

/** Directory prefixes of `!` rules, so a closed parent can still be entered. */
export function negationDirPrefixes(text: string): string[] {
  const prefixes: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.startsWith('!')) continue;
    let line = trimmed.slice(1);
    if (line.startsWith('/')) line = line.slice(1);
    if (line.endsWith('/') && !line.endsWith('\\/')) line = line.slice(0, -1);
    if (!line) continue;
    const cut = line.search(/[*?[]/);
    let head = cut < 0 ? line : line.slice(0, cut);
    if (cut >= 0 && !head.endsWith('/')) {
      const slash = head.lastIndexOf('/');
      head = slash >= 0 ? head.slice(0, slash + 1) : '';
    }
    head = head.replace(/\/+$/, '');
    if (head) prefixes.push(head);
  }
  return prefixes;
}

/** True when rules re-include something under the root `vendor` directory. */
export function rulesReincludeVendor(text: string): boolean {
  return negationDirPrefixes(text).some((prefix) => prefix === 'vendor' || prefix.startsWith('vendor/'));
}

/**
 * Last matching extra rule. `null` means the rules do not mention this path,
 * so the caller keeps the gitignore and dependency-dir decision.
 */
function lastRuleEffect(
  rules: GitIgnoreRule[],
  relPath: string,
  isDirectory: boolean,
): 'allow' | 'deny' | null {
  const path = relPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!path || rules.length === 0) return null;
  const parts = path.split('/');
  const candidates: { path: string; isDir: boolean }[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    candidates.push({ path: parts.slice(0, i + 1).join('/'), isDir: true });
  }
  candidates.push({ path, isDir: isDirectory });
  let effect: 'allow' | 'deny' | null = null;
  for (const cand of candidates) {
    for (const rule of rules) {
      if (rule.dirOnly && !cand.isDir) continue;
      if (rule.re.test(cand.path)) effect = rule.negate ? 'allow' : 'deny';
    }
  }
  return effect;
}

function negationReaches(prefixes: string[], relPath: string): boolean {
  return prefixes.some(
    (prefix) => prefix === relPath || prefix.startsWith(`${relPath}/`) || relPath.startsWith(`${prefix}/`),
  );
}

/**
 * Search index filter for one walk.
 * - `root` is the workspace matcher (root ignore files and their rules).
 * - `readText` loads nested `.gitignore` files; without it nested files are not applied.
 * - `rules` is the project ripgrep/gitignore text. It is applied on top of `.gitignore`
 *   and the dependency-dir list: a later line wins, and `!` can re-include a skipped path.
 *   VCS and noise directories stay skipped. `#` lines are comments.
 *
 * Nested `.gitignore` rules apply only inside their folder when no project rule matches.
 * An explicit project rule wins over a nested ignore.
 */
export function createSearchFilter(opts: {
  root: GitIgnoreMatcher;
  readText?: (relPath: string) => Promise<string>;
  /** Project search rules (ripgrep/gitignore syntax). */
  rules?: string;
}): SearchFilter {
  const scopes = new Map<string, GitIgnoreMatcher>();
  const extra = parseGitignore(opts.rules ?? '');
  const prefixes = negationDirPrefixes(opts.rules ?? '');

  const ignoredByScope = (relPath: string, isDirectory: boolean): boolean => {
    for (const [dir, matcher] of scopes) {
      if (!relPath.startsWith(`${dir}/`)) continue;
      if (gitignoreRulesIgnore(matcher, relPath.slice(dir.length + 1), isDirectory)) return true;
    }
    return false;
  };

  const allowed = (relPath: string, isDirectory: boolean): boolean => {
    if (pathHasAlwaysSkip(relPath) || pathHasSearchNoise(relPath)) return false;
    const effect = lastRuleEffect(extra, relPath, isDirectory);
    if (effect === 'deny') return false;
    if (effect === 'allow') return true;
    if (shouldSkipForSearchIndex(relPath, isDirectory, opts.root) || ignoredByScope(relPath, isDirectory)) {
      return isDirectory && negationReaches(prefixes, relPath);
    }
    return true;
  };

  return {
    async enterDir(relDir, items) {
      // The root `.gitignore` is already part of `opts.root`.
      if (!relDir || !opts.readText) return;
      if (!items.some((item) => item.kind === 'file' && item.name === '.gitignore')) return;
      try {
        const text = await opts.readText(`${relDir}/.gitignore`);
        scopes.set(relDir, createGitIgnoreMatcher(parseGitignore(text), true));
      } catch {
        /* unreadable nested ignore file: treat as absent */
      }
    },
    allowsDir: (relPath) => allowed(relPath, true),
    allowsFile: (relPath) => {
      if (pathHasAlwaysSkip(relPath) || pathHasSearchNoise(relPath)) return false;
      const effect = lastRuleEffect(extra, relPath, false);
      if (effect === 'deny') return false;
      if (effect === 'allow') return true;
      if (isSearchJunkFile(relPath) || !isTextLikePath(relPath)) return false;
      return allowed(relPath, false);
    },
  };
}
