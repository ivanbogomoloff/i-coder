import type { GitIgnoreMatcher } from './gitignore';
import { isHardcodedSkip, pathHasHardcodedSkip } from './gitignore';
import {
  maskData,
  scanData,
  type MaskedDataKind,
} from './client-data-masker';

export const CONTEXT_CHAR_LIMIT = 10_000;
export const TABULAR_SAMPLE_LINES = 5;

export type ContextFileStatus = 'ok' | 'truncated' | 'sample' | 'ignored';

export type PrepareContextResult = {
  status: ContextFileStatus;
  /** Missing when ignored. */
  content?: string;
  note?: string;
  totalLines?: number;
};

const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'bmp', 'tif', 'tiff', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'pdf',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'ogg', 'flac',
  'zip', 'gz', 'tgz', 'bz2', '7z', 'rar', 'tar',
  'exe', 'dll', 'so', 'dylib', 'bin', 'dat',
  'wasm', 'pyc', 'class', 'o', 'a',
  'sqlite', 'db',
]);

const TABULAR_TEXT_EXTS = new Set(['csv', 'tsv']);
const TABULAR_BINARY_EXTS = new Set(['xlsx', 'xls', 'ods']);

const TEXT_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'json', 'md', 'markdown', 'mkd', 'txt',
  'css', 'scss', 'sass', 'less', 'html', 'htm', 'svelte', 'vue', 'go', 'rs', 'py', 'yml', 'yaml',
  'toml', 'env', 'sh', 'bash', 'zsh', 'ksh', 'svg', 'xml', 'xsl', 'xsd', 'java', 'kt', 'kts',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cxx', 'hxx', 'hh', 'cs', 'dart', 'php', 'phtml', 'sql', 'gd',
  'dockerfile', 'gitignore', 'editorconfig', 'prettierrc', 'eslintrc', 'conf', 'ini', 'cfg',
  'graphql', 'gql', 'proto', 'rsx', 'swift', 'rb', 'rake', 'pl', 'pm', 'r', 'lua', 'zig',
  'csv', 'tsv', 'lock', 'map', 'http', 'rest',
]);

const GENERATED_DIR_SEGMENTS = new Set(['dist', 'build', '.svelte-kit', 'node_modules', '.git']);

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * Dotenv files whose values must be masked before they enter LLM context.
 * `.env` and `.env.*` except templates `.env.example*` / `.env.sample*`.
 */
export function isEnvFilePath(path: string): boolean {
  const base = basename(path).toLowerCase();
  if (base === '.env') return true;
  if (!base.startsWith('.env.')) return false;
  if (base === '.env.example' || base.startsWith('.env.example.')) return false;
  if (base === '.env.sample' || base.startsWith('.env.sample.')) return false;
  return true;
}

/** Replace dotenv values with `*` of the same length. Keys, comments, blanks stay. */
export function maskEnvFileContent(content: string): { text: string; masked: boolean } {
  let masked = false;
  const lines = content.split('\n');
  const out = lines.map((line) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return line;
    const m = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/);
    if (!m) return line;
    const [, prefix, key, eq, rawValue] = m;
    const quoted = rawValue.match(/^(")([\s\S]*)(")\s*$/) || rawValue.match(/^(')([\s\S]*)(')\s*$/);
    let value = rawValue;
    let trailing = '';
    if (quoted) {
      value = quoted[2];
    } else {
      const hash = rawValue.search(/(^|\s)#/);
      if (hash >= 0) {
        trailing = rawValue.slice(hash);
        value = rawValue.slice(0, hash).trimEnd();
      } else {
        value = rawValue.trimEnd();
      }
    }
    if (!value) return line;
    masked = true;
    const stars = '*'.repeat(value.length);
    return quoted ? `${prefix}${key}${eq}${stars}` : `${prefix}${key}${eq}${stars}${trailing}`;
  });
  return { text: out.join('\n'), masked };
}

