import { structuredPatch } from 'diff';
import type { ChatMode, FileEditMode, ModelSecurity } from '../types';
import type { ProjectFs } from './tools';
import { decodeXmlEntities, scanRunCommand } from './run-command-scan';
import { callMcpTool } from '../mcp/client';
import { assertSafePath, attrValue, parseLineAttr, pathFromAttrs } from './xml-attrs';
import { createFileBodyProblem } from './file-protocol/common-ops';
import { linePatchExtraEditMessage, parseSearchReplaceHunks, resolveFileProtocol } from './file-protocol';
import { applyAutomationScriptEdit } from '../automation/script-chat';
import { withFileQueue, withFileQueues } from './file-queue';
import { fileLines } from './file-protocol/text';
import type { FileProtocol } from './file-protocol';

export { assertSafePath } from './xml-attrs';
export { applySearchReplace, editFileEmptyHunksMessage, replaceFileLineRange } from './file-protocol';
import { closePathsUnder, remapOpenPaths, setOpenFileContent } from '../fs/editor';
import { recordAgentCreate, recordAgentEdit, recordAgentRename } from './agent-review';
import { noteAgentDelete, noteAgentWrite } from '../embedding/agent-scope';
import {
  captureTreeNode,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  refreshTreeAfterMove,
  refreshTreeDir,
  unmarkChanged,
  unmarkChangedUnder,
  withFileBusy,
} from '../fs/store';
import { parentDirOf } from '../fs/tree-patch';
// Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
// import { isEnvFilePath, maskEnvFileContent } from '../llm/context-filter';
import { isParsedDocumentPath, parseDocumentBytes } from '../parse/parse-document';
import { isProjectSearchAvailable, searchProject } from '../search/project-search';
import {
  agentTerminalCwd,
  pendingAgentCommand,
  pollAgentCommand,
  runAgentCommand,
  type AgentRunOutcome,
} from '../terminal/agent-run';
import { checkFetchUrlSecurity, checkRunCommandSecurity } from '../terminal/model-security';
import type { SearchHit } from '../search/types';
import { conflictEditRejection } from '../git/merge/conflict-edit';
import { executeSessionDbQuery } from '../db/agent-run';
import { executeSessionHttpRequest, readHttpSource } from '../http-client/agent-run';
import { runFetchPageText, runWebSearch } from './web-tools';
import {
  runBrowserClick,
  runBrowserKey,
  runBrowserNavigate,
  runBrowserScroll,
  runBrowserSnapshot,
  runBrowserType,
} from './browser-tools';

function bodyForModel(path: string, body: string): string {
  // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
  // if (!isEnvFilePath(path)) return body;
  // return maskEnvFileContent(body).text;
  void path;
  return body;
}

export type XmlAction =
  | { type: 'create_file'; path: string; content: string }
  | {
      type: 'edit_file';
      path: string;
      hunks: { search: string; replace: string }[];
      /** Raw tag body; used when hunks fail to parse. */
      body: string;
      /** HTTP chat: replace this inclusive 1-based range instead of SEARCH/REPLACE. */
      lineRange?: { startLine: number; endLine: number };
    }
  | { type: 'read_file'; path: string; startLine?: number; endLine?: number }
  | { type: 'search_code'; query: string; pathFilter?: string; regex: boolean }
  | { type: 'list_directory'; path: string }
  | { type: 'delete_directory'; path: string }
  | { type: 'delete_file'; path: string }
  | { type: 'rename_file'; from: string; to: string }
  /** Terminal mode only: one shell command in the agent PTY. Runs through the Rust gate. */
  | { type: 'run_command'; command: string }
  /** Terminal mode only: wait for the command that is already running. */
  | { type: 'poll_command' }
  /** HTTP chat: run one request from the bound `.http` file. */
  | { type: 'http_request'; path: string; line: number; needBody: boolean }
  /** Database chat: run one statement in the connection's SQL editor. */
  | { type: 'db'; conn: string; query: string }
  /** Desktop web search. The active provider replaces the built-in one. */
  | { type: 'web_search'; query: string }
  /** Desktop page fetch: cleaned markdown, not the search provider. */
  | { type: 'fetch_page_text'; url: string }
  /** Desktop MCP tool. The catalog is appended to the system prompt when tools are connected. */
  | { type: 'use_mcp_tool'; serverName: string; toolName: string; arguments: Record<string, unknown> }
  /** General desktop agent: one switch into code, terminal, or browser. The loop applies it. */
  | { type: 'switch_mode'; mode: 'code' | 'terminal' | 'browser' }
  /** Embedded browser. Only the desktop «Агент (Браузер)» mode may run these. */
  | { type: 'browser_navigate'; url: string }
  | { type: 'browser_snapshot' }
  | { type: 'browser_click'; id: number }
  | { type: 'browser_type'; id: number; text: string }
  | { type: 'browser_key'; key: string }
  | { type: 'browser_scroll'; dy: number }
  /** Automation-script chat: edit the open inline script. No path. */
  | { type: 'edit_script'; body: string; hunks: { search: string; replace: string }[] };

export type StageEvent = {
  type: 'start_stage' | 'complete_stage';
  name: string;
};

export type XmlExecResult = {
  toolName: string;
  path?: string;
  content: string;
};

export type ParsedXmlReply = {
  thought: string | null;
  actions: XmlAction[];
  /** Stage status tags in document order. They do not mutate the disk. */
  stages: StageEvent[];
  done: boolean;
  /** Write/protocol tags that were present but could not be executed. */
  parseErrors: XmlExecResult[];
};

const WRITE_ACTIONS = new Set([
  'create_file',
  'edit_file',
  'edit_script',
  'delete_directory',
  'delete_file',
  'rename_file',
]);

export function isWriteAction(a: XmlAction): boolean {
  return WRITE_ACTIONS.has(a.type);
}

/** Path label for tool results / errors (rename uses from→to). */
export function actionPathLabel(action: XmlAction): string {
  if (action.type === 'rename_file') return `${action.from} → ${action.to}`;
  if (action.type === 'run_command') {
    return action.command.length > 120 ? `${action.command.slice(0, 117)}...` : action.command;
  }
  if (action.type === 'poll_command') return '';
  if (action.type === 'search_code') return action.pathFilter ?? '';
  if (action.type === 'db') return action.conn;
  if (action.type === 'web_search') return action.query;
  if (action.type === 'fetch_page_text') return action.url;
  if (action.type === 'use_mcp_tool') return `${action.serverName}/${action.toolName}`;
  if (action.type === 'browser_navigate') return action.url;
  if (action.type === 'browser_snapshot') return '';
  if (action.type === 'browser_click' || action.type === 'browser_type') return String(action.id);
  if (action.type === 'browser_key') return action.key;
  if (action.type === 'browser_scroll') return String(action.dy);
  if (action.type === 'switch_mode') return action.mode;
  if (action.type === 'edit_script') return '';
  return action.path;
}

function sameProjectPath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return norm(a) === norm(b);
}

function innerTagText(body: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(body);
  if (!match) return null;
  return decodeXmlEntities(match[1].trim());
}

function stripOuterFences(text: string): string {
  let t = text.trim();
  const fenced = /^```(?:xml|html|text)?\s*\n([\s\S]*?)\n```$/i.exec(t);
  if (fenced) t = fenced[1].trim();
  return t;
}

function hasNeedBody(attrs: string): boolean {
  const quoted = attrValue(attrs, 'need_body');
  if (quoted != null) return /^(true|1|yes)$/i.test(quoted.trim());
  return /(?:^|\s)need_body(?=\s|$)/.test(attrs);
}

function pathHintFromAttrs(kind: string, attrs: string): string | undefined {
  try {
    if (kind === 'rename_file') {
      const fromRaw = attrValue(attrs, 'from');
      const toRaw = attrValue(attrs, 'to');
      if (fromRaw && toRaw) return `${assertSafePath(fromRaw)} → ${assertSafePath(toRaw)}`;
      return undefined;
    }
    const p = pathFromAttrs(attrs, kind === 'list_directory');
    return p || undefined;
  } catch {
    return undefined;
  }
}

