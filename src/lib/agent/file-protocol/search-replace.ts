import { parseConflictHunks } from '../../git/merge/conflict-edit';
import { parsedDocumentReadHint } from '../../parse/markdown';
import { pathFromAttrs } from '../xml-attrs';
import { createFileOp, deleteFileOp, readFileOp } from './common-ops';
import type {
  ApplyEditResult,
  FileOperation,
  FileProtocol,
  FileTagInput,
  FileTagOutcome,
  ParsedEditFile,
  PromptScope,
} from './types';

/** Hint when edit_file body has no parseable SEARCH/REPLACE hunks. */
export function editFileEmptyHunksMessage(path: string, body: string): string {
  const hasSearch = /<<<<<<<\s*SEARCH/i.test(body);
  const hasReplace = />>>>>>> REPLACE/i.test(body);
  const hasEquals = /(?:^|\r?\n)=======(?:\r?\n|$)/.test(body);
  let reason: string;
  if (hasSearch && hasReplace && !hasEquals) {
    reason =
      `markers <<<<<<< SEARCH and >>>>>>> REPLACE were found, but the ` +
      `======= separator between SEARCH and REPLACE is missing`;
  } else if (!hasSearch && !hasReplace) {
    reason = `no <<<<<<< SEARCH / ======= / >>>>>>> REPLACE markers found`;
  } else if (hasSearch && hasEquals && !hasReplace) {
    reason =
      `<<<<<<< SEARCH and ======= were found, but >>>>>>> REPLACE is missing ` +
      `and the hunk could not be read`;
  } else {
    reason = `SEARCH/REPLACE hunk could not be parsed`;
  }
  return (
    `Error: edit_file for ${path} has no SEARCH/REPLACE hunks (${reason}). ` +
    `Use this format:\n` +
    `<<<<<<< SEARCH\n` +
    `...\n` +
    `=======\n` +
    `...\n` +
    `>>>>>>> REPLACE`
  );
}

function stripHunkFences(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (
    lines.length >= 2 &&
    /^```\w*\s*$/.test(lines[0].trim()) &&
    lines[lines.length - 1].trim() === '```'
  ) {
    lines.shift();
    lines.pop();
  }
  return lines.join('\n');
}

export function parseSearchReplaceHunks(body: string): { search: string; replace: string }[] {
  const hunks: { search: string; replace: string }[] = [];
  const push = (search: string, replace: string) => {
    hunks.push({
      search: stripHunkFences(search),
      replace: stripHunkFences(replace),
    });
  };
  const re =
    /<<<<<<<\s*SEARCH\s*\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    push(m[1], m[2]);
  }
  if (!hunks.length) {
    const loose =
      /<<<<<<<\s*SEARCH\s*\r?\n?([\s\S]*?)=======\r?\n?([\s\S]*?)>>>>>>> REPLACE/g;
    while ((m = loose.exec(body)) !== null) {
      push(m[1].replace(/\r?\n$/, ''), m[2].replace(/\r?\n$/, ''));
    }
  }
  // Models sometimes omit ======= and put new text after >>>>>>> REPLACE.
  // Only try this when the body has no ======= line (avoid mixing formats).
  if (!hunks.length && !/(?:^|\r?\n)=======(?:\r?\n|$)/.test(body)) {
    const inverted =
      /<<<<<<<\s*SEARCH\s*\r?\n?([\s\S]*?)\r?\n?>>>>>>> REPLACE\r?\n?([\s\S]*?)(?=\r?\n<<<<<<<\s*SEARCH|\s*$)/g;
    while ((m = inverted.exec(body)) !== null) {
      push(m[1].replace(/\r?\n$/, ''), m[2].replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
    }
  }
  // Models sometimes close </edit_file> and omit >>>>>>> REPLACE.
  // Only when no REPLACE marker exists, so a canonical hunk is unchanged.
  if (!hunks.length && !/>>>>>>> REPLACE/.test(body)) {
    const unclosed =
      /<<<<<<<\s*SEARCH\s*\r?\n?([\s\S]*?)\r?\n=======\r?\n?([\s\S]*?)(?=\r?\n<<<<<<<\s*SEARCH|\s*$)/g;
    while ((m = unclosed.exec(body)) !== null) {
      push(m[1].replace(/\r?\n$/, ''), m[2].replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
    }
  }
  return hunks;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length) {
    const i = haystack.indexOf(needle, pos);
    if (i === -1) break;
    count++;
    pos = i + Math.max(needle.length, 1);
  }
  return count;
}

