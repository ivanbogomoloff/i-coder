import type { HttpRequestBlock, MultipartPart } from './types';

const METHOD_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+(\S+)(?:\s+HTTP\/[\d.]+)?\s*$/i;
const VAR_RE = /^@([A-Za-z_][\w.]*)\s*=\s*(.*)$/;
/** JetBrains request id: `@name loginRequest` (not `@name = value`). */
const NAME_META_RE = /^@name\s+(\S+)\s*$/;
/** Other `@directive` lines without `=`. Skipped so they do not drop the request. */
const META_RE = /^@[A-Za-z_][\w.-]*(?:\s+\S.*)?$/;
const SEPARATOR_RE = /^###(.*)$/;
const COMMENT_RE = /^\s*(#|\/\/)/;
const HEADER_RE = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+)\s*:\s*(.*)$/;
const SHORT_PART_RE = /^([^=\s]+)\s*=\s*(.*)$/;
const FILE_REF_RE = /^<\s+(\S+)(?:\s*;\s*type\s*=\s*(\S+))?\s*$/i;
const SCRIPT_END = '%}';
const PRE_SCRIPT_RE = /^<\s*\{%/;
const POST_SCRIPT_RE = /^>\s*\{%/;

function isBlank(line: string): boolean {
  return line.trim() === '';
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function contentTypeValue(headers: { name: string; value: string }[]): string {
  const hit = headers.find((h) => h.name.toLowerCase() === 'content-type');
  return hit?.value ?? '';
}

function isMultipart(headers: { name: string; value: string }[]): boolean {
  return /multipart\/form-data/i.test(contentTypeValue(headers));
}

function parseShortMultipart(lines: string[]): MultipartPart[] | null {
  if (lines.length === 0) return null;
  const parts: MultipartPart[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || COMMENT_RE.test(line)) continue;
    const m = SHORT_PART_RE.exec(line);
    if (!m) return null;
    const name = m[1];
    const rhs = m[2].trim();
    const file = FILE_REF_RE.exec(rhs);
    if (file) {
      parts.push({
        kind: 'file',
        name,
        path: file[1],
        contentType: file[2],
        fileName: file[1].split(/[/\\]/).pop(),
      });
    } else {
      parts.push({ kind: 'text', name, value: rhs });
    }
  }
  return parts.length ? parts : null;
}

function looksLikeShortMultipart(lines: string[]): boolean {
  const meaningful = lines.map((l) => l.trim()).filter((l) => l && !COMMENT_RE.test(l));
  if (!meaningful.length) return false;
  if (meaningful.some((l) => l.startsWith('--'))) return false;
  return meaningful.every((l) => SHORT_PART_RE.test(l));
}

type BodyParse = {
  body: string;
  /** Absolute 0-based line of inline body start, or null. */
  bodyStartLine: number | null;
  bodyFile: string | null;
  multipartParts: MultipartPart[] | null;
  multipartRaw: string | null;
  postScript: string | null;
};

function readScriptAt(
  lines: string[],
  start: number,
  end: number,
): { source: string | null; next: number } {
  const first = lines[start].trimStart();
  const marker = first.indexOf('{%');
  const after = marker >= 0 ? first.slice(marker + 2) : '';
  const scriptLines: string[] = [];

  if (after.includes(SCRIPT_END)) {
    scriptLines.push(after.slice(0, after.indexOf(SCRIPT_END)));
    return { source: scriptLines.join('\n').trim() || null, next: start + 1 };
  }
  if (after.trim()) scriptLines.push(after);

  let i = start + 1;
  for (; i < end; i++) {
    const line = lines[i];
    const endIdx = line.indexOf(SCRIPT_END);
    if (endIdx >= 0) {
      scriptLines.push(line.slice(0, endIdx));
      i++;
      break;
    }
    scriptLines.push(line);
  }
  return { source: scriptLines.join('\n').trim() || null, next: i };
}

function extractScript(lines: string[]): { bodyLines: string[]; postScript: string | null } {
  let scriptStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (POST_SCRIPT_RE.test(lines[i].trimStart())) {
      scriptStart = i;
      break;
    }
  }
  if (scriptStart < 0) return { bodyLines: lines, postScript: null };
  const { source } = readScriptAt(lines, scriptStart, lines.length);
  return { bodyLines: lines.slice(0, scriptStart), postScript: source };
}

function parseBody(
  lines: string[],
  headers: { name: string; value: string }[],
  bodyBaseLine: number,
): BodyParse {
  const { bodyLines, postScript } = extractScript(lines);
  let start = 0;
  let end = bodyLines.length;
  while (start < end && isBlank(bodyLines[start])) start++;
  while (end > start && isBlank(bodyLines[end - 1])) end--;
  const trimmed = bodyLines.slice(start, end);
  const empty = {
    body: '',
    bodyStartLine: null as number | null,
    bodyFile: null as string | null,
    multipartParts: null as MultipartPart[] | null,
    multipartRaw: null as string | null,
    postScript,
  };

  if (trimmed.length === 1) {
    const file = FILE_REF_RE.exec(trimmed[0].trim());
    if (file) {
      return { ...empty, bodyFile: file[1] };
    }
  }

  if (isMultipart(headers)) {
    if (looksLikeShortMultipart(trimmed)) {
      return { ...empty, multipartParts: parseShortMultipart(trimmed) };
    }
    return { ...empty, multipartRaw: trimmed.join('\n') };
  }

  if (!trimmed.length) return empty;

  return {
    body: trimmed.join('\n'),
    bodyStartLine: bodyBaseLine + start,
    bodyFile: null,
    multipartParts: null,
    multipartRaw: null,
    postScript,
  };
}

type Seg = {
  name: string | null;
  /** Inclusive start line of segment content (after ###). */
  from: number;
  /** Exclusive end. */
  to: number;
};

function splitSegments(lines: string[]): Seg[] {
  const seps: { line: number; name: string | null }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = SEPARATOR_RE.exec(lines[i]);
    if (!m) continue;
    const name = m[1].trim() || null;
    seps.push({ line: i, name });
  }

  if (seps.length === 0) {
    return [{ name: null, from: 0, to: lines.length }];
  }

  const out: Seg[] = [];
  if (seps[0].line > 0) {
    out.push({ name: null, from: 0, to: seps[0].line });
  }
  for (let i = 0; i < seps.length; i++) {
    const from = seps[i].line + 1;
    const to = i + 1 < seps.length ? seps[i + 1].line : lines.length;
    out.push({ name: seps[i].name, from, to });
  }
  return out;
}