/** After stripping closed tags, leftover open write tags were never executed. */
function collectUnclosedWriteErrors(text: string): XmlExecResult[] {
  const stripped = text.replace(
    /<(create_file|edit_file|edit_script|read_file|search_code|list_directory|delete_directory|delete_file|rename_file|http_request|db|web_search|fetch_page_text|use_mcp_tool|browser_navigate|browser_snapshot|browser_click|browser_type|browser_key|browser_scroll)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi,
    '',
  );
  const openRe =
    /<(create_file|edit_file|edit_script|delete_directory|delete_file|rename_file|db|search_code)\b([^>]*)>/i;
  const open = openRe.exec(stripped);
  if (!open) return [];
  const kind = open[1].toLowerCase();
  const attrs = open[2] ?? '';
  const path = pathHintFromAttrs(kind, attrs);
  const label = path ? ` ${path}` : '';
  return [
    {
      toolName: kind,
      path,
      content:
        `Error (${kind}${label}): unclosed tag — missing </${kind}>. ` +
        `The action was not applied. Re-emit the full tag with a closing </${kind}>.`,
    },
  ];
}

const STAGE_TAG_RE = /<(start_stage|complete_stage)\b([^>]*?)\s*(?:\/\s*>|>\s*<\/\1>)/gi;

/** Closed stage-status tags in document order. Incomplete tags are ignored. */
export function parseStageEvents(raw: string): StageEvent[] {
  const text = stripOuterFences(raw);
  const events: StageEvent[] = [];
  const re = new RegExp(STAGE_TAG_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = attrValue(m[2] ?? '', 'name')?.trim();
    if (!name) continue;
    const type = m[1].toLowerCase();
    if (type !== 'start_stage' && type !== 'complete_stage') continue;
    events.push({ type, name });
  }
  return events;
}

function collectStageParseErrors(text: string): XmlExecResult[] {
  const errors: XmlExecResult[] = [];
  const re = new RegExp(STAGE_TAG_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const kind = m[1].toLowerCase();
    const name = attrValue(m[2] ?? '', 'name')?.trim();
    if (name) continue;
    errors.push({
      toolName: kind,
      content:
        `Error (${kind}): missing name attribute. ` +
        `Re-emit <${kind} name="Exact stage heading"/>.`,
    });
  }
  return errors;
}

export type ParseXmlOptions = {
  /** Conflict-resolve session: edit_file hunks use the conflict parser. Forces SEARCH/REPLACE. */
  conflictResolve?: boolean;
  /** HTTP chat: edit_file is a start_line/end_line replacement, and http_request is allowed. */
  httpClient?: boolean;
  /** Database chat: the only action tag is db. */
  dbClient?: boolean;
  /** Session file protocol. Ignored for HTTP chats and conflict-resolve chats. */
  fileProtocol?: FileEditMode;
  /** Automation-script chat: parse `<edit_script>` and refuse project-file writes. */
  automationScript?: boolean;
};

const FILE_TAG_NAMES = new Set(['create_file', 'edit_file', 'read_file', 'delete_file']);

const BROWSER_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

function browserId(attrs: string, tool: string): { ok: true; id: number } | { ok: false; error: XmlExecResult } {
  const raw = attrValue(attrs, 'id')?.trim() ?? '';
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1 || id > 80) {
    return {
      ok: false,
      error: {
        toolName: tool,
        content: `Error (${tool}): id must be an integer from the latest snapshot.`,
      },
    };
  }
  return { ok: true, id };
}

function parseBrowserAction(
  kind: string,
  attrs: string,
): { ok: true; action: XmlAction } | { ok: false; error: XmlExecResult } {
  if (kind === 'browser_navigate') {
    const url = decodeXmlEntities(attrValue(attrs, 'url')?.trim() ?? '');
    if (!url || !/^https?:\/\//i.test(url)) {
      return {
        ok: false,
        error: { toolName: kind, content: 'Error (browser_navigate): url must be http or https.' },
      };
    }
    return { ok: true, action: { type: 'browser_navigate', url } };
  }
  if (kind === 'browser_snapshot') return { ok: true, action: { type: 'browser_snapshot' } };
  if (kind === 'browser_click' || kind === 'browser_type') {
    const id = browserId(attrs, kind);
    if (!id.ok) return id;
    if (kind === 'browser_click') return { ok: true, action: { type: 'browser_click', id: id.id } };
    const text = decodeXmlEntities(attrValue(attrs, 'text') ?? '');
    if (!text.trim()) {
      return {
        ok: false,
        error: { toolName: kind, content: 'Error (browser_type): missing text.' },
      };
    }
    if (text.length > 4000) {
      return {
        ok: false,
        error: { toolName: kind, content: 'Error (browser_type): text is too long.' },
      };
    }
    return { ok: true, action: { type: 'browser_type', id: id.id, text } };
  }
  if (kind === 'browser_key') {
    const key = attrValue(attrs, 'key')?.trim() ?? '';
    if (!BROWSER_KEYS.has(key)) {
      return {
        ok: false,
        error: {
          toolName: kind,
          content: 'Error (browser_key): key must be Enter, Tab, Escape, Backspace, or an arrow key.',
        },
      };
    }
    return { ok: true, action: { type: 'browser_key', key } };
  }
  if (kind === 'browser_scroll') {
    const raw = attrValue(attrs, 'dy')?.trim() ?? '';
    const dy = Number(raw);
    if (!Number.isInteger(dy) || dy < -4000 || dy > 4000) {
      return {
        ok: false,
        error: { toolName: kind, content: 'Error (browser_scroll): dy must be an integer from -4000 to 4000.' },
      };
    }
    return { ok: true, action: { type: 'browser_scroll', dy } };
  }
  return { ok: false, error: { toolName: kind, content: `Error (${kind}): unknown browser tag.` } };
}

function isBrowserAction(action: XmlAction): boolean {
  return action.type.startsWith('browser_');
}

function acceptFileTag(
  protocol: FileProtocol,
  kind: 'create_file' | 'edit_file' | 'read_file' | 'delete_file',
  attrs: string,
  body: string,
  selfClosing: boolean,
  conflictResolve: boolean | undefined,
  ordered: { at: number; action: XmlAction }[],
  at: number,
  parseErrors: XmlExecResult[],
): void {
  const outcome = protocol.ops[kind].parse({ attrs, body, selfClosing, conflictResolve });
  if (!outcome.ok) {
    parseErrors.push(outcome.error);
    return;
  }
  if (
    kind === 'edit_file' &&
    protocol.maxEditsPerReply != null &&
    ordered.filter((item) => item.action.type === 'edit_file').length >= protocol.maxEditsPerReply
  ) {
    const path = outcome.action.type === 'edit_file' ? outcome.action.path : undefined;
    parseErrors.push({
      toolName: 'edit_file',
      path,
      content: linePatchExtraEditMessage(path),
    });
    return;
  }
  ordered.push({ at, action: outcome.action });
}

export { rewriteDsmlCalls } from './dsml';

/**
 * Parse assistant XML protocol reply into thought + actions (document order).
 */
const PROTOCOL_TAG_RE =
  /<(create_file|edit_file|edit_script|read_file|search_code|list_directory|delete_directory|delete_file|rename_file|http_request|db|web_search|fetch_page_text|use_mcp_tool|browser_navigate|browser_snapshot|browser_click|browser_type|browser_key|browser_scroll|switch_mode|poll_command)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;

const AUTOMATION_FILE_WRITES = new Set([
  'create_file',
  'edit_file',
  'rename_file',
  'delete_file',
  'delete_directory',
]);

