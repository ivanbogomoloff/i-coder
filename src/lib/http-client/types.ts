/** One request block inside a `.http` / `.rest` file. */
export type HttpRequestBlock = {
  /** 0-based line of the request line (METHOD URL). */
  startLine: number;
  /** Exclusive end line index in the document. */
  endLine: number;
  name: string | null;
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  /** Inline body text (may be empty). Not used when bodyFile or multipartParts is set. */
  body: string;
  /**
   * 0-based document line where inline `body` starts.
   * Null when there is no inline body (empty, file ref, or multipart).
   */
  bodyStartLine: number | null;
  /** Relative path from `< ./file` body form. */
  bodyFile: string | null;
  /** Short-form multipart fields when Content-Type is multipart and body uses `name = value`. */
  multipartParts: MultipartPart[] | null;
  /** Raw PhpStorm-style multipart body that still contains `--boundary` and optional `< file` lines. */
  multipartRaw: string | null;
  /** JS source inside `< {% ... %}` before the request line. */
  preScript: string | null;
  /** JS source inside `> {% ... %}` after the request. */
  postScript: string | null;
  /** File-level `@name = value` visible at this request (already merged from above). */
  fileVars: Record<string, string>;
};

export type MultipartPart =
  | { kind: 'text'; name: string; value: string }
  | { kind: 'file'; name: string; path: string; contentType?: string; fileName?: string };

export type ResolvedRequest = {
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  /** Final body bytes as text for display/export; binary multipart uses preparedBody. */
  bodyText: string | null;
  bodyFile: string | null;
  multipartParts: MultipartPart[] | null;
  multipartRaw: string | null;
  postScript: string | null;
  unresolved: string[];
  proxy: string | null;
};

/** One `client.test` call from a pre-request or post-response script. */
export type ScriptTestResult = {
  name: string;
  ok: boolean;
  message: string | null;
};

export type HttpRunResult = {
  id: string;
  at: number;
  method: string;
  url: string;
  /** 0-based request line for scroll-back. */
  startLine: number;
  /** Name after ###, if any. */
  name: string | null;
  status: number | null;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  headers: Record<string, string>;
  bodyText: string;
  /** Request after env substitution — what was (or would have been) sent. */
  requestText: string;
  error: string | null;
  scriptError: string | null;
  /** `client.test` results. Empty when the script did not call `client.test`. */
  tests: ScriptTestResult[];
  /** Lines from `client.log` in pre-request and post-response scripts. */
  logs: string[];
  /** True while the request is in flight and the history row is a placeholder. */
  pending: boolean;
};

export const HTTP_RUN_HISTORY_LIMIT = 50;

export const RESERVED_ENV_KEYS = new Set(['proxy']);

export const MAX_BODY_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
