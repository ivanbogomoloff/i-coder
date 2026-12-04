import { parser as jsonParser } from '@lezer/json';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import { findDuplicateJsonKeys } from '../editor/json-duplicate-keys';
import { parseHttpFile } from './parse';
import type { HttpRequestBlock } from './types';

/** `{{name}}` starting at `index`, or null. Same shape as the editor placeholder. */
function placeholderAt(text: string, index: number): { length: number } | null {
  if (text[index] !== '{' || text[index + 1] !== '{') return null;
  const close = text.indexOf('}}', index + 2);
  if (close < 0) return null;
  const inner = text.slice(index + 2, close);
  if (inner.includes('}') || inner.includes('{')) return null;
  return { length: close + 2 - index };
}

/** JSON string of `length` characters, for a bare `{{var}}` used as a value. */
function sameLengthJsonString(length: number): string {
  if (length < 2) return '_'.repeat(length);
  return `"${'_'.repeat(length - 2)}"`;
}

/**
 * Replace `{{env}}` so it is valid JSON and the same length.
 * Inside a string the placeholder becomes underscores; a bare value becomes a JSON string.
 * Length is kept so lint offsets still point at the original document.
 */
export function sanitizeJsonBodyVars(text: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') {
        const next = i + 1 < text.length ? 2 : 1;
        out += text.slice(i, i + next);
        i += next;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        i++;
        continue;
      }
      const placeholder = placeholderAt(text, i);
      if (placeholder) {
        out += '_'.repeat(placeholder.length);
        i += placeholder.length;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    const placeholder = placeholderAt(text, i);
    if (placeholder) {
      out += sameLengthJsonString(placeholder.length);
      i += placeholder.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function shouldLintJsonBody(block: HttpRequestBlock): boolean {
  if (!block.body.trim() || block.bodyStartLine == null) return false;
  if (block.bodyFile || block.multipartParts || block.multipartRaw) return false;
  const ct = block.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  if (/json/i.test(ct)) return true;
  const trimmed = block.body.trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

/** Map an offset inside the request body string to a document position. */
export function bodyOffsetToDocPos(
  doc: { line: (n: number) => { from: number; to: number; number: number } },
  bodyStartLine: number,
  body: string,
  offset: number,
): number {
  const clamped = Math.max(0, Math.min(offset, body.length));
  let line = bodyStartLine;
  let col = 0;
  for (let i = 0; i < clamped; i++) {
    if (body.charCodeAt(i) === 10) {
      line++;
      col = 0;
    } else {
      col++;
    }
  }
  const docLine = doc.line(line + 1);
  return Math.min(docLine.from + col, docLine.to);
}

export type JsonBodyError = { from: number; to: number; message: string };

/**
 * Find syntax and duplicate-key error ranges in a JSON string (offsets within that string).
 * `keyText` is a same-length original used only for key names, so placeholders that were
 * rewritten in `jsonText` are not compared as identical underscores.
 */
export function findJsonBodyErrors(jsonText: string, keyText = jsonText): JsonBodyError[] {
  if (!jsonText.trim()) return [];
  const tree = jsonParser.parse(jsonText);
  const errors: JsonBodyError[] = [];
  tree.iterate({
    enter(node) {
      if (!node.type.isError) return;
      const from = node.from;
      const to = node.to > node.from ? node.to : Math.min(node.from + 1, jsonText.length);
      errors.push({
        from,
        to: Math.max(to, from + (jsonText.length ? 1 : 0)),
        message: 'Синтаксическая ошибка JSON',
      });
      return false;
    },
  });
  const dupes = findDuplicateJsonKeys(jsonText, keyText);
  if (errors.length) return [...errors, ...dupes];

  // Fallback when the tree has no error nodes but JSON.parse still fails (rare).
  try {
    JSON.parse(jsonText);
  } catch (e) {
    const msg = e instanceof SyntaxError ? e.message : 'Синтаксическая ошибка JSON';
    let from = 0;
    const m = /position\s+(\d+)/i.exec(msg);
    if (m) from = Number(m[1]);
    const to = Math.min(from + 1, Math.max(jsonText.length, 1));
    return [
      { from, to, message: msg.replace(/^JSON\.parse:\s*/i, '') || 'Синтаксическая ошибка JSON' },
      ...dupes,
    ];
  }
  return dupes;
}

export function lintHttpJsonBodies(docText: string, doc: EditorView['state']['doc']): Diagnostic[] {
  const blocks = parseHttpFile(docText);
  const out: Diagnostic[] = [];
  for (const block of blocks) {
    if (!shouldLintJsonBody(block) || block.bodyStartLine == null) continue;
    const sanitized = sanitizeJsonBodyVars(block.body);
    for (const err of findJsonBodyErrors(sanitized, block.body)) {
      const from = bodyOffsetToDocPos(doc, block.bodyStartLine, block.body, err.from);
      const to = bodyOffsetToDocPos(doc, block.bodyStartLine, block.body, err.to);
      out.push({
        from,
        to: Math.max(to, from + 1),
        severity: 'error',
        message: err.message,
      });
    }
  }
  return out;
}

/** CodeMirror extensions: JSON body lint + gutter markers. */
export function httpJsonBodyLintExtensions() {
  return [
    linter((view) => lintHttpJsonBodies(view.state.doc.toString(), view.state.doc), {
      delay: 300,
    }),
    lintGutter(),
  ];
}