export function parseXmlActions(raw: string, opts?: ParseXmlOptions): ParsedXmlReply {
  const text = stripOuterFences(raw);
  const thoughtMatch = /<thought>([\s\S]*?)<\/thought>/i.exec(text);
  const thought = thoughtMatch ? thoughtMatch[1].trim() : null;
  const done =
    /<done\b[^>]*\/\s*>/i.test(text) || /<done\b[^>]*>\s*<\/done>/i.test(text);

  const ordered: { at: number; action: XmlAction }[] = [];
  const stages = parseStageEvents(text);
  const parseErrors: XmlExecResult[] = collectStageParseErrors(text);
  const fileProtocol = resolveFileProtocol({
    fileProtocol: opts?.fileProtocol,
    httpClient: opts?.httpClient,
    conflictResolve: opts?.conflictResolve,
  });
  const tagRe = new RegExp(PROTOCOL_TAG_RE.source, 'gi');

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    const kind = m[1].toLowerCase();
    const attrs = m[2] ?? '';
    const body = m[3] ?? '';
    const selfClosing = m[0].endsWith('/>');

    try {
      if (opts?.automationScript && AUTOMATION_FILE_WRITES.has(kind)) {
        parseErrors.push({
          toolName: kind,
          content: `Error (${kind}): this chat edits the automation script, not project files. Use <edit_script>.`,
        });
        continue;
      } else if (kind === 'edit_script') {
        if (!opts?.automationScript) {
          parseErrors.push({
            toolName: 'edit_script',
            content: 'Error (edit_script): available only in an automation script chat.',
          });
          continue;
        }
        if (selfClosing) {
          parseErrors.push({
            toolName: 'edit_script',
            content:
              'Error (edit_script): self-closing tag is invalid; provide the script body and a closing </edit_script>.',
          });
          continue;
        }
        const scriptBody = body.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        const hasSearch = /<<<<<<<\s*SEARCH/.test(scriptBody);
        const hunks = hasSearch ? parseSearchReplaceHunks(scriptBody) : [];
        if (hasSearch && !hunks.length) {
          parseErrors.push({
            toolName: 'edit_script',
            content:
              'Error (edit_script): SEARCH/REPLACE hunks were not found. Use <<<<<<< SEARCH / ======= / >>>>>>> REPLACE, or send the whole script with no SEARCH marker.',
          });
          continue;
        }
        ordered.push({ at: m.index, action: { type: 'edit_script', body: scriptBody, hunks } });
      } else if (FILE_TAG_NAMES.has(kind)) {
        acceptFileTag(
          fileProtocol,
          kind as 'create_file' | 'edit_file' | 'read_file' | 'delete_file',
          attrs,
          body,
          selfClosing,
          opts?.conflictResolve,
          ordered,
          m.index,
          parseErrors,
        );
        continue;
      } else if (kind === 'http_request') {
        let path = '';
        try {
          path = pathFromAttrs(attrs);
        } catch (e) {
          parseErrors.push({
            toolName: 'http_request',
            content: `Error (http_request): ${e instanceof Error ? e.message : String(e)}`,
          });
          continue;
        }
        const line = parseLineAttr(attrs, 'line');
        if (!line.ok || line.value == null) {
          parseErrors.push({
            toolName: 'http_request',
            path,
            content: `Error (http_request ${path}): line must be the 1-based METHOD line.`,
          });
          continue;
        }
        ordered.push({
          at: m.index,
          action: { type: 'http_request', path, line: line.value, needBody: hasNeedBody(attrs) },
        });
      } else if (kind === 'web_search') {
        const query = attrValue(attrs, 'query')?.trim() ?? '';
        if (!query) {
          parseErrors.push({ toolName: 'web_search', content: 'Error (web_search): missing query.' });
          continue;
        }
        ordered.push({ at: m.index, action: { type: 'web_search', query } });
      } else if (kind === 'fetch_page_text') {
        const url = attrValue(attrs, 'url')?.trim() ?? '';
        if (!url || !/^https?:\/\//i.test(url)) {
          parseErrors.push({
            toolName: 'fetch_page_text',
            content: 'Error (fetch_page_text): url must be http or https.',
          });
          continue;
        }
        ordered.push({ at: m.index, action: { type: 'fetch_page_text', url } });
      } else if (kind.startsWith('browser_')) {
        const parsed = parseBrowserAction(kind, attrs);
        if (!parsed.ok) {
          parseErrors.push(parsed.error);
          continue;
        }
        ordered.push({ at: m.index, action: parsed.action });
      } else if (kind === 'use_mcp_tool') {
        const serverName = innerTagText(body, 'server_name');
        const toolName = innerTagText(body, 'tool_name');
        const argumentsText = innerTagText(body, 'arguments');
        if (!serverName || !toolName || argumentsText == null) {
          parseErrors.push({
            toolName: 'use_mcp_tool',
            content: 'Error (use_mcp_tool): missing server_name, tool_name, or arguments.',
          });
          continue;
        }
        let args: Record<string, unknown>;
        try {
          const parsedArgs = JSON.parse(argumentsText);
          if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
            throw new Error('arguments must be a JSON object');
          }
          args = parsedArgs as Record<string, unknown>;
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          parseErrors.push({
            toolName: 'use_mcp_tool',
            path: `${serverName}/${toolName}`,
            content: `Error (use_mcp_tool): invalid arguments: ${detail}`,
          });
          continue;
        }
        ordered.push({
          at: m.index,
          action: { type: 'use_mcp_tool', serverName, toolName, arguments: args },
        });
      } else if (kind === 'db') {
        const conn = attrValue(attrs, 'conn')?.trim() ?? '';
        if (!conn) {
          parseErrors.push({ toolName: 'db', content: 'Error (db): missing conn.' });
          continue;
        }
        const fromAttr = attrValue(attrs, 'query')?.trim() ?? '';
        const fromBody = body.replace(/^\r?\n/, '').replace(/\r?\n$/, '').trim();
        const query = fromBody || fromAttr;
        if (!query) {
          parseErrors.push({ toolName: 'db', path: conn, content: 'Error (db): missing query.' });
          continue;
        }
        ordered.push({ at: m.index, action: { type: 'db', conn, query } });
      } else if (kind === 'search_code') {
        const fromAttr = attrValue(attrs, 'query')?.trim() ?? '';
        const fromBody = body.replace(/^\r?\n/, '').replace(/\r?\n$/, '').trim();
        const query = fromBody || fromAttr;
        if (!query) {
          parseErrors.push({
            toolName: 'search_code',
            content: 'Error (search_code): missing query. Use <search_code>query</search_code>.',
          });
          continue;
        }
        let pathFilter: string | undefined;
        const filterRaw = attrValue(attrs, 'path_filter');
        if (filterRaw?.trim()) {
          const trimmed = filterRaw.trim().replace(/^\.\/+/, '').replace(/\/+$/, '');
          if (trimmed && trimmed !== '.') pathFilter = assertSafePath(trimmed);
        }
        const regexRaw = (attrValue(attrs, 'regex') ?? '').trim().toLowerCase();
        const regex = regexRaw === 'true' || regexRaw === '1';
        if (regex) {
          try {
            new RegExp(query, 'i');
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            parseErrors.push({
              toolName: 'search_code',
              path: pathFilter,
              content: `Error (search_code): invalid regular expression: ${detail}`,
            });
            continue;
          }
        }
        ordered.push({ at: m.index, action: { type: 'search_code', query, pathFilter, regex } });
      } else if (kind === 'list_directory') {
        let path = '';
        try {
          path = pathFromAttrs(attrs, true);
        } catch {
          path = body.trim() ? assertSafePath(body.trim(), true) : '';
        }
        ordered.push({ at: m.index, action: { type: 'list_directory', path } });
      } else if (kind === 'delete_directory') {
        let path: string;
        try {
          path = pathFromAttrs(attrs);
        } catch {
          path = assertSafePath(body.trim());
        }
        ordered.push({ at: m.index, action: { type: 'delete_directory', path } });
      } else if (kind === 'switch_mode') {
        const mode = attrValue(attrs, 'mode')?.trim() ?? '';
        if (mode !== 'code' && mode !== 'terminal' && mode !== 'browser') {
          parseErrors.push({
            toolName: 'switch_mode',
            content: 'Error (switch_mode): mode must be code, terminal, or browser.',
          });
          continue;
        }
        ordered.push({ at: m.index, action: { type: 'switch_mode', mode } });
      } else if (kind === 'rename_file') {
        const fromRaw = attrValue(attrs, 'from');
        const toRaw = attrValue(attrs, 'to');
        if (!fromRaw || !toRaw) throw new Error('Missing from/to attributes');
        ordered.push({
          at: m.index,
          action: {
            type: 'rename_file',
            from: assertSafePath(fromRaw),
            to: assertSafePath(toRaw),
          },
        });
      } else if (kind === 'poll_command') {
        ordered.push({ at: m.index, action: { type: 'poll_command' } });
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      const path = pathHintFromAttrs(kind, attrs);
      const label = path ? ` ${path}` : '';
      parseErrors.push({
        toolName: kind,
        path,
        content: `Error (${kind}${label}): ${detail}`,
      });
    }
  }

  parseRunCommands(text, ordered, parseErrors);
  parseErrors.push(...collectUnclosedWriteErrors(text));

  ordered.sort((a, b) => a.at - b.at);
  const actions = ordered.map((item) => item.action);

  // A command turn is never final: the command runs first, then the model reports.
  const isCommandTurn = actions.some((a) => a.type === 'run_command' || a.type === 'poll_command');
  return { thought, actions, stages, done: isCommandTurn ? false : done, parseErrors };
}

