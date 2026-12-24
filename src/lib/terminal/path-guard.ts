/**
 * Path check for `run_command` before the PTY. Strict: nothing may leave the project root.
 * Relative paths are resolved from the current terminal cwd. Only words that can point outside
 * (absolute, `~`, `$HOME`, paths with `..`, bare `cd`) are checked; plain relative names are inside.
 */

/** Device files that shell redirects use all the time. */
const ALLOWED_DEVICES = new Set(['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr']);
const SHELLS_WITH_C = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'powershell', 'pwsh']);
const CD_COMMANDS = new Set(['cd', 'chdir', 'sl', 'set-location']);
const MAX_NESTING = 3;

type Join = 'start' | 'seq' | 'pipe' | 'break';

type Word = {
  text: string;
  /** First word of a simple command (after start, `;`, `&&`, `||`, `|`, `(`). */
  commandStart: boolean;
  /** How this command is joined to the previous one. `;` and `&&` are `seq`. */
  join: Join;
  /** Depth of `()` around this word. A `cd` inside does not change the parent. */
  depth: number;
};

/** Characters a backslash escapes in POSIX shells. Other backslashes stay (Windows paths: `C:\Users`). */
const ESCAPABLE = /["'\\ $;|&()<>`*]/;

/** Splits a shell line into words. Quotes are removed; operators end a command. */
export function splitShellWords(command: string): Word[] {
  const words: Word[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  let nextIsCommand = true;
  let nextJoin: Join = 'start';
  let depth = 0;
  let wordJoin: Join = 'start';
  let wordDepth = 0;

  const flush = () => {
    if (inWord) {
      words.push({ text: cur, commandStart: nextIsCommand, join: wordJoin, depth: wordDepth });
      nextIsCommand = false;
    }
    cur = '';
    inWord = false;
  };

  const beginWord = () => {
    if (!inWord) {
      wordJoin = nextJoin;
      wordDepth = depth;
    }
    inWord = true;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const escapes = c === '\\' && i + 1 < command.length && ESCAPABLE.test(command[i + 1]);
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (escapes && quote === '"') {
        cur += command[++i];
      } else {
        cur += c;
      }
      inWord = true;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      beginWord();
      continue;
    }
    if (escapes) {
      cur += command[++i];
      beginWord();
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    if (c === '&' || c === '|' || c === ';' || c === '(' || c === ')' || c === '\n' || c === '\r') {
      const prev = i > 0 ? command[i - 1] : '';
      const next = command[i + 1] ?? '';
      // `2>&1` and `&>file` are redirects, not separators.
      if (c === '&' && (prev === '>' || prev === '<' || next === '>')) {
        cur += c;
        beginWord();
        continue;
      }
      flush();
      nextIsCommand = true;
      if (c === '&' && next === '&') {
        i += 1;
        nextJoin = 'seq';
      } else if (c === '|' && next === '|') {
        i += 1;
        nextJoin = 'break';
      } else if (c === '|') {
        nextJoin = 'pipe';
      } else if (c === '&') {
        nextJoin = 'break';
      } else if (c === ';' || c === '\n' || c === '\r') {
        nextJoin = 'seq';
      } else if (c === '(') {
        depth += 1;
      } else if (c === ')') {
        depth = Math.max(0, depth - 1);
      }
      continue;
    }
    cur += c;
    beginWord();
  }
  flush();
  return words;
}

/** `2>/dev/null`, `>>x`, `>&2` -> the target part. */
function stripRedirect(text: string): string {
  return text.replace(/^[0-9]*[<>]+&?/, '');
}

function programBaseName(name: string): string {
  const posix = name.replace(/\\/g, '/');
  const slash = posix.lastIndexOf('/');
  const base = (slash >= 0 ? posix.slice(slash + 1) : posix).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

function isShellCommandFlag(text: string): boolean {
  const flag = text.toLowerCase();
  return flag === '-c' || flag === '-command';
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p);
}

/** Absolute, normalized, forward slashes. `..` above the top is dropped (still outside any root). */
export function normalizeAbs(p: string): string {
  const posix = p.replace(/\\/g, '/');
  const drive = /^([a-zA-Z]):/.exec(posix);
  const prefix = drive ? `${drive[1].toLowerCase()}:` : '';
  const body = drive ? posix.slice(2) : posix;
  const out: string[] = [];
  for (const seg of body.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return `${prefix}/${out.join('/')}`;
}

export function isInsideRoot(abs: string, root: string): boolean {
  if (abs === root) return true;
  return abs.startsWith(root.endsWith('/') ? root : `${root}/`);
}

function outsideMessage(path: string, root: string): string {
  return (
    `Путь «${path}» вне корня проекта «${root}». Команда не выполнена. ` +
    'Используйте пути относительно корня проекта.'
  );
}

function checkWord(
  text: string,
  isCommand: boolean,
  rootRaw: string,
  root: string,
  cwd: string,
): string | null {
  if (
    text === '~' ||
    text.startsWith('~/') ||
    text.startsWith('~\\') ||
    /\$\{?(HOME|OLDPWD)\}?/.test(text) ||
    /\$\{?env:(USERPROFILE|HOME)\}?/i.test(text)
  ) {
    return outsideMessage(text, rootRaw);
  }
  let candidate = text;
  if (candidate.startsWith('-') && candidate.includes('=')) {
    candidate = candidate.slice(candidate.indexOf('=') + 1);
  }
  if (!candidate || ALLOWED_DEVICES.has(candidate)) return null;

  const absolute = isAbsolutePath(candidate);
  const hasParent = candidate.split(/[\\/]/).includes('..');
  if (!absolute && !hasParent) return null;
  // The command name itself may be an absolute binary (/usr/bin/env). Its arguments may not.
  if (absolute && isCommand) return null;

  const resolved = normalizeAbs(absolute ? candidate : `${cwd}/${candidate}`);
  return isInsideRoot(resolved, root) ? null : outsideMessage(candidate, rootRaw);
}

/** Next `cd` operand, skipping flags. Empty when `cd` has no path. */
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

/** Directory after `cd`, or `outside` when it leaves the project. */
function cdDestination(target: string, here: string, root: string): string | 'outside' {
  if (
    !target ||
    target === '-' ||
    target === '~' ||
    target.startsWith('~/') ||
    target.startsWith('~\\') ||
    /\$\{?(HOME|OLDPWD)\}?/.test(target) ||
    /\$\{?env:(USERPROFILE|HOME)\}?/i.test(target)
  ) {
    return 'outside';
  }
  const resolved = normalizeAbs(isAbsolutePath(target) ? target : `${here}/${target}`);
  return isInsideRoot(resolved, root) ? resolved : 'outside';
}

function checkWords(words: Word[], rootRaw: string, root: string, cwd: string, nesting: number): string | null {
  // `cd` before `;` or `&&` changes the directory of the next command. `|`, `||`, and `&` do not.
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

    if (word.commandStart && CD_COMMANDS.has(text.toLowerCase())) {
      const target = cdOperand(words, i);
      if (!target || target === '-' || target === '~' || target.startsWith('~/') || target.startsWith('~\\')) {
        return (
          `«cd» без пути или «cd -» может вывести терминал вне корня проекта «${rootRaw}». ` +
          'Команда не выполнена. Укажите относительный путь внутри проекта.'
        );
      }
      const dest = cdDestination(target, here, root);
      if (dest === 'outside') return outsideMessage(target, rootRaw);
      pending = { depth: word.depth, dir: dest };
    }

    const violation = checkWord(text, word.commandStart, rootRaw, root, here);
    if (violation) return violation;

    // `sh -c "..."` and `eval "..."`: the quoted string is a command of its own.
    const prev = words[i - 1];
    const runsInner =
      !!prev &&
      ((isShellCommandFlag(prev.text) && SHELLS_WITH_C.has(programBaseName(words[i - 2]?.text ?? ''))) ||
        (prev.commandStart && prev.text.toLowerCase() === 'eval') ||
        (prev.commandStart && prev.text.toLowerCase() === 'invoke-expression'));
    if (runsInner && nesting < MAX_NESTING) {
      const nested = checkWords(splitShellWords(text), rootRaw, root, here, nesting + 1);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Returns a message for the model when the command would reach outside the project root,
 * or null when every path stays inside. `cwd` is the current shell directory.
 */
export function checkCommandPaths(command: string, rootPath: string, cwd: string): string | null {
  const root = normalizeAbs(rootPath);
  const current = normalizeAbs(cwd);
  if (!isInsideRoot(current, root)) {
    return `Текущий каталог терминала «${cwd}» вне корня проекта «${rootPath}». Команда не выполнена.`;
  }
  return checkWords(splitShellWords(command), rootPath, root, current, 0);
}