function parseSegment(
  lines: string[],
  seg: Seg,
  inheritedVars: Record<string, string>,
): { block: HttpRequestBlock | null; vars: Record<string, string> } {
  const vars = { ...inheritedVars };
  let preScript: string | null = null;
  let requestName: string | null = null;
  let i = seg.from;
  while (i < seg.to) {
    const line = lines[i];
    if (isBlank(line) || COMMENT_RE.test(line)) {
      i++;
      continue;
    }
    const nm = NAME_META_RE.exec(line.trim());
    if (nm) {
      requestName = nm[1];
      i++;
      continue;
    }
    const vm = VAR_RE.exec(line.trim());
    if (vm) {
      vars[vm[1]] = vm[2].trim();
      i++;
      continue;
    }
    if (META_RE.test(line.trim())) {
      i++;
      continue;
    }
    if (PRE_SCRIPT_RE.test(line.trimStart())) {
      const read = readScriptAt(lines, i, seg.to);
      if (read.source) preScript = preScript ? `${preScript}\n${read.source}` : read.source;
      i = read.next;
      continue;
    }
    break;
  }

  while (i < seg.to && (isBlank(lines[i]) || COMMENT_RE.test(lines[i]))) i++;
  if (i >= seg.to) return { block: null, vars };

  const reqMatch = METHOD_RE.exec(lines[i].trim());
  if (!reqMatch) return { block: null, vars };

  const method = reqMatch[1].toUpperCase();
  const url = reqMatch[2];
  const startLine = i;
  i++;

  const headers: { name: string; value: string }[] = [];
  while (i < seg.to) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      break;
    }
    if (COMMENT_RE.test(line)) {
      i++;
      continue;
    }
    if (POST_SCRIPT_RE.test(line.trimStart())) break;
    const hm = HEADER_RE.exec(line);
    if (!hm) break;
    headers.push({ name: hm[1], value: hm[2] });
    i++;
  }

  const bodyBaseLine = i;
  const bodySource = lines.slice(i, seg.to);
  const body = parseBody(bodySource, headers, bodyBaseLine);

  return {
    block: {
      startLine,
      endLine: seg.to,
      name: seg.name ?? requestName,
      method,
      url,
      headers,
      body: body.body,
      bodyStartLine: body.bodyStartLine,
      bodyFile: body.bodyFile,
      multipartParts: body.multipartParts,
      multipartRaw: body.multipartRaw,
      preScript,
      postScript: body.postScript,
      fileVars: { ...vars },
    },
    vars,
  };
}

/** Parse a `.http` document into request blocks. */
export function parseHttpFile(text: string): HttpRequestBlock[] {
  const lines = stripBom(text).replace(/\r\n/g, '\n').split('\n');
  const segments = splitSegments(lines);
  const blocks: HttpRequestBlock[] = [];
  let vars: Record<string, string> = {};
  for (const seg of segments) {
    const { block, vars: next } = parseSegment(lines, seg, vars);
    vars = next;
    if (block) blocks.push(block);
  }
  return blocks;
}

/** Request that contains the given 0-based line, or the nearest above. */
export function requestAtLine(blocks: HttpRequestBlock[], line: number): HttpRequestBlock | null {
  if (!blocks.length) return null;
  let best: HttpRequestBlock | null = null;
  for (const b of blocks) {
    if (line >= b.startLine && line < b.endLine) return b;
    if (b.startLine <= line) best = b;
  }
  return best ?? blocks[0];
}

export function isHttpClientPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const lower = path.toLowerCase();
  return lower.endsWith('.http') || lower.endsWith('.rest');
}