/** `<run_command>command</run_command>`. The old `command="..."` attribute is still accepted. Parsed by scanner, not the main tag regex. */
function parseRunCommands(
  text: string,
  ordered: { at: number; action: XmlAction }[],
  parseErrors: XmlExecResult[],
): void {
  const re = /<run_command\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const scan = scanRunCommand(text, m.index);
    if (scan.ok) {
      ordered.push({ at: m.index, action: { type: 'run_command', command: scan.command } });
      re.lastIndex = scan.end;
      continue;
    }
    parseErrors.push({
      toolName: 'run_command',
      content:
        scan.reason === 'no_command'
          ? 'Error (run_command): missing command. Use <run_command>command</run_command>.'
          : scan.reason === 'both_forms'
            ? 'Error (run_command): use either the command attribute or the tag body, not both.'
            : 'Error (run_command): tag could not be parsed. Use <run_command>command</run_command>.',
    });
  }
}

const HALLUCINATED_MARKUP_RE =
  /<\/(?:tool_response|tool_output)\b|<(?:tool_response|tool_output)\b|<\/(create_file|edit_file)>|<(create_file|edit_file)\b[^>]*>/gi;

/**
 * Index of the first `<tool_response>` / `<tool_output>` the model invented.
 * The same text inside a create_file or edit_file body is file content and stays.
 * Returns -1 when the reply has no invented tool markup.
 */
export function hallucinatedToolMarkupIndex(text: string): number {
  const stack: string[] = [];
  const re = new RegExp(HALLUCINATED_MARKUP_RE.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const token = match[0];
    const lower = token.toLowerCase();
    if (lower.startsWith('</create_file') || lower.startsWith('</edit_file')) {
      const name = lower.startsWith('</create_file') ? 'create_file' : 'edit_file';
      const at = stack.lastIndexOf(name);
      if (at >= 0) stack.splice(at, 1);
      continue;
    }
    if (lower.startsWith('<create_file') || lower.startsWith('<edit_file')) {
      if (token.endsWith('/>')) continue;
      stack.push(lower.startsWith('<create_file') ? 'create_file' : 'edit_file');
      continue;
    }
    if (stack.length === 0) return match.index;
  }
  return -1;
}

/** Drop the reply at the first invented `<tool_response>` or `<tool_output>`. */
export function cutHallucinatedToolMarkup(text: string): string {
  const at = hallucinatedToolMarkupIndex(text);
  return at < 0 ? text : text.slice(0, at);
}

/**
 * Command turn: drop invented `<tool_response>` / `<tool_output>` first,
 * then keep the reply through the last valid action tag.
 * Invented output after that tag (fake stdout, `<done />`) is dropped.
 * Later valid tags, including another run_command or an edit, stay
 * only when they appear before the invented tool markup.
 */
export function truncateAfterRunCommand(text: string): string {
  text = cutHallucinatedToolMarkup(text);
  if (!/<run_command\b/i.test(text) && !/<poll_command\b/i.test(text)) return text;
  let lastEnd = -1;
  const tagRe = new RegExp(PROTOCOL_TAG_RE.source, 'gi');
  let tag: RegExpExecArray | null;
  while ((tag = tagRe.exec(text)) !== null) {
    lastEnd = Math.max(lastEnd, tag.index + tag[0].length);
  }
  const cmdRe = /<run_command\b/gi;
  let cmd: RegExpExecArray | null;
  let sawUnparsedCommand = false;
  while ((cmd = cmdRe.exec(text)) !== null) {
    const scan = scanRunCommand(text, cmd.index);
    if (!scan.ok) {
      sawUnparsedCommand = true;
      continue;
    }
    lastEnd = Math.max(lastEnd, scan.end);
    cmdRe.lastIndex = scan.end;
  }
  // Keep a malformed tag so parseXmlActions can return a parse error.
  // Dropping it left a thought-only reply and a false "no action" nudge.
  if (sawUnparsedCommand) return text;
  if (lastEnd < 0) {
    const start = text.search(/<run_command\b/i);
    return start < 0 ? text : text.slice(0, start);
  }
  return text.slice(0, lastEnd);
}