function softLine(line: string): string {
  return line.replace(/[ \t]+/g, ' ').trimEnd();
}

function countSoftMatches(content: string, search: string): number {
  const softLines = content.split('\n').map(softLine);
  const softSearchLines = search.split('\n').map(softLine);
  let count = 0;
  outer: for (let i = 0; i <= softLines.length - softSearchLines.length; i++) {
    for (let j = 0; j < softSearchLines.length; j++) {
      if (softLines[i + j] !== softSearchLines[j]) continue outer;
    }
    count++;
  }
  return count;
}

type SigLine = { norm: string; index: number };

/** Non-blank lines after horizontal-whitespace folding. Blank runs are skipped. */
function significantLines(lines: string[]): SigLine[] {
  const out: SigLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const norm = softLine(lines[i]);
    if (norm.trim() === '') continue;
    out.push({ norm, index: i });
  }
  return out;
}

/** Spans whose non-blank lines equal SEARCH. Blank lines inside the span stay in the file range. */
function blankCollapsedSpans(
  fileLines: string[],
  searchLines: string[],
): { start: number; end: number }[] {
  const fileSig = significantLines(fileLines);
  const searchSig = significantLines(searchLines);
  if (!searchSig.length) return [];
  const spans: { start: number; end: number }[] = [];
  outer: for (let i = 0; i <= fileSig.length - searchSig.length; i++) {
    for (let j = 0; j < searchSig.length; j++) {
      if (fileSig[i + j].norm !== searchSig[j].norm) continue outer;
    }
    spans.push({
      start: fileSig[i].index,
      end: fileSig[i + searchSig.length - 1].index,
    });
  }
  return spans;
}

function replaceLineSpan(lines: string[], start: number, end: number, replace: string): string {
  const mid = replace === '' ? [] : replace.split('\n');
  return [...lines.slice(0, start), ...mid, ...lines.slice(end + 1)].join('\n');
}

