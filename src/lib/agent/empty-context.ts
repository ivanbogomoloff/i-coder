import type { ChatMode, FileEditMode, ModelSecurity, ProviderId } from '../types';
import { estimateInputTokens } from './context-budget';
import type { HostEnvironmentPrompt } from './host-environment';
import {
  buildContextSnapshotText,
  buildImmutableSystemPrompt,
  type BuildSystemPromptOpts,
} from './system-prompt';

export type EmptyContextOpts = {
  provider: ProviderId;
  mode: ChatMode;
  workspaceName: string;
  rootPath?: string;
  projectStructure: string;
  projectRules?: { path: string; body: string }[];
  ru?: boolean;
  conflictResolve?: boolean;
  /** Explain-diff chat uses its own system prompt. The IDE snapshot still lists attached files. */
  explainDiff?: boolean;
  /** When set, the prefix is the HTTP prompt only. The IDE snapshot is not part of this chat. */
  httpClient?: { path: string; line: number | null } | null;
  /** When set, the prefix is the database prompt only. The IDE snapshot is not part of this chat. */
  dbClient?: { name: string; engine: string; database: string; table?: string | null } | null;
  /** Automation-script chat: same overlay and live form snapshot as the run. */
  automationScript?: { formKey: string } | null;
  /** Same file protocol the live system prompt uses, so the cached prefix matches. */
  fileProtocol?: FileEditMode;
  /** Same web-tool flag the live system prompt uses. */
  webTools?: boolean;
  /** Same MCP flag and catalog suffix the live system prompt uses. */
  mcpTools?: boolean;
  mcpCatalog?: string;
  /** General mode: false when the project has no local folder. */
  terminalAvailable?: boolean;
  /** Same host snapshot the live system prompt uses. */
  hostEnvironment?: HostEnvironmentPrompt | null;
  /** Same model restrictions the live system prompt uses. */
  terminalSecurity?: ModelSecurity;
};

/** Protocol + IDE snapshot with files closed and no chat history. */
export function emptyContextParts(opts: EmptyContextOpts): { system: string; snapshot: string } {
  const promptOpts: BuildSystemPromptOpts = {
    provider: opts.provider,
    mode: opts.mode,
    workspaceName: opts.workspaceName,
    rootPath: opts.rootPath,
    projectStructure: opts.projectStructure,
    activeFile: null,
    openFiles: [],
    attachedFiles: [],
    projectRules: opts.projectRules,
    ru: opts.ru,
    conflictResolve: opts.conflictResolve,
    explainDiff: opts.explainDiff,
    httpClient: opts.httpClient,
    dbClient: opts.dbClient,
    automationScript: opts.automationScript,
    fileProtocol: opts.fileProtocol,
    webTools: opts.webTools,
    mcpTools: opts.mcpTools,
    terminalAvailable: opts.terminalAvailable,
    hostEnvironment: opts.hostEnvironment,
    terminalSecurity: opts.terminalSecurity,
  };
  const catalog =
    opts.conflictResolve || opts.explainDiff || !opts.mcpCatalog?.trim() ? '' : `\n\n${opts.mcpCatalog}`;
  return {
    system: buildImmutableSystemPrompt(promptOpts) + catalog,
    snapshot:
      opts.httpClient?.path || opts.dbClient?.name || opts.conflictResolve
        ? ''
        : buildContextSnapshotText(promptOpts),
  };
}

/** Same preflight formula as the chat-completions body, for the empty prefix only. */
export function estimateEmptyContextTokens(opts: EmptyContextOpts): number {
  const { system, snapshot } = emptyContextParts(opts);
  return estimateInputTokens(snapshot ? [{ content: snapshot }] : [], system);
}
