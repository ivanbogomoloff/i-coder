import { assertSafePath, parseLineAttr, pathFromAttrs } from '../xml-attrs';
import type { FileOperation, FileTagInput, FileTagOutcome, PromptScope } from './types';

function pathLabel(path: string | undefined): string {
  return path ? ` ${path}` : '';
}

function hintPath(attrs: string): string | undefined {
  try {
    const path = pathFromAttrs(attrs);
    return path || undefined;
  } catch {
    return undefined;
  }
}

const CREATE_AGENT = `<create_file path="relative/path.ext">
...full file content...
</create_file>
(Creates a new file. Parent dirs are auto-created. CRITICAL: Keep files modular and under 300 lines. If a new logical component requires more than 300 lines, you MUST split it into separate modular files/services. If a single file genuinely needs to be >300 lines, create a skeleton first (minimal interfaces only), then use precise <edit_file> tags in next turns).`;

const CREATE_TERMINAL = `- <create_file path="relative/path.ext">...full file content...</create_file>: create a new file. Parent directories are created automatically. Keep files under 300 lines; split larger logic into modules.`;

const DELETE_AGENT = `<delete_file path="relative/path.ext"/>`;

export function createFileInstruction(scope: PromptScope): string {
  if (scope === 'agent') return CREATE_AGENT;
  if (scope === 'terminal' || scope === 'browser') return CREATE_TERMINAL;
  return '';
}

export function deleteFileInstruction(scope: PromptScope): string {
  if (scope === 'agent') return DELETE_AGENT;
  return '';
}

const NESTED_PROTOCOL_LINE =
  /^\s*<(?:create_file|edit_file)\s+path=|^\s*<(?:run_command|switch_mode)\b/i;
const LEAKED_REASONING_LINE = /^\s*<\/(?:thinking|parameter|thought)>\s*$/i;

/**
 * A create_file whose body swallowed the next protocol tag, or leaked a reasoning closer,
 * is not written. Markdown may quote reasoning tags; a nested protocol tag is never file content.
 */
export function createFileBodyProblem(path: string, body: string): string | null {
  const lines = body.split(/\r?\n/);
  if (lines.some((line) => NESTED_PROTOCOL_LINE.test(line))) {
    return (
      `Error (create_file ${path}): unclosed tag — missing </create_file>. ` +
      `The action was not applied. Re-emit the full tag with a closing </create_file>.`
    );
  }
  if (path.toLowerCase().endsWith('.md')) return null;
  if (lines.some((line) => LEAKED_REASONING_LINE.test(line))) {
    return (
      `Error (create_file ${path}): body contains a leaked reasoning tag ` +
      `(</thinking>, </parameter>, or </thought>). The file was not written. ` +
      `Re-emit the file without those tags.`
    );
  }
  return null;
}

export function parseCreateFile(input: FileTagInput): FileTagOutcome {
  const path = hintPath(input.attrs);
  if (input.selfClosing) {
    return {
      ok: false,
      error: {
        toolName: 'create_file',
        path,
        content:
          `Error (create_file${pathLabel(path)}): self-closing tag is invalid; ` +
          `provide full file content and a closing </create_file>.`,
      },
    };
  }
  try {
    const filePath = pathFromAttrs(input.attrs);
    const content = input.body.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    const problem = createFileBodyProblem(filePath, content);
    if (problem) {
      return { ok: false, error: { toolName: 'create_file', path: filePath, content: problem } };
    }
    return {
      ok: true,
      action: {
        type: 'create_file',
        path: filePath,
        content,
      },
    };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error: {
        toolName: 'create_file',
        path,
        content: `Error (create_file${pathLabel(path)}): ${detail}`,
      },
    };
  }
}

export function parseDeleteFile(input: FileTagInput): FileTagOutcome {
  try {
    let path: string;
    try {
      path = pathFromAttrs(input.attrs);
    } catch {
      path = assertSafePath(input.body.trim());
    }
    return { ok: true, action: { type: 'delete_file', path } };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    const path = hintPath(input.attrs);
    return {
      ok: false,
      error: {
        toolName: 'delete_file',
        path,
        content: `Error (delete_file${pathLabel(path)}): ${detail}`,
      },
    };
  }
}

export function parseReadFile(input: FileTagInput): FileTagOutcome {
  let path = '';
  try {
    try {
      path = pathFromAttrs(input.attrs);
    } catch {
      path = assertSafePath(input.body.trim());
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error: { toolName: 'read_file', content: `Error (read_file): ${detail}` },
    };
  }
  const startLine = parseLineAttr(input.attrs, 'start_line');
  const endLine = parseLineAttr(input.attrs, 'end_line');
  if (!startLine.ok) {
    return {
      ok: false,
      error: {
        toolName: 'read_file',
        path,
        content: `Error (read_file ${path}): start_line="${startLine.raw}" must be an integer >= 1.`,
      },
    };
  }
  if (!endLine.ok) {
    return {
      ok: false,
      error: {
        toolName: 'read_file',
        path,
        content: `Error (read_file ${path}): end_line="${endLine.raw}" must be an integer >= 1.`,
      },
    };
  }
  return {
    ok: true,
    action: { type: 'read_file', path, startLine: startLine.value, endLine: endLine.value },
  };
}

export function createFileOp(): FileOperation {
  return { name: 'create_file', instruction: createFileInstruction, parse: parseCreateFile };
}

export function deleteFileOp(): FileOperation {
  return { name: 'delete_file', instruction: deleteFileInstruction, parse: parseDeleteFile };
}

export function readFileOp(instruction: (scope: PromptScope) => string): FileOperation {
  return { name: 'read_file', instruction, parse: parseReadFile };
}
