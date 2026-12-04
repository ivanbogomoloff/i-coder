/** Shared protocol between project-search bridge and worker. */

export type SearchSnippetLine = {
  line: number;
  text: string;
};

export type SearchHit = {
  kind: 'file' | 'content';
  path: string;
  score: number;
  line?: number;
  /** Inclusive end of a range hit (embedding chunks). */
  endLine?: number;
  preview?: string;
  /** Up to 10 source lines around the match. */
  snippet?: SearchSnippetLine[];
  /** Stable id for embedding chunks of the same file. */
  id?: string;
};

export type IndexFile = {
  path: string;
  content: string;
};

/** One match inside a file. Columns are 0-based UTF-16 offsets, the same units CodeMirror uses. */
export type TextSearchMatch = {
  line: number;
  column: number;
  endColumn: number;
  /** Line text, clipped when the source line is very long. */
  text: string;
  /** Start of the match inside `text` (UTF-16). */
  matchStart: number;
  /** Exclusive end of the match inside `text` (UTF-16). */
  matchEnd: number;
};

export type TextSearchFileGroup = {
  path: string;
  matches: TextSearchMatch[];
};

export type TextSearchQuery = {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
};

export type TextSearchOptions = TextSearchQuery & {
  include: string;
  exclude: string;
  /** Search only buffers of files open in editor tabs. */
  onlyOpenFiles: boolean;
  /** Apply `.gitignore`, project search rules and user exclude paths. */
  useIgnoreFiles: boolean;
  maxResults?: number;
  maxFiles?: number;
};

export type TextSearchResult = {
  files: TextSearchFileGroup[];
  matchCount: number;
  fileCount: number;
  truncated: boolean;
  /** Set when the query is not a valid regular expression, or the search backend failed. */
  error?: string;
};

export type SearchWorkerRequest =
  | { type: 'reset' }
  /** Replace the whole index with `files` in one pass (one fuse rebuild). */
  | { type: 'restore'; files: IndexFile[] }
  | { type: 'upsertBatch'; files: IndexFile[] }
  | { type: 'remove'; path: string }
  | { type: 'removeMany'; paths: string[] }
  | {
      type: 'search';
      id: number;
      query: string;
      limit: number;
      scope?: string;
      strict?: boolean;
      regex?: boolean;
      /** Most-recent-first paths. Matching hits of the same kind are ranked ahead of the rest. */
      recentPaths?: string[];
    }
  | {
      type: 'textSearch';
      id: number;
      query: string;
      caseSensitive: boolean;
      wholeWord: boolean;
      regex: boolean;
      include: string;
      exclude: string;
      maxResults: number;
      maxFiles: number;
    }
  | { type: 'stats'; id: number };

export type SearchWorkerResponse =
  | { type: 'ready' }
  | { type: 'indexed'; count: number }
  | { type: 'results'; id: number; items: SearchHit[] }
  | { type: 'textResults'; id: number; result: TextSearchResult }
  | { type: 'stats'; id: number; files: number; bytes: number };