function clipLine(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 77)}...` : t;
}

/** One line naming the first non-blank line that does not line up. No file body. */
function searchMismatchHint(content: string, search: string): string {
  const fileLines = content.split('\n');
  const searchLines = search.split('\n');
  const fileSig = significantLines(fileLines);
  const searchSig = significantLines(searchLines);
  if (!searchSig.length) return 'SEARCH has no non-blank lines.';
  let best = 0;
  let bestAt = -1;
  for (let i = 0; i < fileSig.length; i++) {
    let j = 0;
    while (
      j < searchSig.length &&
      i + j < fileSig.length &&
      fileSig[i + j].norm === searchSig[j].norm
    ) {
      j++;
    }
    if (j > best) {
      best = j;
      bestAt = i;
    }
  }
  if (best === 0) {
    return `First mismatch: SEARCH line "${clipLine(searchSig[0].norm)}" was not found.`;
  }
  const wanted = searchSig[best];
  const got = fileSig[bestAt + best];
  const lineNo = got ? got.index + 1 : fileLines.length;
  const gotText = got ? clipLine(got.norm) : '(end of file)';
  return `First mismatch near line ${lineNo}: file has "${gotText}", SEARCH has "${clipLine(wanted.norm)}".`;
}

/** Exact, then whitespace-tolerant, then blank-run-tolerant SEARCH match. Rejects non-unique SEARCH. */
export function applySearchReplace(content: string, search: string, replace: string): string {
  if (!search) throw new Error('Empty SEARCH block is invalid');

  const exactCount = countOccurrences(content, search);
  if (exactCount > 1) {
    throw new Error(
      `SEARCH block matches ${exactCount} times in the file; it must be unique. Expand SEARCH with more surrounding context.`,
    );
  }
  if (exactCount === 1) {
    return content.replace(search, replace);
  }

  const norm = (s: string) => s.replace(/\r\n/g, '\n');
  const c = norm(content);
  const s = norm(search);
  const r = norm(replace);

  const normCount = countOccurrences(c, s);
  if (normCount > 1) {
    throw new Error(
      `SEARCH block matches ${normCount} times in the file; it must be unique. Expand SEARCH with more surrounding context.`,
    );
  }
  if (normCount === 1) {
    return c.replace(s, r);
  }

  const softCount = countSoftMatches(c, s);
  if (softCount > 1) {
    throw new Error(
      `SEARCH block matches ${softCount} times (fuzzy); it must be unique. Expand SEARCH with more surrounding context.`,
    );
  }
  if (softCount === 1) {
    const lines = c.split('\n');
    const searchLines = s.split('\n');
    const softLines = lines.map(softLine);
    const softSearchLines = searchLines.map(softLine);

    outer: for (let i = 0; i <= softLines.length - softSearchLines.length; i++) {
      for (let j = 0; j < softSearchLines.length; j++) {
        if (softLines[i + j] !== softSearchLines[j]) continue outer;
      }
      const before = lines.slice(0, i).join('\n');
      const after = lines.slice(i + softSearchLines.length).join('\n');
      if (!before && !after) return r;
      if (!before) return r + (after ? '\n' + after : '');
      if (!after) return before + '\n' + r;
      return before + '\n' + r + '\n' + after;
    }
  }

  const lines = c.split('\n');
  const spans = blankCollapsedSpans(lines, s.split('\n'));
  if (spans.length > 1) {
    throw new Error(
      `SEARCH block matches ${spans.length} times (blank lines ignored); it must be unique. Expand SEARCH with more surrounding context.`,
    );
  }
  if (spans.length === 1) {
    return replaceLineSpan(lines, spans[0].start, spans[0].end, r);
  }

  const fenceHint = /^```/m.test(search)
    ? ' SEARCH looks like it includes markdown fences — omit ``` around SEARCH/REPLACE.'
    : '';
  throw new Error(
    `SEARCH block not found in file (exact and fuzzy match failed).${fenceHint} ${searchMismatchHint(c, s)}`,
  );
}

function hintPath(attrs: string): string | undefined {
  try {
    const path = pathFromAttrs(attrs);
    return path || undefined;
  } catch {
    return undefined;
  }
}

function parseEditFile(input: FileTagInput): FileTagOutcome {
  const path = hintPath(input.attrs);
  const label = path ? ` ${path}` : '';
  if (input.selfClosing) {
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path,
        content:
          `Error (edit_file${label}): self-closing tag is invalid; ` +
          `provide SEARCH/REPLACE hunks and a closing </edit_file>.`,
      },
    };
  }
  try {
    return {
      ok: true,
      action: {
        type: 'edit_file',
        path: pathFromAttrs(input.attrs),
        hunks: input.conflictResolve ? parseConflictHunks(input.body) : parseSearchReplaceHunks(input.body),
        body: input.body,
      },
    };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path,
        content: `Error (edit_file${label}): ${detail}`,
      },
    };
  }
}

const EDIT_AGENT = `<edit_file path="relative/path.ext">
<<<<<<< SEARCH
...exact existing lines...
=======
...new lines...
>>>>>>> REPLACE
</edit_file>
(Modifies an EXISTING file. SEARCH block must match exactly, be whitespace-sensitive, and unique in the file. Keep SEARCH as small as possible. Empty REPLACE deletes SEARCH lines. Never wrap SEARCH/REPLACE in markdown fences. Never use placeholders or comments like // ... existing code ... inside SEARCH or REPLACE blocks. SEARCH must be the exact current file text. Put several edits of the same file in one <edit_file> as several hunks. You can emit multiple <edit_file> tags for different files in one turn. Always close with </edit_file>).`;

const READ_AGENT = `<read_file path="relative/path.ext" start_line="1" end_line="100"/>
(Read before editing. Context-saving rule: For files longer than about 200 lines, you are FORBIDDEN to read the whole file. Read only the needed range using start_line and end_line to save context tokens. Read the whole file (omit both lines) only when it is short, about 200 lines or less. ${parsedDocumentReadHint('write')})`;