function extOf(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

function isMinifiedName(path: string): boolean {
  const base = basename(path).toLowerCase();
  return /\.min\.(js|css|mjs|cjs)$/.test(base);
}

/** Path segments that mark generated / vendor trees. */
export function isGeneratedPath(relPath: string): boolean {
  if (isMinifiedName(relPath)) return true;
  return relPath.split('/').filter(Boolean).some((seg) => GENERATED_DIR_SEGMENTS.has(seg));
}

export function isBinaryExt(path: string): boolean {
  const ext = extOf(path);
  if (TABULAR_BINARY_EXTS.has(ext)) return true;
  return BINARY_EXTS.has(ext);
}

export function isTabularText(path: string): boolean {
  return TABULAR_TEXT_EXTS.has(extOf(path));
}

export function isTextLikePath(path: string): boolean {
  const base = basename(path);
  if (/^Dockerfile$/i.test(base) || base.startsWith('.')) return true;
  const ext = extOf(path);
  if (!ext) return true;
  if (BINARY_EXTS.has(ext) || TABULAR_BINARY_EXTS.has(ext)) return false;
  return TEXT_EXTS.has(ext) || TABULAR_TEXT_EXTS.has(ext);
}

/**
 * Should this path be excluded from project_structure / walks?
 * Uses hardcoded skips + generated dirs + optional gitignore.
 */
export function shouldIgnorePath(
  relPath: string,
  isDirectory: boolean,
  gitignore?: GitIgnoreMatcher | null,
): boolean {
  const name = basename(relPath);
  if (isHardcodedSkip(name) || pathHasHardcodedSkip(relPath)) return true;
  if (isGeneratedPath(relPath)) return true;
  if (gitignore?.ignores(relPath, isDirectory)) return true;
  return false;
}

/**
 * Path-only part of prepareContextFile: ignored / generated / gitignored / binary paths are not sent.
 * Use when only the path is needed (no body read).
 */
export function isPathSendable(path: string, gitignore?: GitIgnoreMatcher | null): boolean {
  if (shouldIgnorePath(path, false, gitignore)) return false;
  if (isBinaryExt(path) || !isTextLikePath(path)) return false;
  return true;
}

export type PrepareOpts = {
  /** Locale for notes embedded in content / UI. */
  ru?: boolean;
  gitignore?: GitIgnoreMatcher | null;
  charLimit?: number;
  /** Skip personal-data redaction (default: redact). */
  skipPersonalDataFilter?: boolean;
};

/** @deprecated Prefer MaskedDataKind from client-data-masker; kept for call-site compatibility. */
export type PersonalDataKind = MaskedDataKind;

export type PersonalDataScan = {
  found: boolean;
  kinds: PersonalDataKind[];
};

/** Detect likely personal data patterns (heuristic, not a guarantee). */
export function scanPersonalData(text: string): PersonalDataScan {
  return scanData(text);
}

export function containsPersonalData(text: string): boolean {
  return scanData(text).found;
}

/** Replace detected personal-data patterns with placeholders. */
export function redactPersonalData(text: string): {
  text: string;
  redacted: boolean;
  kinds: PersonalDataKind[];
} {
  return maskData(text);
}

function applyPersonalDataFilter(
  content: string,
  ru: boolean,
  skip?: boolean,
): { content: string; pdNote?: string } {
  // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
  // if (skip) return { content };
  // const { text, redacted, kinds } = maskData(content);
  // if (!redacted) return { content };
  // const label = kinds.filter((k) => k !== 'stopword').join(', ');
  // return {
  //   content: text,
  //   pdNote: ru
  //     ? `Замаскированы возможные ПДн (${label || 'patterns'})`
  //     : `Redacted possible personal data (${label || 'patterns'})`,
  // };
  void ru;
  void skip;
  return { content };
}

/**
 * Classify and optionally transform file content for LLM context.
 */
export function prepareContextFile(
  path: string,
  content: string,
  opts: PrepareOpts = {},
): PrepareContextResult {
  const ru = opts.ru ?? false;
  const limit = opts.charLimit ?? CONTEXT_CHAR_LIMIT;
  const totalLines = content.length ? content.split('\n').length : 0;

  if (shouldIgnorePath(path, false, opts.gitignore)) {
    return {
      status: 'ignored',
      note: ru
        ? 'Пропущен: ignore / generated'
        : 'Skipped: ignore / generated',
      totalLines,
    };
  }

  let body = content;
  let envNote: string | undefined;
  // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
  // if (isEnvFilePath(path)) {
  //   const masked = maskEnvFileContent(body);
  //   body = masked.text;
  //   if (masked.masked) {
  //     envNote = ru ? 'Замаскированы значения .env' : 'Masked .env values';
  //   }
  // }
  void isEnvFilePath;
  void maskEnvFileContent;

  if (isBinaryExt(path) || !isTextLikePath(path)) {
    return {
      status: 'ignored',
      note: ru ? 'Пропущен: бинарный файл' : 'Skipped: binary file',
      totalLines,
    };
  }

  if (isTabularText(path)) {
    const lines = body.split('\n');
    const sample = lines.slice(0, TABULAR_SAMPLE_LINES).join('\n');
    const filtered = applyPersonalDataFilter(sample, ru, opts.skipPersonalDataFilter);
    const note = [ru
      ? `Показаны первые ${TABULAR_SAMPLE_LINES} строк из ${lines.length}`
      : `Showing first ${TABULAR_SAMPLE_LINES} of ${lines.length} lines`, filtered.pdNote]
      .filter(Boolean)
      .join('; ');
    const marker = ru
      ? `[Таблица: ${note}. Полный файл не передан.]`
      : `[Tabular: ${note}. Full file not sent.]`;
    return {
      status: 'sample',
      content: `${marker}\n${filtered.content}`,
      note,
      totalLines: lines.length,
    };
  }

  if (body.length > limit) {
    const truncated = body.slice(0, limit);
    const filtered = applyPersonalDataFilter(truncated, ru, opts.skipPersonalDataFilter);
    const note = [ru
      ? `Обрезан до ${limit} символов (из ${body.length})`
      : `Truncated to ${limit} of ${body.length} chars`, envNote, filtered.pdNote]
      .filter(Boolean)
      .join('; ');
    const marker = ru
      ? `[Обрезано: показаны первые ${limit} из ${body.length} символов]`
      : `[Truncated: showing first ${limit} of ${body.length} chars]`;
    return {
      status: 'truncated',
      content: `${marker}\n${filtered.content}`,
      note,
      totalLines,
    };
  }

  const filtered = applyPersonalDataFilter(body, ru, opts.skipPersonalDataFilter);
  const note = [envNote, filtered.pdNote].filter(Boolean).join('; ') || undefined;
  return {
    status: 'ok',
    content: filtered.content,
    note,
    totalLines,
  };
}

/** Directory name skip used by FS walks (segment-level). */
export function shouldSkipDirName(name: string, gitignore?: GitIgnoreMatcher | null): boolean {
  if (isHardcodedSkip(name)) return true;
  if (GENERATED_DIR_SEGMENTS.has(name)) return true;
  // gitignore checked with full path by callers
  void gitignore;
  return false;
}