export type XmlExecContext = {
  fs: ProjectFs;
  mode: ChatMode;
  onFsChanged: () => Promise<void>;
  confirmDangerous: (message: string) => Promise<boolean>;
  /** Plan mode: pause and announce an explore tool that is about to run. */
  beforeExplore?: (action: XmlAction) => Promise<void>;
  /** Shown in the chat while a tool is blocking. `null` clears it. */
  onToolStatus?: (line: string | null) => void;
  /**
   * Agent run id. When set, writes and deletes are recorded in agent-scope and
   * indexed once after the run ends, not on every action.
   */
  sessionId?: string;
  /** Conflict-resolve session: reject edits that leave or copy git conflict markers. */
  conflictResolve?: boolean;
  /** HTTP chat bound to one file. Other tools and paths are rejected. */
  httpClient?: { path: string } | null;
  /** Database chat bound to one saved connection. Other tools are rejected. */
  dbClient?: { connectionId: string; name: string; database: string } | null;
  /** Automation-script chat bound to one inline form. File writes are rejected. */
  automationScript?: { formKey: string } | null;
  /** Session file protocol. HTTP forces line-patches, conflict forces search-replace. */
  fileProtocol?: FileEditMode;
  signal?: AbortSignal;
  /** One id for every file mutation of this run. Snapshots are kept so the reply can open a diff. */
  agentTurnId?: string;
  /** Test double. The desktop client calls the running MCP server. */
  callMcp?: (
    server: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<string>;
  /** Restrictions of the model that started this run. Missing — no extra checks. */
  security?: ModelSecurity;
};

function trackAgentWrite(ctx: XmlExecContext, record: () => void) {
  if (ctx.agentTurnId) record();
}

/** Agent writes skip the immediate embedding request; the run flushes them at its end. */
function writeIndexOpts(ctx: XmlExecContext): { deferIndex: boolean } {
  return { deferIndex: ctx.sessionId !== undefined };
}

function noteWritten(ctx: XmlExecContext, path: string): void {
  if (ctx.sessionId !== undefined) noteAgentWrite(ctx.sessionId, ctx.fs, path);
}

function noteRemoved(ctx: XmlExecContext, path: string): void {
  if (ctx.sessionId !== undefined) {
    noteAgentDelete(ctx.sessionId, ctx.fs, path);
    return;
  }
  void import('../embedding/service').then((m) => m.removeEmbeddingPath(path)).catch(() => undefined);
}

function truncate(s: string, max = 80_000): string {
  return s.length > max ? s.slice(0, max) + '\n…[truncated]' : s;
}

/** Conflict chats read one hunk, not the file. Wider windows are cut. */
const CONFLICT_READ_MAX_LINES = 400;

function limitConflictRead(
  path: string,
  startLine?: number,
  endLine?: number,
): { error: string } | { startLine: number; endLine: number; note: string } {
  if (startLine == null || endLine == null) {
    return {
      error: `Error (read_file ${path}): pass start_line and end_line from the user message. Do not read the whole file.`,
    };
  }
  if (endLine - startLine + 1 > CONFLICT_READ_MAX_LINES) {
    return {
      startLine,
      endLine: startLine + CONFLICT_READ_MAX_LINES - 1,
      note: `Range truncated to ${CONFLICT_READ_MAX_LINES} lines. Narrow start_line and end_line to the conflict. Do not copy the rest of the file into SEARCH.`,
    };
  }
  return { startLine, endLine, note: '' };
}

/** Prefix each line with `N|` (1-based). The prefix is not part of the file. */
export function numberFileLines(body: string): string {
  const numbered = fileLines(body)
    .map((line, i) => `${i + 1}|${line}`)
    .join('\n');
  return body.endsWith('\n') && numbered ? `${numbered}\n` : numbered;
}

/** Tool result for read_file: header plus line-numbered body. Line numbers stay absolute. */
export function formatReadFileForModel(
  path: string,
  body: string,
  range?: { startLine?: number; endLine?: number },
  lineNote?: string,
  /** `body` is already this slice. `startLine` is the absolute number of its first line. */
  slice?: { startLine: number; totalLines: number },
): string {
  const note = lineNote ?? resolveFileProtocol({}).readResultNote();
  if (slice) {
    const lines = fileLines(bodyForModel(path, body));
    if (slice.totalLines === 0) {
      return (
        `РЕЗУЛЬТАТ read_file для ${path}:\n` +
        `Showing lines 0 to 0 of 0 total lines.\n` +
        `${note}\n`
      );
    }
    const startN = slice.startLine;
    const endN = lines.length === 0 ? startN - 1 : startN + lines.length - 1;
    if (lines.length === 0 || startN > endN) {
      return `Error (read_file ${path}): start_line (${startN}) cannot be greater than end_line (${endN})`;
    }
    const numbered = lines.map((line, i) => `${startN + i}|${line}`).join('\n');
    return (
      `РЕЗУЛЬТАТ read_file для ${path}:\n` +
      `Showing lines ${startN} to ${endN} of ${slice.totalLines} total lines.\n` +
      `${note}\n\n` +
      truncate(numbered)
    );
  }
  const lines = fileLines(bodyForModel(path, body));
  const total = lines.length;
  const start = range?.startLine ?? 1;
  const end = range?.endLine ?? (total || 0);
  if (total === 0 && range?.startLine == null && range?.endLine == null) {
    return (
      `РЕЗУЛЬТАТ read_file для ${path}:\n` +
      `Showing lines 0 to 0 of 0 total lines.\n` +
      `${note}\n`
    );
  }
  const startN = Math.max(1, start);
  const endN = Math.min(total, end);
  if (startN > endN) {
    return `Error (read_file ${path}): start_line (${startN}) cannot be greater than end_line (${endN})`;
  }
  const numbered = lines
    .slice(startN - 1, endN)
    .map((line, i) => `${startN + i}|${line}`)
    .join('\n');
  return (
    `РЕЗУЛЬТАТ read_file для ${path}:\n` +
    `Showing lines ${startN} to ${endN} of ${total} total lines.\n` +
    `${note}\n\n` +
    truncate(numbered)
  );
}

function binaryDocumentWriteError(tool: 'create_file' | 'edit_file', path: string): string {
  return `Error (${tool} ${path}): xlsx and pdf are read-only. read_file returns extracted Markdown and cannot be written back.`;
}

function fileLineCount(body: string): number {
  if (body === '') return 0;
  const lines = body.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

/** Short OK for a successful create. The file body is not repeated. */
export function formatWriteAck(path: string, body: string): string {
  const lines = fileLineCount(bodyForModel(path, body));
  return `РЕЗУЛЬТАТ create_file для ${path}: OK, файл ~${lines} строк.`;
}

/** Changed lines kept in an edit ACK before the hunk is cut off. */
export const DIFF_HUNK_LINE_CAP = 80;

/** Compact unified-diff confirmation. Git file headers are omitted. */
export function createDiffAck(fileName: string, oldContent: string, newContent: string): string {
  const patch = structuredPatch(fileName, fileName, oldContent, newContent, '', '', { context: 1 });
  const hunkLines: string[] = [];
  let added = 0;
  let removed = 0;
  for (const hunk of patch.hunks) {
    hunkLines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      if (line.startsWith('+')) {
        added++;
        hunkLines.push(line);
      } else if (line.startsWith('-')) {
        removed++;
        hunkLines.push(line);
      }
    }
  }
  if (added === 0 && removed === 0) {
    return `<tool_output>\nFile "${fileName}" parsed. No changes were made.\n</tool_output>`;
  }

  let shown = hunkLines;
  let truncated = false;
  if (added + removed > DIFF_HUNK_LINE_CAP) {
    truncated = true;
    shown = [];
    let kept = 0;
    for (const line of hunkLines) {
      if (kept >= DIFF_HUNK_LINE_CAP) break;
      if (line.startsWith('@@')) {
        shown.push(line);
        continue;
      }
      shown.push(line);
      kept++;
    }
  }

  const parts = [
    '<tool_output>',
    `File "${fileName}" updated successfully.`,
    `Changes: +${added}, -${removed}`,
    'Applied Diff Hunk:',
    shown.join('\n'),
  ];
  if (truncated) {
    parts.push('Diff truncated. Call <read_file> for the full file.');
  }
  parts.push('</tool_output>');
  return parts.join('\n');
}

/** Edit ACK: masked diff hunk, not the file body. */
export function formatEditAck(path: string, oldBody: string, newBody: string): string {
  return createDiffAck(path, bodyForModel(path, oldBody), bodyForModel(path, newBody));
}

/** One full numbered view after a long streak of edits to the same file. */
export function formatStateSyncAck(path: string, body: string): string {
  const numbered = numberFileLines(bodyForModel(path, body));
  return [
    '<tool_output>',
    'Here is the complete current view of the file after multiple edits.',
    `File "${path}"`,
    '',
    numbered,
    '</tool_output>',
  ].join('\n');
}

function editFileNotFoundMessage(path: string, detail: string): string {
  return (
    `Error (edit_file ${path}): file not found. ` +
    `Use <create_file> or <rename_file> to place the file first; do not edit a path that does not exist. ` +
    `(${detail})`
  );
}

const SEARCH_CODE_HIT_CAP = 20;

/** Paths, line numbers, and the short snippet window. Not the whole file. */
export function formatSearchCodeResult(
  query: string,
  pathFilter: string | undefined,
  hits: SearchHit[],
): string {
  const filter = pathFilter ? ` path_filter="${pathFilter}"` : '';
  const header = `РЕЗУЛЬТАТ search_code query="${query}"${filter}:`;
  const content = hits
    .filter((hit) => hit.kind === 'content' && hit.line != null)
    .slice(0, SEARCH_CODE_HIT_CAP);
  if (!content.length) return `${header}\nсовпадений нет.`;
  const blocks = content.map((hit) => {
    const window = hit.snippet?.length
      ? hit.snippet
      : [{ line: hit.line ?? 1, text: hit.preview ?? '' }];
    const lines = window.map((row) => `${row.line}|${row.text}`).join('\n');
    return `${hit.path}:${hit.line}\n${lines}`;
  });
  return `${header}\n${blocks.join('\n\n')}`;
}

export type ToolResponseFields = {
  command: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
};

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** CDATA keeps logs with `<`, `&` or XML-like text intact. A literal `]]>` is split across two sections. */
function cdata(value: string): string {
  return `<![CDATA[${value.split(']]>').join(']]]]><![CDATA[>')}]]>`;
}

/** Tool result for `<use_mcp_tool>`. The model reads `<content>` the same way as a command result. */
export function formatMcpToolResponse(server: string, tool: string, content: string): string {
  return [
    '<tool_response>',
    `  <server>${escapeXmlText(server)}</server>`,
    `  <tool>${escapeXmlText(tool)}</tool>`,
    `  <content>${cdata(truncate(content, 20_000))}</content>`,
    '</tool_response>',
  ].join('\n');
}

/** Tool result for `<run_command>`, the same shape for ran, timed-out and refused commands. */
export function formatToolResponse(fields: ToolResponseFields): string {
  const lines = [
    '<tool_response>',
    `  <command>${escapeXmlText(fields.command)}</command>`,
    `  <cwd>${escapeXmlText(fields.cwd)}</cwd>`,
    `  <exit_code>${fields.exitCode}</exit_code>`,
  ];
  let stdout = fields.stdout;
  if (stdout.trim() === '' && fields.stderr.trim() === '') {
    stdout = '[no output]';
  }
  lines.push(`  <stdout>${cdata(stdout)}</stdout>`);
  if (fields.stderr.trim()) lines.push(`  <stderr>${cdata(fields.stderr)}</stderr>`);
  lines.push('</tool_response>');
  return lines.join('\n');
}

/** Result of a command that ran. Refusal, still-running and cancel text arrive in `stderr` from the host. */
export function formatRunCommandResult(command: string, run: AgentRunOutcome): string {
  const xml = formatToolResponse({
    command,
    cwd: run.cwd,
    exitCode: run.exitCode,
    stdout: run.output,
    stderr: run.stderr,
  });
  if (!run.stillRunning) return xml;
  const elapsed = Number.isFinite(run.elapsedSec) ? Math.max(0, Math.floor(run.elapsedSec ?? 0)) : 0;
  return xml.replace(
    '<tool_response>',
    `<tool_response>\n  <status>running</status>\n  <elapsed_sec>${elapsed}</elapsed_sec>`,
  );
}

const EXPLORE_ACTIONS = new Set([
  'read_file',
  'list_directory',
  'search_code',
  'web_search',
  'fetch_page_text',
]);

const ASK_ACTIONS = new Set(['read_file', 'web_search', 'fetch_page_text', 'use_mcp_tool']);

/** Write tags the terminal mode may run. Delete and rename stay agent-only. */
const TERMINAL_EDIT_ACTIONS = new Set(['create_file', 'edit_file']);

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof DOMException && e.name === 'AbortError') ||
    (e instanceof Error && e.name === 'AbortError')
  );
}