const READ_PLAN = `<read_file path="relative/path.ext" start_line="1" end_line="100"/>
${parsedDocumentReadHint('write')}`;

const READ_ASK = `  <read_file path="relative/path.ext" start_line="1" end_line="100"/>
  Paths must be relative to the root (no absolute, no ".."). Line prefix N| is just a line number.
  ${parsedDocumentReadHint('ask')}`;

const READ_TERMINAL = `- <read_file path="relative/path.ext" start_line="1" end_line="100"/>: read a file or a line range. Read a file before you edit it. For files longer than about 200 lines, read only the range you need. ${parsedDocumentReadHint('write')}`;

const EDIT_TERMINAL = `- <edit_file path="relative/path.ext"> with SEARCH/REPLACE blocks: modify an existing file.
<<<<<<< SEARCH
...exact existing lines...
=======
...new lines...
>>>>>>> REPLACE
  The SEARCH block must match the file exactly (whitespace-sensitive) and be unique in the file. Keep SEARCH as small as possible. An empty REPLACE deletes the SEARCH lines. Never wrap SEARCH/REPLACE in markdown fences. Never use placeholders or comments like // ... existing code ... inside SEARCH or REPLACE blocks. SEARCH must be the exact current file text. Put several edits of the same file in one <edit_file> as several hunks. Always close with </edit_file>. You can edit several files in one turn.`;

export const SEARCH_REPLACE_READ_NOTE =
  'Префикс N| — номер строки, не часть файла. Не копируй его в SEARCH/REPLACE.';

function readInstruction(scope: PromptScope): string {
  if (scope === 'agent') return READ_AGENT;
  if (scope === 'plan') return READ_PLAN;
  if (scope === 'ask') return READ_ASK;
  return READ_TERMINAL;
}

function editInstruction(scope: PromptScope): string {
  if (scope === 'agent') return EDIT_AGENT;
  if (scope === 'terminal' || scope === 'browser') return EDIT_TERMINAL;
  return '';
}

const editOp: FileOperation = {
  name: 'edit_file',
  instruction: editInstruction,
  parse: parseEditFile,
};

function applyEdit(before: string, action: ParsedEditFile): ApplyEditResult {
  if (!action.hunks.length) {
    return { ok: false, error: editFileEmptyHunksMessage(action.path, action.body) };
  }
  try {
    let content = before;
    for (const hunk of action.hunks) {
      content = applySearchReplace(content, hunk.search, hunk.replace);
    }
    return { ok: true, text: content };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    if (detail.includes('SEARCH block not found')) {
      return {
        ok: false,
        error:
          `Error (edit_file ${action.path}): ${detail} The file is unchanged. ` +
          `Do not call <read_file> again. Rebuild SEARCH from the read_file result you already have and copy every blank line as it is.`,
      };
    }
    return { ok: false, error: `Error (edit_file ${action.path}): ${detail}` };
  }
}

export const searchReplaceProtocol: FileProtocol = {
  id: 'search-replace',
  ops: {
    create_file: createFileOp(),
    edit_file: editOp,
    read_file: readFileOp(readInstruction),
    delete_file: deleteFileOp(),
  },
  maxEditsPerReply: null,
  readResultNote: () => SEARCH_REPLACE_READ_NOTE,
  editFailureRule(scope) {
    if (scope === 'terminal') {
      return (
        'If a SEARCH block was not found and you already read that path in this turn and no later tool changed the file, ' +
        'do not call <read_file> again. Rebuild SEARCH from that result and copy every blank line.'
      );
    }
    return (
      'If edit_file fails, do NOT retry the same SEARCH and do NOT call <read_file> again for a path you already read in this turn, ' +
      'unless a later tool changed that file. Rebuild SEARCH from that read and copy every blank line.'
    );
  },
  planExecutionEditLine: () =>
    '- edit_file still uses SEARCH/REPLACE hunks from the protocol above. Do not invent a shorter edit body.',
  applyEdit,
};
