export type SymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'type'
  | 'variable'
  | 'property'
  | 'parameter'
  | 'constant';

export type DefinitionResult = {
  targetPath: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  symbolName: string;
  kind: SymbolKind;
};

export type CompletionItem = {
  label: string;
  type: string;
  detail?: string;
  boost?: number;
};

export type TextEdit = {
  from: number;
  to: number;
  insert: string;
};

export type IndexFile = {
  path: string;
  content: string;
  gen: number;
};

export type MemberAccess = {
  op: '->' | '.' | '::';
  receiver: string | null;
};

export type EnclosingResult = {
  className: string;
  methodName: string;
};

/** One identifier occurrence in the current file, in JavaScript string indexes. */
export type RenameSpan = { from: number; to: number };

/**
 * In-file rename target, or a symbol whose declaration lives in another file
 * (including a named import whose local name is the export name).
 */
/** Declaration bounds in JavaScript string indexes. A variable's scope is its function; a method's is its class. */
export type RenameScopeRange = { from: number; to: number };

export type RenameSpansResult =
  | { crossFile: true; name: string }
  | { name: string; kind: SymbolKind; spans: RenameSpan[]; scope: RenameScopeRange };

export type WorkerRequest =
  | { type: 'open'; gen: number; path: string; content: string }
  | { type: 'edit'; gen: number; path: string; content: string; edits: TextEdit[] }
  | { type: 'release'; path: string }
  | { type: 'remove'; path: string }
  | { type: 'indexBatch'; files: IndexFile[] }
  | { type: 'reset' }
  | { type: 'findDefinition'; id: number; path: string; index: number }
  | { type: 'enclosingAt'; id: number; path: string; index: number }
  | { type: 'renameSpans'; id: number; path: string; index: number }
  | {
      type: 'completions';
      id: number;
      path: string;
      index: number;
      prefix: string;
      member?: MemberAccess;
    }
  | {
      type: 'buildCfg';
      id: number;
      path: string;
      content: string;
      from?: number;
      to?: number;
    };

export type CfgWorkerResult = {
  source: string;
  lines: Record<string, number>;
  truncated: boolean;
};

export type WorkerResponse =
  | { type: 'definition'; id: number; result: DefinitionResult | null }
  | { type: 'enclosing'; id: number; result: EnclosingResult | null }
  | { type: 'renameSpans'; id: number; result: RenameSpansResult | null }
  | { type: 'completions'; id: number; items: CompletionItem[] }
  | { type: 'cfg'; id: number; result: CfgWorkerResult | null }
  | { type: 'error'; id?: number; message: string };