async function cancelledPollCommandResult(ctx: XmlExecContext): Promise<XmlExecResult> {
  let cwd = ctx.fs.rootPath ?? '';
  let command = 'poll_command';
  try {
    if (ctx.fs.rootPath) {
      cwd = await agentTerminalCwd(ctx.fs.rootPath);
      command = (await pendingAgentCommand(ctx.fs.rootPath)) || command;
    }
  } catch {
    /* Keep the project root when the terminal cwd is unavailable after stop. */
  }
  return {
    toolName: 'poll_command',
    path: command === 'poll_command' ? undefined : command,
    content: formatToolResponse({
      command,
      cwd,
      exitCode: 130,
      stdout: '',
      stderr: 'Command cancelled by the user.',
    }),
  };
}

async function cancelledRunCommandResult(
  action: Extract<XmlAction, { type: 'run_command' }>,
  ctx: XmlExecContext,
): Promise<XmlExecResult> {
  let cwd = ctx.fs.rootPath ?? '';
  try {
    if (ctx.fs.rootPath) cwd = await agentTerminalCwd(ctx.fs.rootPath);
  } catch {
    /* Keep the project root when the terminal cwd is unavailable after stop. */
  }
  return {
    toolName: 'run_command',
    path: actionPathLabel(action),
    content: formatToolResponse({
      command: action.command,
      cwd,
      exitCode: 130,
      stdout: '',
      stderr: 'Command cancelled by the user.',
    }),
  };
}

