import type { FileEditMode } from '../../types';

export type { FileEditMode };

export type FileOpName = 'create_file' | 'edit_file' | 'read_file' | 'delete_file';

/** Which chat mode the instruction fragment is built for. */
export type PromptScope = 'agent' | 'plan' | 'ask' | 'terminal' | 'browser';

export type FileTagInput = {
  attrs: string;
  body: string;
  selfClosing: boolean;
  /** Conflict sessions keep git conflict markers inside SEARCH. */
  conflictResolve?: boolean;
};

export type ParsedCreateFile = { type: 'create_file'; path: string; content: string };

export type ParsedEditFile = {
  type: 'edit_file';
  path: string;
  hunks: { search: string; replace: string }[];
  body: string;
  /** Inclusive 1-based range. Set by the line-patches protocol. */
  lineRange?: { startLine: number; endLine: number };
};

export type ParsedReadFile = {
  type: 'read_file';
  path: string;
  startLine?: number;
  endLine?: number;
};

export type ParsedDeleteFile = { type: 'delete_file'; path: string };

export type ParsedFileAction = ParsedCreateFile | ParsedEditFile | ParsedReadFile | ParsedDeleteFile;

export type FileParseError = {
  toolName: string;
  path?: string;
  content: string;
};

export type FileTagOutcome =
  | { ok: true; action: ParsedFileAction }
  | { ok: false; error: FileParseError };

export type ApplyEditResult = { ok: true; text: string } | { ok: false; error: string };

/** One file operation: prompt fragment plus tag parser. */
export interface FileOperation {
  name: FileOpName;
  instruction(scope: PromptScope): string;
  parse(input: FileTagInput): FileTagOutcome;
}

/**
 * One file-edit protocol. The loop picks an implementation and uses it
 * both for the system prompt and for parsing and applying the four file tags.
 */
export interface FileProtocol {
  id: FileEditMode;
  ops: {
    create_file: FileOperation;
    edit_file: FileOperation;
    read_file: FileOperation;
    delete_file: FileOperation;
  };
  /** null allows several edit_file tags in one reply. */
  maxEditsPerReply: number | null;
  readResultNote(): string;
  /** Sentence inside the failed-edit rule of the agent or terminal prompt. */
  editFailureRule(scope: 'agent' | 'terminal'): string;
  /** Bullet in the plan-execution overlay. Includes the leading "- ". */
  planExecutionEditLine(): string;
  applyEdit(before: string, action: ParsedEditFile): ApplyEditResult;
}
