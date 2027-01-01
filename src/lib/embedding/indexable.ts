import { globToRegExpSource } from '../llm/gitignore';
import { embedKindForPath } from './languages';
import {
  PRESET_DENY_FILE_NAMES,
  PRESET_DENY_FILE_PATHS,
  PRESET_DENY_PREFIXES,
  PRESET_DENY_SEGMENTS,
} from './presets';
import type { DirIndexRule } from './prefs';

export type DirRules = Record<string, DirIndexRule>;

/** `user`: explicit override in prefs. `preset`: denied by the heuristic. `default`: allowed. */
export type DirSource = 'user' | 'preset' | 'default';
export type DirState = { on: boolean; source: DirSource };

const globCache = new Map<string, RegExp>();

function globRegExp(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    re = new RegExp(globToRegExpSource(glob, false));
    globCache.set(glob, re);
  }
  return re;
}

/** Parent folder of a workspace-relative path; the root is `''`. */
export function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i) : '';
}

/** `a/b` -> [`a/b`, `a`, ``]: the folder itself, then each ancestor up to the root. */
function ancestorsOrSelf(dir: string): string[] {
  const out: string[] = [];
  let cur = dir;
  for (;;) {
    out.push(cur);
    if (!cur) break;
    cur = parentDir(cur);
  }
  return out;
}

function explicitInclude(dir: string, rules: DirRules): boolean | undefined {
  for (const d of ancestorsOrSelf(dir)) {
    const value = rules[d]?.include;
    if (typeof value === 'boolean') return value;
  }
  return undefined;
}

function pathHasDenyPrefix(path: string): boolean {
  return PRESET_DENY_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function presetDenied(dir: string): boolean {
  if (dir.split('/').filter(Boolean).some((segment) => PRESET_DENY_SEGMENTS.has(segment))) return true;
  return pathHasDenyPrefix(dir);
}

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/** AI instruction files stay out of the index unless a folder on the path is explicitly included. */
function presetDeniedFile(path: string): boolean {
  return PRESET_DENY_FILE_NAMES.has(basename(path)) || PRESET_DENY_FILE_PATHS.has(path);
}

/** Nearest explicit user rule wins; without one, the preset decides. */
export function dirState(dir: string, rules: DirRules): DirState {
  const user = explicitInclude(dir, rules);
  if (user !== undefined) return { on: user, source: 'user' };
  if (presetDenied(dir)) return { on: false, source: 'preset' };
  return { on: true, source: 'default' };
}

/** Whether files directly in this folder may be indexed. */
export function isIndexableDir(dir: string, rules: DirRules): boolean {
  return dirState(dir, rules).on;
}

/**
 * Whether the walk should enter this folder. A denied folder can still hold a child
 * that the user explicitly included, so it is walked in that case.
 */
export function mayHoldIndexable(dir: string, rules: DirRules): boolean {
  if (isIndexableDir(dir, rules)) return true;
  const prefix = dir ? `${dir}/` : '';
  return Object.entries(rules).some(([key, rule]) => rule.include === true && key.startsWith(prefix));
}

/** A file is indexed when its language is supported, its folder is allowed, and no `excludeGlobs` on the path match. */
export function isIndexableFile(path: string, rules: DirRules): boolean {
  if (!embedKindForPath(path)) return false;
  const dir = parentDir(path);
  if (!isIndexableDir(dir, rules)) return false;
  // Folder include overrides the AI-file preset, same as it overrides a denied folder.
  if (presetDeniedFile(path) && explicitInclude(dir, rules) !== true) return false;
  for (const d of ancestorsOrSelf(dir)) {
    const globs = rules[d]?.excludeGlobs;
    if (!globs?.length) continue;
    const rel = d ? path.slice(d.length + 1) : path;
    if (globs.some((glob) => globRegExp(glob).test(rel))) return false;
  }
  return true;
}

/** Exclusion globs that apply to files in `dir`, including inherited ones, with the folder that set each. */
export function excludeGlobsFor(dir: string, rules: DirRules): { glob: string; from: string }[] {
  const out: { glob: string; from: string }[] = [];
  for (const d of ancestorsOrSelf(dir).reverse()) {
    for (const glob of rules[d]?.excludeGlobs ?? []) out.push({ glob, from: d });
  }
  return out;
}

/** Returns a new rules map with `patch` merged into one folder. Empty rules are removed. */
export function withDirRule(rules: DirRules, dir: string, patch: Partial<DirIndexRule>): DirRules {
  const rule: DirIndexRule = { ...(rules[dir] ?? {}), ...patch };
  if (rule.include === undefined) delete rule.include;
  if (!rule.excludeGlobs?.length) delete rule.excludeGlobs;
  const next = { ...rules };
  if (rule.include === undefined && !rule.excludeGlobs) delete next[dir];
  else next[dir] = rule;
  return next;
}
