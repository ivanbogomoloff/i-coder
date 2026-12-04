import { parsedDocumentReadHint } from '../../parse/markdown';
import { parseLineAttr, pathFromAttrs } from '../xml-attrs';
import { createFileOp, deleteFileOp, readFileOp } from './common-ops';
import { fileLines } from './text';
import type {
  ApplyEditResult,
  FileOperation,
  FileProtocol,
  FileTagInput,
  FileTagOutcome,
  ParsedEditFile,
  PromptScope,
} from './types';

/** Replace an inclusive 1-based line range. An empty replacement deletes those lines. */
export function replaceFileLineRange(
  body: string,
  startLine: number,
  endLine: number,
  replacement: string,
): { ok: true; text: string } | { ok: false; error: string } {
  const lines = fileLines(body);
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    return {
      ok: false,
      error: `Error (edit_file): lines ${startLine}-${endLine} are outside the file (1-${lines.length || 0}). Call <read_file> and use the current line numbers.`,
    };
  }
  const next = lines.slice();
  const newLines = replacement === '' ? [] : replacement.split('\n');
  next.splice(startLine - 1, endLine - startLine + 1, ...newLines);
  const text = next.join('\n');
  const keepNewline = body.endsWith('\n') || body === '';
  return { ok: true, text: text.length > 0 && keepNewline ? `${text}\n` : text };
}

export function linePatchExtraEditMessage(path?: string): string {
  const label = path ? ` ${path}` : '';
  return (
    `Error (edit_file${label}): only one edit_file is allowed per reply. ` +
    `This edit was not applied. Wait for the tool result, then send the next edit with line numbers from the latest read_file.`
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
  const path = hintPath(input.attrs) ?? '';
  const label = path ? ` ${path}` : '';
  if (input.selfClosing) {
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path: path || undefined,
        content:
          `Error (edit_file${label}): use start_line and end_line and a closing </edit_file>. ` +
          `An empty body deletes that line range.`,
      },
    };
  }
  if (/<<<<<<< SEARCH|>>>>>>> REPLACE/.test(input.body)) {
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path: path || undefined,
        content:
          `Error (edit_file${label}): do not use SEARCH/REPLACE. ` +
          `Replace a line range with start_line and end_line.`,
      },
    };
  }
  const startLine = parseLineAttr(input.attrs, 'start_line');
  const endLine = parseLineAttr(input.attrs, 'end_line');
  if (!startLine.ok || !endLine.ok || startLine.value == null || endLine.value == null) {
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path: path || undefined,
        content: `Error (edit_file${label}): start_line and end_line are required integers >= 1.`,
      },
    };
  }
  if (endLine.value < startLine.value) {
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        path: path || undefined,
        content: `Error (edit_file${label}): end_line cannot be less than start_line.`,
      },
    };
  }
  try {
    return {
      ok: true,
      action: {
        type: 'edit_file',
        path: pathFromAttrs(input.attrs),
        hunks: [],
        body: input.body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
        lineRange: { startLine: startLine.value, endLine: endLine.value },
      },
    };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error: {
        toolName: 'edit_file',
        content: `Error (edit_file): ${detail}`,
      },
    };
  }
}

const EDIT_AGENT = `<edit_file path="relative/path.ext" start_line="14" end_line="19">
...replacement lines...
</edit_file>
(Modifies an EXISTING file by replacing an inclusive 1-based line range. start_line and end_line are required. Copy them from the latest <read_file> result for that file. The tag body is the exact replacement. Do not include the N| prefix. An empty body deletes those lines. Never use SEARCH/REPLACE. Never wrap the body in markdown fences. Several <edit_file> tags in one reply are applied in order. A later range on the same file must use line numbers after the earlier replacements in that reply. Always close with </edit_file>).`;

const READ_AGENT = `<read_file path="relative/path.ext" start_line="1" end_line="100"/>
(Read before editing. Each result line is prefixed with N|, the 1-based line number. That prefix is not part of the file. Copy those numbers into <edit_file> start_line and end_line. Context-saving rule: For files longer than about 200 lines, you are FORBIDDEN to read the whole file. Read only the needed range using start_line and end_line to save context tokens. Read the whole file (omit both lines) only when it is short, about 200 lines or less. ${parsedDocumentReadHint('write')})`;

const READ_PLAN = `<read_file path="relative/path.ext" start_line="1" end_line="100"/>
The result prefixes each line with N|. Those numbers are the file's line numbers. They are not part of the file. Later edits copy them into start_line and end_line.
${parsedDocumentReadHint('write')}`;

const READ_ASK = `  <read_file path="relative/path.ext" start_line="1" end_line="100"/>
  Paths must be relative to the root (no absolute, no ".."). The result prefixes each line with N|. That number is the line number, not part of the file.
  ${parsedDocumentReadHint('ask')}`;

const READ_TERMINAL = `- <read_file path="relative/path.ext" start_line="1" end_line="100"/>: read a file or a line range. Each result line is prefixed with N|, the 1-based line number. That prefix is not part of the file. Copy those numbers into edit_file start_line and end_line. Read a file before you edit it. For files longer than about 200 lines, read only the range you need. ${parsedDocumentReadHint('write')}`;

const EDIT_TERMINAL = `- <edit_file path="relative/path.ext" start_line="14" end_line="19">...replacement lines...</edit_file>: replace an inclusive 1-based line range. start_line and end_line are required and come from the latest read_file result. The body is the exact replacement and must not include the N| prefix. An empty body deletes those lines. Never use SEARCH/REPLACE. Never wrap the body in markdown fences. Several edit_file tags in one reply are applied in order. A later range on the same file must use line numbers after the earlier replacements in that reply. Always close with </edit_file>.`;

export const LINE_PATCH_READ_NOTE =
  'Префикс N| — номер строки, не часть файла. Для правки скопируй эти номера в start_line и end_line. В тело edit_file префикс не копируй.';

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
  if (!action.lineRange) {
    return {
      ok: false,
      error: `Error (edit_file ${action.path}): start_line and end_line are required integers >= 1.`,
    };
  }
  return replaceFileLineRange(before, action.lineRange.startLine, action.lineRange.endLine, action.body);
}

export const linePatchesProtocol: FileProtocol = {
  id: 'line-patches',
  ops: {
    create_file: createFileOp(),
    edit_file: editOp,
    read_file: readFileOp(readInstruction),
    delete_file: deleteFileOp(),
  },
  maxEditsPerReply: null,
  readResultNote: () => LINE_PATCH_READ_NOTE,
  editFailureRule(scope) {
    if (scope === 'terminal') {
      return (
        'If an edit_file fails, call <read_file> again and use the new line numbers. ' +
        'Several edit_file tags in one reply are applied in order.'
      );
    }
    return (
      'If edit_file fails, do NOT retry the same start_line and end_line. Call <read_file> again and copy the new line numbers. ' +
      'Several <edit_file> tags in one reply are applied in order.'
    );
  },
  planExecutionEditLine: () =>
    '- edit_file replaces an inclusive line range: start_line and end_line copied from the latest read_file. Do not use SEARCH/REPLACE. Several edit_file tags in one reply are applied in order.',
  applyEdit,
};