export async function executeXmlActions(
  actions: XmlAction[],
  ctx: XmlExecContext,
): Promise<XmlExecResult[]> {
  const results: XmlExecResult[] = [];
  let editsApplied = 0;
  let commandFailed = false;
  const fileProtocol = resolveFileProtocol(ctx);

  for (const action of actions) {
    if (ctx.signal?.aborted) {
      if (action.type === 'run_command') {
        results.push(await cancelledRunCommandResult(action, ctx));
      } else if (action.type === 'poll_command') {
        results.push(await cancelledPollCommandResult(ctx));
      }
      break;
    }
    if (ctx.httpClient) {
      const label = actionPathLabel(action);
      const allowed = action.type === 'read_file' || action.type === 'edit_file' || action.type === 'http_request';
      if (!allowed) {
        results.push({
          toolName: action.type,
          path: label || undefined,
          content: `Error (${action.type}): not allowed in an HTTP chat. Use read_file, edit_file, or http_request.`,
        });
        continue;
      }
      if (!sameProjectPath(label, ctx.httpClient.path)) {
        results.push({
          toolName: action.type,
          path: label || undefined,
          content: `Error (${action.type}): this chat can only read and edit ${ctx.httpClient.path}.`,
        });
        continue;
      }
    }
    if (ctx.automationScript) {
      if (AUTOMATION_FILE_WRITES.has(action.type)) {
        results.push({
          toolName: action.type,
          path: actionPathLabel(action) || undefined,
          content: `Error (${action.type}): this chat edits the automation script, not project files. Use <edit_script>.`,
        });
        continue;
      }
    } else if (action.type === 'edit_script') {
      results.push({
        toolName: 'edit_script',
        content: 'Error (edit_script): available only in an automation script chat.',
      });
      continue;
    }
    if (ctx.dbClient) {
      const label = actionPathLabel(action);
      if (action.type !== 'db') {
        results.push({
          toolName: action.type,
          path: label || undefined,
          content: `Error (${action.type}): not allowed in a database chat. Use <db conn="..." query="SQL" />.`,
        });
        continue;
      }
      if (action.conn !== ctx.dbClient.name) {
        results.push({
          toolName: 'db',
          path: action.conn,
          content: `Error (db): this chat can only query ${ctx.dbClient.name}.`,
        });
        continue;
      }
    }
    if (action.type === 'switch_mode') {
      results.push({
        toolName: 'switch_mode',
        path: action.mode,
        content: 'Error (switch_mode): доступно только в режиме «Агент».',
      });
      continue;
    }

    if (ctx.mode === 'general') {
      results.push({
        toolName: action.type,
        path: actionPathLabel(action) || undefined,
        content: `Error (${action.type}): сначала переключи режим тегом <switch_mode mode="code|terminal|browser"/>.`,
      });
      continue;
    }

    if (action.type === 'run_command') {
      if (ctx.mode !== 'terminal') {
        results.push({
          toolName: 'run_command',
          path: actionPathLabel(action),
          content: 'Error (run_command): команда доступна только в режиме «Агент (Терминал)».',
        });
        continue;
      }
    }

    if (action.type === 'poll_command') {
      if (ctx.mode !== 'terminal') {
        results.push({
          toolName: 'poll_command',
          content: 'Error (poll_command): опрос доступен только в режиме «Агент (Терминал)».',
        });
        continue;
      }
    }

    if (isBrowserAction(action)) {
      if (ctx.mode !== 'browser') {
        results.push({
          toolName: action.type,
          path: actionPathLabel(action),
          content: `Error (${action.type}): доступно только в режиме «Агент (Браузер)».`,
        });
        continue;
      }
    }

    if (
      (ctx.mode === 'terminal' || ctx.mode === 'browser') &&
      isWriteAction(action) &&
      !TERMINAL_EDIT_ACTIONS.has(action.type)
    ) {
      const modeLabel = ctx.mode === 'browser' ? 'браузера' : 'терминала';
      results.push({
        toolName: action.type,
        path: actionPathLabel(action),
        content: `Error: в режиме ${modeLabel} доступны read_file, create_file и edit_file. Удаление и переименование недоступны.`,
      });
      continue;
    }

    if (ctx.mode === 'plan' && isWriteAction(action)) {
      results.push({
        toolName: action.type,
        path: actionPathLabel(action),
        content: 'Ошибка: В режиме плана редактирование недоступно',
      });
      continue;
    }

    if (ctx.mode === 'ask' && !ASK_ACTIONS.has(action.type)) {
      results.push({
        toolName: action.type,
        path: actionPathLabel(action),
        content: 'Error: Only read_file is allowed in Ask mode. Reply in plain text.',
      });
      continue;
    }

    if (action.type === 'http_request' && !ctx.httpClient) {
      results.push({
        toolName: 'http_request',
        path: action.path,
        content: 'Error (http_request): available only in an HTTP chat tab.',
      });
      continue;
    }

    if (action.type === 'db' && !ctx.dbClient) {
      results.push({
        toolName: 'db',
        path: action.conn,
        content: 'Error (db): available only in a database chat tab.',
      });
      continue;
    }

    if (ctx.mode === 'plan' && EXPLORE_ACTIONS.has(action.type)) {
      await ctx.beforeExplore?.(action);
    }

    try {
      switch (action.type) {
        case 'create_file': {
          const poisoned = createFileBodyProblem(action.path, action.content);
          if (poisoned) {
            results.push({ toolName: 'create_file', path: action.path, content: poisoned });
            break;
          }
          if (isParsedDocumentPath(action.path)) {
            results.push({
              toolName: 'create_file',
              path: action.path,
              content: binaryDocumentWriteError('create_file', action.path),
            });
            break;
          }
          await withFileQueue(
            action.path,
            async () => {
              await withFileBusy(async () => {
                await ctx.fs.createFile(action.path, action.content);
                await refreshAfterPersistedFile(action.path);
                await refreshTreeDir(parentDirOf(action.path));
              });
              const body = await ctx.fs.readFile(action.path);
              setOpenFileContent(action.path, body, writeIndexOpts(ctx));
              noteWritten(ctx, action.path);
              trackAgentWrite(ctx, () => recordAgentCreate(ctx.agentTurnId ?? '', action.path, body));
              refreshCloudDirtyFlag();
              results.push({
                toolName: 'create_file',
                path: action.path,
                content: formatWriteAck(action.path, body),
              });
            },
            ctx.signal,
          );
          break;
        }
        case 'edit_file': {
          if (isParsedDocumentPath(action.path)) {
            results.push({
              toolName: 'edit_file',
              path: action.path,
              content: binaryDocumentWriteError('edit_file', action.path),
            });
            break;
          }
          if (fileProtocol.maxEditsPerReply != null && editsApplied >= fileProtocol.maxEditsPerReply) {
            results.push({
              toolName: 'edit_file',
              path: action.path,
              content: linePatchExtraEditMessage(action.path),
            });
            break;
          }
          editsApplied++;
          await withFileQueue(
            action.path,
            async () => {
              let before: string;
              if (ctx.httpClient) {
                before = await readHttpSource(action.path, () => ctx.fs.readFile(action.path));
              } else if (!(await ctx.fs.exists(action.path))) {
                results.push({
                  toolName: 'edit_file',
                  path: action.path,
                  content: editFileNotFoundMessage(action.path, 'path does not exist'),
                });
                return;
              } else {
                before = await ctx.fs.readFile(action.path);
              }
              const applied = fileProtocol.applyEdit(before, action);
              if (!applied.ok) {
                results.push({ toolName: 'edit_file', path: action.path, content: applied.error });
                return;
              }
              if (ctx.conflictResolve) {
                const rejection = conflictEditRejection({
                  before,
                  after: applied.text,
                  replaceBodies: action.hunks.map((h) => h.replace),
                });
                if (rejection) {
                  results.push({
                    toolName: 'edit_file',
                    path: action.path,
                    content: `Error: edit_file for ${action.path} rejected. ${rejection}`,
                  });
                  return;
                }
              }
              await ctx.fs.writeFile(action.path, applied.text, false);
              await refreshAfterPersistedFile(action.path);
              const saved = ctx.httpClient ? applied.text : await ctx.fs.readFile(action.path);
              setOpenFileContent(action.path, saved, writeIndexOpts(ctx));
              noteWritten(ctx, action.path);
              trackAgentWrite(ctx, () =>
                recordAgentEdit(ctx.agentTurnId ?? '', action.path, before, saved),
              );
              refreshCloudDirtyFlag();
              results.push({
                toolName: 'edit_file',
                path: action.path,
                content: formatEditAck(action.path, before, saved),
              });
            },
            ctx.signal,
          );
          break;
        }
        case 'read_file': {
          let startLine = action.startLine;
          let endLine = action.endLine;
          let rangeNote = '';
          if (ctx.conflictResolve) {
            const limited = limitConflictRead(action.path, startLine, endLine);
            if ('error' in limited) {
              results.push({ toolName: 'read_file', path: action.path, content: limited.error });
              break;
            }
            startLine = limited.startLine;
            endLine = limited.endLine;
            rangeNote = limited.note;
          }
          const withNote = (content: string) => (rangeNote ? `${content}\n${rangeNote}` : content);
          if (!ctx.httpClient && isParsedDocumentPath(action.path)) {
            ctx.onToolStatus?.('парсинг...');
            try {
              if (!ctx.fs.readBytes) throw new Error('cannot read file bytes');
              const bytes = await ctx.fs.readBytes(action.path);
              const parsed = await parseDocumentBytes(
                bytes,
                action.path,
                { startLine, endLine },
                ctx.signal,
              );
              results.push({
                toolName: 'read_file',
                path: action.path,
                content: withNote(
                  formatReadFileForModel(
                    action.path,
                    parsed.text,
                    { startLine, endLine },
                    fileProtocol.readResultNote(),
                    { startLine: parsed.startLine, totalLines: parsed.totalLines },
                  ),
                ),
              });
            } finally {
              ctx.onToolStatus?.(null);
            }
            break;
          }
          const body = ctx.httpClient
            ? await readHttpSource(action.path, () => ctx.fs.readFile(action.path))
            : await ctx.fs.readFile(action.path);
          results.push({
            toolName: 'read_file',
            path: action.path,
            content: withNote(
              formatReadFileForModel(
                action.path,
                body,
                { startLine, endLine },
                fileProtocol.readResultNote(),
              ),
            ),
          });
          break;
        }
        case 'http_request': {
          const content = await executeSessionHttpRequest({
            path: action.path,
            line: action.line,
            needBody: action.needBody,
            signal: ctx.signal,
          });
          results.push({ toolName: 'http_request', path: action.path, content });
          break;
        }
        case 'db': {
          const bound = ctx.dbClient;
          const content = bound
            ? await executeSessionDbQuery({
                connectionId: bound.connectionId,
                database: bound.database,
                sql: action.query,
              })
            : 'Error (db): available only in a database chat tab.';
          results.push({ toolName: 'db', path: action.conn, content });
          break;
        }
        case 'edit_script': {
          const bound = ctx.automationScript;
          if (!bound) {
            results.push({
              toolName: 'edit_script',
              content: 'Error (edit_script): available only in an automation script chat.',
            });
            break;
          }
          const applied = applyAutomationScriptEdit(bound.formKey, action.body);
          results.push({
            toolName: 'edit_script',
            content: applied.ok
              ? 'Updated the automation script in the open form.'
              : applied.error,
          });
          break;
        }
        case 'search_code': {
          if (!isProjectSearchAvailable()) {
            results.push({
              toolName: 'search_code',
              path: action.pathFilter,
              content: 'Error (search_code): project search is disabled.',
            });
            break;
          }
          const hits = await searchProject(
            action.query,
            40,
            action.pathFilter,
            !action.regex,
            action.regex,
          );
          results.push({
            toolName: 'search_code',
            path: action.pathFilter,
            content: formatSearchCodeResult(action.query, action.pathFilter, hits),
          });
          break;
        }
        case 'list_directory': {
          const items = await ctx.fs.listDir(action.path);
          results.push({
            toolName: 'list_directory',
            path: action.path,
            content: `РЕЗУЛЬТАТ list_directory для ${action.path || '.'}:\n\n${JSON.stringify(items, null, 2)}`,
          });
          break;
        }
        case 'delete_directory': {
          const ok = await ctx.confirmDangerous(
            `Удалить каталог «${action.path}» и всё его содержимое?`,
          );
          if (!ok) {
            results.push({
              toolName: 'delete_directory',
              path: action.path,
              content: `РЕЗУЛЬТАТ delete_directory для ${action.path}: отменено пользователем.`,
            });
            break;
          }
          await withFileQueue(
            action.path,
            async () => {
              await withFileBusy(async () => {
                await ctx.fs.deleteEntry(action.path, { recursive: true });
                closePathsUnder(action.path);
                noteRemoved(ctx, action.path);
                unmarkChangedUnder(action.path);
                await refreshAfterPersistedFile(action.path);
                await refreshTreeDir(parentDirOf(action.path));
              });
              refreshCloudDirtyFlag();
              void import('../search/project-search').then((m) => m.removeProjectSearchPath(action.path));
              results.push({
                toolName: 'delete_directory',
                path: action.path,
                content: `РЕЗУЛЬТАТ delete_directory для ${action.path}: каталог удалён.`,
              });
            },
            ctx.signal,
          );
          break;
        }
        case 'delete_file': {
          await withFileQueue(
            action.path,
            async () => {
              await withFileBusy(async () => {
                await ctx.fs.deleteFile(action.path);
                closePathsUnder(action.path);
                noteRemoved(ctx, action.path);
                unmarkChanged(action.path);
                await refreshAfterPersistedFile(action.path);
                await refreshTreeDir(parentDirOf(action.path));
              });
              refreshCloudDirtyFlag();
              void import('../search/project-search').then((m) => m.removeProjectSearchPath(action.path));
              results.push({
                toolName: 'delete_file',
                path: action.path,
                content: `РЕЗУЛЬТАТ delete_file для ${action.path}: файл удалён.`,
              });
            },
            ctx.signal,
          );
          break;
        }
        case 'rename_file': {
          await withFileQueues(
            [action.from, action.to],
            async () => {
              await withFileBusy(async () => {
                const captured = captureTreeNode(action.from);
                await ctx.fs.renameFile(action.from, action.to);
                remapOpenPaths(action.from, action.to);
                noteRemoved(ctx, action.from);
                noteWritten(ctx, action.to);
                unmarkChanged(action.from);
                if (ctx.agentTurnId) recordAgentRename(ctx.agentTurnId, action.from, action.to);
                await refreshAfterPersistedFile(action.from);
                await refreshAfterPersistedFile(action.to);
                await refreshTreeAfterMove(action.from, action.to, captured);
              });
              refreshCloudDirtyFlag();
              void import('../search/project-search').then((m) =>
                m.remapProjectSearchPath(action.from, action.to),
              );
              results.push({
                toolName: 'rename_file',
                path: `${action.from} → ${action.to}`,
                content: `РЕЗУЛЬТАТ rename_file: ${action.from} → ${action.to}`,
              });
            },
            ctx.signal,
          );
          break;
        }
        case 'web_search': {
          results.push({
            toolName: 'web_search',
            path: action.query,
            content: await runWebSearch(action.query, ctx.signal),
          });
          break;
        }
        case 'fetch_page_text': {
          const blocked = checkFetchUrlSecurity(action.url, ctx.security);
          results.push({
            toolName: 'fetch_page_text',
            path: action.url,
            content: blocked
              ? `Error (fetch_page_text): ${blocked}`
              : await runFetchPageText(action.url, ctx.signal),
          });
          break;
        }
        case 'browser_navigate': {
          results.push({
            toolName: 'browser_navigate',
            path: action.url,
            content: await runBrowserNavigate(action.url, ctx.sessionId),
          });
          break;
        }
        case 'browser_snapshot': {
          results.push({
            toolName: 'browser_snapshot',
            content: await runBrowserSnapshot(ctx.sessionId),
          });
          break;
        }
        case 'browser_click': {
          results.push({
            toolName: 'browser_click',
            path: String(action.id),
            content: await runBrowserClick(action.id, ctx.sessionId),
          });
          break;
        }
        case 'browser_type': {
          results.push({
            toolName: 'browser_type',
            path: String(action.id),
            content: await runBrowserType(action.id, action.text, ctx.sessionId),
          });
          break;
        }
        case 'browser_key': {
          results.push({
            toolName: 'browser_key',
            path: action.key,
            content: await runBrowserKey(action.key, ctx.sessionId),
          });
          break;
        }
        case 'browser_scroll': {
          results.push({
            toolName: 'browser_scroll',
            path: String(action.dy),
            content: await runBrowserScroll(action.dy, ctx.sessionId),
          });
          break;
        }
        case 'use_mcp_tool': {
          const call = ctx.callMcp ?? callMcpTool;
          let text: string;
          ctx.onToolStatus?.(`Вызываю MCP ${action.serverName}/${action.toolName}`);
          try {
            text = await call(action.serverName, action.toolName, action.arguments, ctx.signal);
          } catch (error) {
            if (isAbortError(error) || ctx.signal?.aborted) {
              throw isAbortError(error) ? error : new DOMException('Aborted', 'AbortError');
            }
            const detail = error instanceof Error ? error.message : String(error);
            text = `Error: ${detail}`;
          } finally {
            ctx.onToolStatus?.(null);
          }
          results.push({
            toolName: 'use_mcp_tool',
            path: actionPathLabel(action),
            content: formatMcpToolResponse(action.serverName, action.toolName, text),
          });
          break;
        }
        case 'run_command': {
          if (commandFailed) {
            results.push({
              toolName: 'run_command',
              path: actionPathLabel(action),
              content: 'Skipped: previous run_command failed.',
            });
            break;
          }
          const rootPath = ctx.fs.rootPath;
          if (!rootPath) {
            throw new Error('терминал доступен только для локальной папки проекта');
          }
          // Before the PTY: a matching model restriction never runs. The model gets the same tool_response shape.
          const cwd = await agentTerminalCwd(rootPath);
          const violation = checkRunCommandSecurity(action.command, rootPath, cwd, ctx.security);
          if (violation) {
            results.push({
              toolName: 'run_command',
              path: actionPathLabel(action),
              content: formatToolResponse({
                command: action.command,
                cwd,
                exitCode: 1,
                stdout: '',
                stderr: violation,
              }),
            });
            commandFailed = true;
            break;
          }
          const run = await runAgentCommand(rootPath, action.command, ctx.sessionId, ctx.signal);
          // Any command can create, move or delete files (rm, mv, mkdir), and the terminal sends no other signal.
          // Пока команда ещё идёт, дерево не перечитываем: poll повторяет это каждые ~30 с.
          if (!run.stillRunning) await ctx.onFsChanged();
          results.push({
            toolName: 'run_command',
            path: actionPathLabel(action),
            content: formatRunCommandResult(action.command, run),
          });
          if (!run.stillRunning && run.exitCode !== 0) commandFailed = true;
          break;
        }
        case 'poll_command': {
          const rootPath = ctx.fs.rootPath;
          if (!rootPath) {
            throw new Error('терминал доступен только для локальной папки проекта');
          }
          const command = (await pendingAgentCommand(rootPath)) || 'poll_command';
          const run = await pollAgentCommand(rootPath, ctx.sessionId, ctx.signal);
          if (!run.stillRunning) await ctx.onFsChanged();
          results.push({
            toolName: 'poll_command',
            path: command === 'poll_command' ? undefined : command,
            content: formatRunCommandResult(command, run),
          });
          if (!run.stillRunning && run.exitCode !== 0) commandFailed = true;
          break;
        }
      }
    } catch (e) {
      if (isAbortError(e) || ctx.signal?.aborted) {
        if (action.type === 'run_command') {
          results.push(await cancelledRunCommandResult(action, ctx));
        } else if (action.type === 'poll_command') {
          results.push(await cancelledPollCommandResult(ctx));
        } else {
          const label = actionPathLabel(action);
          results.push({
            toolName: action.type,
            path: label || undefined,
            content: `Error (${action.type}): cancelled`,
          });
        }
        return results;
      }
      const detail = e instanceof Error ? e.message : String(e);
      const label = actionPathLabel(action);
      const isSearchError = detail.includes('SEARCH block');
      const isSearchNotFound = action.type === 'edit_file' && detail.includes('SEARCH block not found');
      // Флаг i без u не складывает кириллицу, поэтому «Файл не найден» сравниваем уже в нижнем регистре.
      const folded = detail.toLowerCase();
      const notFound =
        action.type === 'edit_file' &&
        !isSearchError &&
        (/(?:^|\b)(?:file not found|path does not exist|notfounderror|enoent|no such file)(?:\b|$)|файл не найден/.test(
          folded,
        ));

      let content: string;
      if (notFound) {
        content = editFileNotFoundMessage(action.path, detail);
      } else if (isSearchNotFound) {
        content = `Error (edit_file ${label}): ${detail} The file is unchanged. Do not call <read_file> again. Rebuild SEARCH from the read_file result you already have and copy every blank line as it is.`;
      } else {
        content = `Error (${action.type} ${label}): ${detail}`;
      }

      if (action.type === 'run_command' || action.type === 'poll_command') commandFailed = true;
      results.push({
        toolName: action.type,
        path: label,
        content,
      });
    }
  }

  return results;
}
