import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, indentRange } from '@codemirror/language';
import { get } from 'svelte/store';
import { editorPrefs } from './editor-prefs';
import { langFor } from './languages';
import { indentConfig, normalizeIndentType, normalizeTabSize } from './indent';

export type PreparedContent = {
  filename: string;
  content: string;
};

type ContentKind = 'json' | 'html' | 'svg' | 'xml' | 'go' | 'sql' | 'py' | 'ts' | 'js' | 'css' | 'txt';

const FILENAME: Record<ContentKind, string> = {
  json: 'data.json',
  html: 'index.html',
  svg: 'image.svg',
  xml: 'data.xml',
  go: 'main.go',
  sql: 'query.sql',
  py: 'main.py',
  ts: 'main.ts',
  js: 'main.js',
  css: 'style.css',
  txt: 'main.txt',
};

function normalizeNewlines(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  return normalized ? `${normalized}\n` : '';
}

function looksLikePython(text: string): boolean {
  return (
    /^(def |class |elif |except |async def )/m.test(text) ||
    /^from\s+\w+\s+import\s+/m.test(text) ||
    /^import\s+\w+\s*$/m.test(text) ||
    /\bprint\s*\(/.test(text) ||
    /__name__\s*==/.test(text)
  );
}

function looksLikeTypeScript(text: string): boolean {
  return (
    /\binterface\s+\w+/.test(text) ||
    /\btype\s+\w+\s*=/.test(text) ||
    /\bimplements\s+\w+/.test(text) ||
    /:\s*(string|number|boolean|any|unknown|void|never)\b/.test(text) ||
    /\bas\s+const\b/.test(text)
  );
}

function looksLikeJavaScript(text: string): boolean {
  return (
    /\b(function|const|let|var|export)\b/.test(text) ||
    /=>/.test(text) ||
    /import\s+.+\s+from\s+['"]/.test(text) ||
    /console\.\w+/.test(text)
  );
}

function detectKind(text: string): ContentKind {
  const trimmed = text.trim();
  if (!trimmed) return 'txt';
  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && parseJson(trimmed) !== undefined) return 'json';
  if (/<svg[\s>]/i.test(trimmed) && !/<html[\s>]/i.test(trimmed)) return 'svg';
  if (/^\s*(<!DOCTYPE\s+html|<html[\s>])/i.test(trimmed) || /<\/(html|body|head|div|p|span|h[1-6])>/i.test(trimmed)) {
    return 'html';
  }
  if (/^\s*<\?xml\b/i.test(trimmed)) return 'xml';
  if (/^package\s+\w+/m.test(trimmed) && /\bfunc\s+/.test(trimmed)) return 'go';
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i.test(trimmed)) return 'sql';
  if (looksLikePython(trimmed) && !looksLikeJavaScript(trimmed) && !looksLikeTypeScript(trimmed)) return 'py';
  if (looksLikeTypeScript(trimmed)) return 'ts';
  if (looksLikeJavaScript(trimmed)) return 'js';
  if (/\{[^}]*:[^}]*\}/.test(trimmed)) return 'css';
  if (/^\s*<[A-Za-z][\w:-]*[\s>]/.test(trimmed) && /<\/[A-Za-z]/.test(trimmed)) return 'xml';
  return 'txt';
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isCompact(src: string): boolean {
  return (src.replace(/\n+$/, '').match(/\n/g)?.length ?? 0) < 2;
}

function expandBraces(src: string): string {
  if (!isCompact(src)) return src;
  let out = '';
  let quote: '"' | "'" | '`' | null = null;
  let escape = false;
  for (const ch of src) {
    if (quote) {
      out += ch;
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\') {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '{') {
      out += '{\n';
      continue;
    }
    if (ch === '}') {
      out = out.replace(/[ \t\n]*$/, '\n');
      out += '}\n';
      continue;
    }
    if (ch === ';') {
      out += ';\n';
      continue;
    }
    out += ch;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

function expandTags(src: string): string {
  if (!isCompact(src)) return src;
  return src.replace(/>\s*</g, '>\n<');
}

function reindent(path: string, source: string): string {
  try {
    const settings = get(editorPrefs);
    const state = EditorState.create({
      doc: source,
      extensions: [
        langFor(path),
        indentConfig(normalizeIndentType(settings.indentType), normalizeTabSize(settings.tabSize)),
      ],
    });
    ensureSyntaxTree(state, state.doc.length, 200);
    return indentRange(state, 0, state.doc.length).apply(state.doc).toString();
  } catch (e) {
    console.warn('autoformat failed', e);
    return source;
  }
}

function formatKind(kind: ContentKind, text: string): string {
  if (kind === 'json') {
    const parsed = parseJson(text.trim());
    if (parsed !== undefined) return `${JSON.stringify(parsed, null, 2)}\n`;
  }
  let source = normalizeNewlines(text);
  if (!source) return source;
  const filename = FILENAME[kind];
  if (kind === 'js' || kind === 'ts' || kind === 'go' || kind === 'css') {
    source = normalizeNewlines(expandBraces(source));
    return reindent(filename, source);
  }
  if (kind === 'html' || kind === 'svg' || kind === 'xml') {
    source = normalizeNewlines(expandTags(source));
    return reindent(filename, source);
  }
  return source;
}

/** Pick a filename and pretty-print pasted snippet content when the language is recognized. */
export function prepareInitialContent(raw: string): PreparedContent {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const kind = detectKind(text);
  return {
    filename: FILENAME[kind],
    content: formatKind(kind, text),
  };
}
