/**
 * Per-model terminal restrictions. Every flag defaults to off: the loop then
 * does not inspect the command. File tags stay inside the project separately.
 */

import type { ModelSecurity } from '../types';
import { checkCommandPaths, normalizeAbs, splitShellWords } from './path-guard';

const SHELLS_WITH_C = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'powershell', 'pwsh']);
const CD_COMMANDS = new Set(['cd', 'chdir', 'sl', 'set-location']);
const WRAPPERS = new Set([
  'env',
  'nohup',
  'time',
  'nice',
  'command',
  'exec',
  'xargs',
  'builtin',
  'stdbuf',
  'timeout',
]);
const MAX_NESTING = 3;
const URL_RE = /https?:\/\/[^\s"'<>\\]+/gi;

type Word = ReturnType<typeof splitShellWords>[number];

function stripRedirect(text: string): string {
  return text.replace(/^[0-9]*[<>]+&?/, '');
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p);
}

function splitLines(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function hasGlobChars(pattern: string): boolean {
  return /[*?[{]/.test(pattern);
}

function escapeRegex(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function globSource(glob: string, starMatchesSlash: boolean): string {
  let i = 0;
  let out = '';
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (!starMatchesSlash && glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += starMatchesSlash ? '.*' : '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += starMatchesSlash ? '.' : '[^/]';
      i += 1;
      continue;
    }
    out += escapeRegex(ch);
    i += 1;
  }
  return out;
}

function programBase(name: string): string {
  const posix = name.replace(/\\/g, '/');
  const slash = posix.lastIndexOf('/');
  const base = (slash >= 0 ? posix.slice(slash + 1) : posix).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

function isShellCommandFlag(text: string): boolean {
  const flag = text.toLowerCase();
  return flag === '-c' || flag === '-command';
}

function resolveAgainst(cwd: string, candidate: string): string {
  if (isAbsolutePath(candidate)) return normalizeAbs(candidate);
  return normalizeAbs(`${cwd}/${candidate}`);
}

function rootedPattern(pattern: string, root: string): string {
  const posix = pattern.replace(/\\/g, '/');
  if (isAbsolutePath(posix)) return posix;
  const rel = posix.replace(/^\.\//, '');
  return `${normalizeAbs(root)}/${rel}`;
}

function matchDeniedPath(abs: string, patterns: string[], root: string): string | null {
  const path = normalizeAbs(abs);
  for (const raw of patterns) {
    const rooted = rootedPattern(raw, root);
    if (hasGlobChars(rooted)) {
      const re = new RegExp(`^${globSource(rooted, false)}$`);
      if (re.test(path)) return raw;
      continue;
    }
    const base = normalizeAbs(rooted);
    if (path === base || path.startsWith(base.endsWith('/') ? base : `${base}/`)) return raw;
  }
  return null;
}

function matchDeniedUrl(url: string, patterns: string[]): string | null {
  const target = url.trim();
  if (!target) return null;
  let host = '';
  try {
    host = new URL(target).host.toLowerCase();
  } catch {
    host = '';
  }
  for (const raw of patterns) {
    if (hasGlobChars(raw)) {
      const re = new RegExp(`^${globSource(raw, true)}$`, 'i');
      if (re.test(target) || (host && re.test(host))) return raw;
      continue;
    }
    const needle = raw.toLowerCase();
    const hay = target.toLowerCase();
    if (hay === needle || hay.startsWith(needle)) return raw;
    if (host && (host === needle || host.endsWith(`.${needle}`))) return raw;
  }
  return null;
}

function extractUrls(text: string): string[] {
  const found = text.match(URL_RE) ?? [];
  return found.map((url) => url.replace(/[.,;:)\\]]+$/g, ''));
}

function looksLikePath(text: string): boolean {
  if (!text || text.startsWith('-')) return false;
  if (isAbsolutePath(text) || text.startsWith('~') || text.includes('/') || text.includes('\\')) return true;
  if (text === '.' || text === '..' || text.startsWith('./') || text.startsWith('../')) return true;
  return text.includes('.');
}

function cdOperand(words: Word[], index: number): string {
  let endFlags = false;
  for (let j = index + 1; j < words.length; j++) {
    if (words[j].commandStart) break;
    const text = stripRedirect(words[j].text);
    if (!text) continue;
    if (!endFlags) {
      if (text === '--') {
        endFlags = true;
        continue;
      }
      if (text !== '-' && text.startsWith('-')) continue;
    }
    return text;
  }
  return '';
}

function invokedProgram(words: Word[], index: number): string | null {
  let i = index;
  while (i < words.length) {
    const text = stripRedirect(words[i].text);
    if (!text) {
      i += 1;
      continue;
    }
    if (i !== index && words[i].commandStart) return null;
    if (text.includes('=') && !text.startsWith('-') && !isAbsolutePath(text)) {
      i += 1;
      continue;
    }
    const base = programBase(text);
    if (WRAPPERS.has(base)) {
      i += 1;
      while (i < words.length && !words[i].commandStart) {
        const next = stripRedirect(words[i].text);
        if (!next || next.startsWith('-') || (next.includes('=') && !isAbsolutePath(next))) {
          i += 1;
          continue;
        }
        break;
      }
      continue;
    }
    return text;
  }
  return null;
}

type WalkHit = { path?: string; program?: string };

function walkCommand(
  command: string,
  cwd: string,
  nesting: number,
  visit: (hit: WalkHit) => string | null,
): string | null {
  const words = splitShellWords(command);
  const stack: string[] = [cwd];
  let pending: { depth: number; dir: string } | null = null;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word.commandStart) {
      if (pending && word.join === 'seq' && pending.depth < stack.length) {
        stack[pending.depth] = pending.dir;
      }
      pending = null;
    }
    while (stack.length > word.depth + 1) stack.pop();
    while (stack.length <= word.depth) stack.push(stack[stack.length - 1] ?? cwd);
    const here = stack[word.depth] ?? cwd;
    const text = stripRedirect(word.text);
    if (!text) continue;

    if (word.commandStart) {
      const program = invokedProgram(words, i);
      if (program) {
        const hit = visit({ program });
        if (hit) return hit;
      }
    }

    if (word.commandStart && CD_COMMANDS.has(text.toLowerCase())) {
      const target = cdOperand(words, i);
      if (target && target !== '-' && target !== '~' && !target.startsWith('~/') && !target.startsWith('~\\')) {
        const dest = resolveAgainst(here, target);
        pending = { depth: word.depth, dir: dest };
        const hit = visit({ path: dest });
        if (hit) return hit;
      }
    } else if (looksLikePath(text) || (word.commandStart && isAbsolutePath(text))) {
      const resolved = text.startsWith('~') ? text : resolveAgainst(here, text);
      const hit = visit({ path: resolved });
      if (hit) return hit;
    } else if (!word.commandStart && text && !text.startsWith('-')) {
      const resolved = resolveAgainst(here, text);
      const hit = visit({ path: resolved });
      if (hit) return hit;
    }

    const prev = words[i - 1];
    const runsInner =
      !!prev &&
      ((isShellCommandFlag(prev.text) && SHELLS_WITH_C.has(programBase(words[i - 2]?.text ?? ''))) ||
        (prev.commandStart && prev.text.toLowerCase() === 'eval') ||
        (prev.commandStart && prev.text.toLowerCase() === 'invoke-expression'));
    if (runsInner && nesting < MAX_NESTING) {
      const nested = walkCommand(text, here, nesting + 1, visit);
      if (nested) return nested;
    }
  }
  return null;
}

function denyPathMessage(path: string, pattern: string): string {
  return (
    `Путь «${path}» закрыт ограничением модели (шаблон «${pattern}»). ` +
    'Команда не выполнена.'
  );
}

function denyProgramMessage(program: string): string {
  return (
    `Программа «${programBase(program)}» запрещена ограничением модели. ` +
    'Команда не выполнена.'
  );
}

function denyUrlMessage(url: string, pattern: string): string {
  return (
    `URL «${url}» закрыт ограничением модели (шаблон «${pattern}»). ` +
    'Команда не выполнена.'
  );
}

/** True when at least one security checkbox is on. */
export function modelSecurityActive(security: ModelSecurity | undefined): boolean {
  if (!security) return false;
  return !!(security.confineToProject || security.denyPaths || security.denyPrograms || security.denyUrls);
}

/**
 * Why `run_command` must not start, or null when the model has no matching restriction.
 * All flags off — returns null without parsing the command.
 */
export function checkRunCommandSecurity(
  command: string,
  rootPath: string,
  cwd: string,
  security: ModelSecurity | undefined,
): string | null {
  if (!modelSecurityActive(security) || !security) return null;

  if (security.confineToProject) {
    const outside = checkCommandPaths(command, rootPath, cwd);
    if (outside) return outside;
  }

  const pathGlobs = security.denyPaths ? splitLines(security.denyPathGlobs) : [];
  const programs = security.denyPrograms
    ? new Set(splitLines(security.denyProgramsList).map(programBase).filter(Boolean))
    : null;
  const urlGlobs = security.denyUrls ? splitLines(security.denyUrlGlobs) : [];

  if (!pathGlobs.length && !programs?.size && !urlGlobs.length) return null;

  if (urlGlobs.length) {
    for (const url of extractUrls(command)) {
      const pattern = matchDeniedUrl(url, urlGlobs);
      if (pattern) return denyUrlMessage(url, pattern);
    }
  }

  if (!pathGlobs.length && !programs?.size) return null;

  const root = normalizeAbs(rootPath);
  const current = normalizeAbs(cwd);
  return walkCommand(command, current, 0, (hit) => {
    if (hit.program && programs?.has(programBase(hit.program))) {
      return denyProgramMessage(hit.program);
    }
    if (hit.path && pathGlobs.length) {
      if (hit.path.startsWith('~')) {
        const pattern = pathGlobs.find((item) => item.includes('~') || item === hit.path);
        if (pattern) return denyPathMessage(hit.path, pattern);
        return null;
      }
      const pattern = matchDeniedPath(hit.path, pathGlobs, root);
      if (pattern) return denyPathMessage(hit.path, pattern);
    }
    return null;
  });
}

/** Why `fetch_page_text` must not run, or null when the URL is allowed. */
export function checkFetchUrlSecurity(url: string, security: ModelSecurity | undefined): string | null {
  if (!security?.denyUrls) return null;
  const patterns = splitLines(security.denyUrlGlobs);
  if (!patterns.length) return null;
  const pattern = matchDeniedUrl(url, patterns);
  if (!pattern) return null;
  return `URL «${url}» закрыт ограничением модели (шаблон «${pattern}»).`;
}