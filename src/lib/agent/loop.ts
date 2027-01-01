import { streamText, type ModelMessage, type UserContent } from 'ai';
import { tr } from '../i18n';
import { get, writable } from 'svelte/store';
import { isDesktop } from '../platform/detect';
import { messageWithPinnedSkills } from '../skills/catalog';
import {
  agentStreamPhase,
  models,
  sequentialAgentMode,
  webSearch,
} from '../stores/app';
import {
  activeSessionId,
  appendSessionMessage,
  bindActiveSessionListener,
  bindStopSessionRun,
  clearSessionRun,
  patchSessionRun,
  readSessionConflictResolve,
  readSessionDbClient,
  readSessionExplainDiff,
  readSessionFileProtocol,
  readSessionAutomationScript,
  readSessionHttpClient,
  readSessionMessages,
  readSessionMode,
  readSessionModel,
  readSessionPlan,
  readSessionRequest,
  readSessionReview,
  recordSessionTokenUsage,
  removeSessionMessage,
  replaceSessionMessage,
  sessionRunOf,
  writeSessionMode,
} from '../stores/chat-sessions';
import {
  applyPlanStageEvent,
  completeAllPlanTasks,
  completePlanTaskForPath,
  beginPlanDraft,
  finishPlanDraft,
  setPlanStatus,
} from '../stores/plan';
import { createId, isIcoderFamily, modelReplyLanguage, type ChatMessage, type ChatMode, type LlmCallUsage, type LlmModel, type UserMessagePart } from '../types';
import { agentStepLimitFor, MAX_SELF_CORRECTIONS, nudgeLimitFor } from './run-limits';
import { buildReviewAnchorBlock, REVIEW_THREAD_SYSTEM_NOTE, reviewUserMessage } from '../git/review-context';
import { agentRunNeedsWriteLock, defaultChatMode } from '../chat-mode';
import { cancelTerminalApprovalsForSession } from '../terminal/approvals';
import { cancelPendingAgentCommand, peekPendingAgentCommand } from '../terminal/agent-run';
import { humanizeChatError, LlmHttpError } from '../llm/client';
import { browserFetchFailureText, isBrowserFetchFailure, toLlmHttpError } from '../llm/http-error';
import { cachedPrefixDiscount, setCachedPrefixTokens } from '../llm/cached-prefix';
import { createProxyModel } from '../llm/provider';
import { sdkMaxRetries } from '../llm/rate-policy';
import { llmCallUsageFromSdk } from '../llm/usage';
import { describeImages } from '../llm/vision';
import {
  captionedUserContent,
  imagePartsOf,
  isVisionImagePath,
  mentionsWithoutVisionImages,
  NO_IMAGE_MODEL_MESSAGE,
  planVision,
  resolveMentionImages,
} from '../llm/vision-images';
import {
  billableInputTokens,
  compactModelMessages,
  contextTrimShrinksEnough,
  estimateInputTokens,
  extractContextTag,
  formatContextTag,
  injectCompactionInstruction,
  replaceContextTag,
  inputTokenBudget,
  isCompactionThresholdReached,
  MAX_INPUT_TOKENS_PER_REQUEST,
  trimModelMessagesOldest,
} from './context-budget';
import { estimateEmptyContextTokens } from './empty-context';
import { hostEnvironmentForPrompt, type HostEnvironmentPrompt } from './host-environment';
import {
  activeSpecialistMode,
  attachModeProtocol,
  lastSpecialistMode,
  resolveModeSwitch,
  stripModeProtocol,
  type PublicAgentMode,
} from './mode-switch';
import {
  attachStackHints,
  buildStackHintsBlock,
  noteToolPaths,
  scanProjectPaths,
  stackHintStyle,
  stripStackHints,
} from './stack-hints';
import { openBrowserTab } from '../browser/tab';
import { appendBrowserChainToSummary } from './browser-tools';
import { ensureMcpCatalog } from '../mcp/client';
import { mcpCatalogText } from '../mcp/prompt';
// Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
// import { maskData, maskMessageContents } from '../llm/client-data-masker';
import {
  buildContextSnapshotText,
  buildImmutableSystemPrompt,
  buildModeProtocolBlock,
  PHASE1_PLAN_SYSTEM_NOTE,
  PHASE2_EXECUTION_SYSTEM_NOTE,
  planContinueLine,
  planExecutionOverlay,
  withPlanModeMarker,
  type BuildSystemPromptOpts,
} from './system-prompt';
import {
  consumeAssistantStream,
  createStreamStep,
} from './consume-assistant-stream';
import { createStreamPainter } from './stream-paint';
import {
  actionPathLabel,
  executeXmlActions,
  formatStateSyncAck,
  formatToolResponse,
  isWriteAction,
  parseStageEvents,
  parseXmlActions,
  cutHallucinatedToolMarkup,
  hallucinatedToolMarkupIndex,
  rewriteDsmlCalls,
  truncateAfterRunCommand,
  type XmlAction,
} from './xml-protocol';
import { activityStatusLine } from './activity-groups';
import {
  advanceRepetition,
  classifyModelStep,
  formatLoopBreakWarning,
  formatLoopRefuse,
  formatStepStop,
  IDENTICAL_STEP_STOP_AT,
  isBrowserOnlyResults,
  isSelfCorrectionStep,
  LOOP_REFUSE_STOP_AT,
  LOOP_WARN_EN,
  LOOP_WARN_RU,
  loopRefuseAction,
  MAX_BROWSER_STEPS_WITHOUT_EDIT,
  repetitionAction,
  toolCallKey,
  toolStepFingerprint,
  type RepetitionState,
  type StepKind,
  type StepStopReason,
} from './step-ledger';
import { hasPlainTextReport } from './display-segments';
import { isRetryableUserTurn } from './chat-groups';
import { isAppliedCommandContent } from './loop-feedback';
import { stripCodeIndexBlocks } from './code-index-block';
import {
  extractPlanMarkdown,
  hasPlanTasks,
  isPlanReplyEmpty,
  isSearchRefusalDraft,
  parsePlanTasks,
} from './plan-checklist';
import { hasPlanQuestions } from './plan-questions';
import {
  getWorkspace,
  projectRulesStore,
  refreshTree,
  treeExpandedStore,
  treeStore,
  type AnyWorkspaceFs,
} from '../fs/store';
import {
  getActiveFilePath,
  getActiveFilePaths,
  getAllFileTabPaths,
  openFiles,
} from '../fs/editor';
import type { ChatMention } from '../stores/composer';
import { setIndexSearchPending } from '../stores/index-search';
import {
  loadContextMdBlocks,
  selectRulesForContext,
  type InstructionBlock,
} from '../llm/project-rules';
import {
  collectSelectiveContext,
  formatProjectStructure,
  resolveContextWindow,
  type SelectiveContext,
} from '../llm/context';
import { type StreamPhase } from '../llm/icoder-stream';

export type AgentHooks = {
  confirmDangerous: (message: string) => Promise<boolean>;
  openFile: (path: string) => void;
  onError: (message: string) => void;
  onStreaming?: (text: string) => void;
  /** Deterministic proxy phase heartbeats (thinking / reasoning / generating). */
  onPhase?: (phase: StreamPhase | null) => void;
};

const controllers = new Map<string, AbortController>();
/** Plan draft started by this run. A newer run replaces the signal so the old finally does not publish over it. */
const planDraftSignal = new Map<string, AbortSignal>();

type WriteOwner = {
  sessionId: string;
  controller: AbortController;
};

type WriteWaiter = {
  sessionId: string;
  controller: AbortController;
  resolve: (ok: boolean) => void;
  settled: boolean;
};

let writeOwner: WriteOwner | null = null;
const writeQueue: WriteWaiter[] = [];

function sessionNeedsWriteLock(mode: ChatMode): boolean {
  return agentRunNeedsWriteLock(mode, get(sequentialAgentMode));
}

/** True while the visible session is running or waiting for the write lock. */
export const isAgentBusy = writable(false);

function syncVisibleRun(sessionId: string) {
  if (sessionId !== activeSessionId()) return;
  const run = sessionRunOf(sessionId);
  isAgentBusy.set(run.status !== 'idle');
  agentStreamPhase.set(run.phase);
}

type RunPatch = {
  status?: 'idle' | 'running' | 'queued';
  streaming?: string;
  phase?: StreamPhase | null;
  toolLine?: string | null;
  codeIndexBlock?: string | null;
};

/** This run still owns the session. A stopped or replaced run must not write session state. */
function isRunActive(sessionId: string, signal?: AbortSignal): boolean {
  if (!signal) return true;
  if (signal.aborted) return false;
  return controllers.get(sessionId)?.signal === signal;
}

function publishRun(sessionId: string, patch: RunPatch, signal?: AbortSignal) {
  if (!isRunActive(sessionId, signal)) return;
  patchSessionRun(sessionId, patch);
  syncVisibleRun(sessionId);
}

function notePhase(sessionId: string, phase: StreamPhase | null, hooks: AgentHooks, signal?: AbortSignal) {
  if (!isRunActive(sessionId, signal)) return;
  publishRun(sessionId, { phase }, signal);
  if (sessionId === activeSessionId()) hooks.onPhase?.(phase);
}

function sessionHooks(sessionId: string, hooks: AgentHooks, signal: AbortSignal): AgentHooks {
  return {
    ...hooks,
    onPhase: (phase) => {
      if (!isRunActive(sessionId, signal)) return;
      hooks.onPhase?.(phase);
    },
    onStreaming: (text) => {
      if (!isRunActive(sessionId, signal)) return;
      publishRun(sessionId, { streaming: text }, signal);
      hooks.onStreaming?.(text);
    },
  };
}

async function waitForAgentWrite(
  sessionId: string,
  signal: AbortSignal,
  controller: AbortController,
): Promise<boolean> {
  if (signal.aborted) return false;
  if (!writeOwner) {
    writeOwner = { sessionId, controller };
    publishRun(sessionId, { status: 'running' }, signal);
    return true;
  }
  publishRun(sessionId, { status: 'queued' }, signal);
  return new Promise((resolve) => {
    const entry: WriteWaiter = { sessionId, controller, resolve, settled: false };
    writeQueue.push(entry);
    const finish = (ok: boolean) => {
      if (entry.settled) return;
      entry.settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => {
      const index = writeQueue.indexOf(entry);
      if (index >= 0) writeQueue.splice(index, 1);
      finish(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Drop write ownership only for this run's controller (Stop + finally are both safe). */
function releaseAgentWrite(sessionId: string, expected: AbortController) {
  if (!writeOwner || writeOwner.sessionId !== sessionId) return;
  if (writeOwner.controller !== expected) return;
  writeOwner = null;
  while (writeQueue.length) {
    const next = writeQueue.shift();
    if (!next || next.settled) continue;
    next.settled = true;
    writeOwner = { sessionId: next.sessionId, controller: next.controller };
    publishRun(next.sessionId, { status: 'running' }, next.controller.signal);
    next.resolve(true);
    return;
  }
}

export function stopSession(sessionId: string) {
  cancelTerminalApprovalsForSession(sessionId);
  const controller = controllers.get(sessionId);
  if (controller) {
    controller.abort();
    releaseAgentWrite(sessionId, controller);
    finishSessionRun(sessionId, controller);
    return;
  }
  // No live controller: still drop a run record left behind by a stopped analysis.
  finishSessionRun(sessionId);
}

export function stopAllAgents() {
  const active = [...controllers.entries()];
  for (const [sessionId, controller] of active) {
    cancelTerminalApprovalsForSession(sessionId);
    controller.abort();
    releaseAgentWrite(sessionId, controller);
    finishSessionRun(sessionId, controller);
  }
}

export function stopAgent() {
  const id = activeSessionId();
  if (id) stopSession(id);
}

export function isAgentRunning() {
  const id = activeSessionId();
  return !!id && controllers.has(id);
}

const CANCEL_PLAN_RU = 'план(?:а|у|ом|е|ов|ы|ами)?(?![а-яёa-z])';

const CANCEL_PLAN_PATTERNS: RegExp[] = [
  new RegExp(`не\\s+выполня(?:й|ть|йте)\\s+(?:этот\\s+|текущий\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`не\\s+надо\\s+выполнять\\s+(?:этот\\s+|текущий\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`отмени(?:ть)?\\s+(?:этот\\s+|текущий\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`хватит\\s+(?:этого\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`хватит\\s+выполня(?:ть|й)\\s+${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`прекрати(?:ть)?\\s+(?:выполнение\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`останови(?:ть)?\\s+(?:выполнение\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  new RegExp(`не\\s+продолжай\\s+(?:выполнение\\s+)?${CANCEL_PLAN_RU}`, 'i'),
  /\b(?:stop|cancel|abort)\s+(?:the\s+)?plan\b/i,
  /\b(?:do not|don't|dont)\s+execute\s+(?:the\s+)?plan\b/i,
  /\bstop\s+executing\s+(?:the\s+)?plan\b/i,
];

/** User asked to leave plan execution. Anything else, including "продолжай", keeps it. */
export function isCancelPlanPrompt(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  return CANCEL_PLAN_PATTERNS.some((pattern) => pattern.test(normalized));
}

function executePlanLabel(ru: boolean): string {
  return ru ? 'Выполни план' : 'Execute plan';
}

/**
 * Indexes the file changes this run made, once, after the model stopped
 * (done, step limit, abort or error). Never throws, so `finally` always finishes.
 */
async function flushRunIndex(sessionId: string): Promise<void> {
  try {
    const { flushAgentIndex } = await import('../embedding/service');
    await flushAgentIndex(sessionId);
  } catch (error) {
    console.warn('[agent] index flush skipped', error);
  }
}

/** Tool results that changed the project tree on disk. */
const TREE_CHANGING_TOOLS = new Set([
  'create_file',
  'edit_file',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

/**
 * Full tree refresh once per run, so new folders the agent created inside
 * collapsed branches show up without the user pressing refresh. Does not
 * open or reveal those files. Never throws.
 */
async function refreshTreeAfterRun(): Promise<void> {
  try {
    await refreshTree();
  } catch (error) {
    console.warn('[agent] tree refresh skipped', error);
  }
}

/**
 * Clears busy UI and the controller slot. When `expected` is set, a newer run's
 * controller for the same session is left untouched (Stop may finish early).
 */
function finishSessionRun(sessionId: string, expected?: AbortController) {
  const current = controllers.get(sessionId);
  if (expected && current && current !== expected) return;
  if (!expected || current === expected) {
    controllers.delete(sessionId);
  }
  clearSessionRun(sessionId);
  if (sessionId === activeSessionId()) {
    isAgentBusy.set(false);
    agentStreamPhase.set(null);
  }
}

function beginSessionController(sessionId: string): AbortController | null {
  if (controllers.has(sessionId)) return null;
  const controller = new AbortController();
  controllers.set(sessionId, controller);
  return controller;
}

function logLlmRequest(opts: {
  modelId: string;
  system: string;
  messages: ModelMessage[];
}) {
  if (!import.meta.env.DEV) return;
  console.log('[llm]', {
    model: opts.modelId,
    system: opts.system,
    messages: opts.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === 'string' ? m.content : m.content,
    })),
  });
}

function userModelContent(m: ChatMessage, text: string): string | UserContent {
  if (m.imageDelivery === 'caption') return text;
  const images = imagePartsOf(m.parts);
  if (!images.length) return text;
  const parts: UserContent = [];
  if (text.trim()) parts.push({ type: 'text', text });
  for (const img of images) {
    parts.push({
      type: 'image',
      image: img.url,
      providerOptions: { openai: { imageDetail: 'high' } },
    });
  }
  return parts;
}

export function messagesNeedImage(list: { content?: unknown }[]): boolean {
  return list.some((m) => {
    if (!Array.isArray(m.content)) return false;
    return m.content.some(
      (part) => !!part && typeof part === 'object' && (part as { type?: string }).type === 'image',
    );
  });
}

export function icoderStepHeaders(opts: {
  icoder: boolean;
  needImage: boolean;
}): Record<string, string> | undefined {
  if (!opts.icoder || !opts.needImage) return undefined;
  return { 'X-ICoder-Need-Image': '1' };
}

/** Adds the ephemeral index preview to the last user message of this request only. */
function attachCodeIndexBlock(messages: ModelMessage[], block: string): ModelMessage[] {
  const out = messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== 'user' || typeof m.content !== 'string') continue;
    out[i] = { ...m, content: `${m.content}\n\n${block}` };
    return out;
  }
  return [...out, { role: 'user', content: block }];
}

/** Large tool results kept in full. Older ones are folded at the start of the next user turn. */
const COMMAND_HISTORY_KEEP = 2;
const READ_HISTORY_KEEP = 6;
const WRITE_ASSISTANT_KEEP = 4;
const TOOL_FOLD_MIN_CHARS = 4_000;
const WRITE_FOLD_MIN_CHARS = 400;
const COMMAND_FOLD_TAIL_CHARS = 800;
const READ_FOLD_TAIL_CHARS = 1_200;
const FOLDED_TOOL_MARK = '[старый вывод свёрнут]';

function xmlTagText(content: string, tag: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(content);
  return match?.[1]?.trim() ?? '';
}

function cdataText(content: string, tag: string): string {
  const wrapped = new RegExp(`<${tag}>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tag}>`).exec(content);
  if (wrapped) return wrapped[1];
  return xmlTagText(content, tag);
}

function textTail(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(trimmed.length - max);
}

function cdataSafe(text: string): string {
  return text.split(']]>').join(']]]]><![CDATA[>');
}

/** Command, cwd, exit code, and a short tail. The chat store keeps the original output. */
function foldRunCommand(content: string): string {
  const command = xmlTagText(content, 'command');
  const cwd = xmlTagText(content, 'cwd');
  const exitCode = xmlTagText(content, 'exit_code');
  if (!command && !exitCode) {
    return `${FOLDED_TOOL_MARK}\n${textTail(content, COMMAND_FOLD_TAIL_CHARS)}`;
  }
  const stdout = cdataSafe(textTail(cdataText(content, 'stdout'), COMMAND_FOLD_TAIL_CHARS));
  const stderr = cdataSafe(textTail(cdataText(content, 'stderr'), 400));
  const lines = [
    '<tool_response>',
    `  <command>${command}</command>`,
    `  <cwd>${cwd}</cwd>`,
    `  <exit_code>${exitCode}</exit_code>`,
    `  <note>${FOLDED_TOOL_MARK}</note>`,
    `  <stdout><![CDATA[${stdout}]]></stdout>`,
  ];
  if (stderr) lines.push(`  <stderr><![CDATA[${stderr}]]></stderr>`);
  lines.push('</tool_response>');
  return lines.join('\n');
}

function foldReadFile(message: ChatMessage): string {
  const content = message.content;
  const splitAt = content.indexOf('\n\n');
  const header = splitAt >= 0 ? content.slice(0, splitAt) : content.split('\n').slice(0, 3).join('\n');
  const body = splitAt >= 0 ? content.slice(splitAt + 2) : '';
  const where = message.toolPath ? ` ${message.toolPath}` : '';
  return `${header}\n\n${FOLDED_TOOL_MARK}${where}\n${textTail(body, READ_FOLD_TAIL_CHARS)}`;
}

function foldToolMessage(message: ChatMessage): ChatMessage {
  const content =
    message.toolName === 'run_command' ? foldRunCommand(message.content) : foldReadFile(message);
  return { ...message, content };
}

/**
 * Fold bulky command and file reads from earlier turns.
 * The latest few stay intact so the model can still use them.
 */
function foldStaleToolOutputs(list: ChatMessage[]): ChatMessage[] {
  const commands: number[] = [];
  const reads: number[] = [];
  list.forEach((message, index) => {
    if (message.role !== 'tool') return;
    if (message.content.length <= TOOL_FOLD_MIN_CHARS) return;
    if (message.toolName === 'run_command') commands.push(index);
    else if (message.toolName === 'read_file') reads.push(index);
  });
  const stale = new Set<number>([
    ...commands.slice(0, Math.max(0, commands.length - COMMAND_HISTORY_KEEP)),
    ...reads.slice(0, Math.max(0, reads.length - READ_HISTORY_KEEP)),
  ]);
  if (!stale.size) return list;
  return list.map((message, index) => (stale.has(index) ? foldToolMessage(message) : message));
}

function foldWriteBodies(content: string): string {
  const foldedMark = 'свёрнуто; при необходимости используй read_file';
  return content.replace(/<(create_file|edit_file)\b([^>]*)>([\s\S]*?)<\/\1>/g, (full, tag: string, attrs: string, body: string) => {
    const trimmed = body.trim();
    if (trimmed.length < WRITE_FOLD_MIN_CHARS || trimmed.includes(foldedMark)) return full;
    const path = /\bpath="([^"]*)"/.exec(attrs)?.[1] ?? '';
    const lines = trimmed.split('\n').length;
    const where = path || 'файл';
    const note = `[содержимое файла ${where} (~${lines} строк) ${foldedMark}]`;
    return `<${tag}${attrs}>\n${note}\n</${tag}>`;
  });
}

/** Drop source from old create_file and edit_file bodies. The latest few writes stay intact. */
function foldStaleAssistantWrites(list: ChatMessage[]): ChatMessage[] {
  const writes: number[] = [];
  list.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    if (!/<(create_file|edit_file)\b/.test(message.content)) return;
    writes.push(index);
  });
  const stale = new Set(writes.slice(0, Math.max(0, writes.length - WRITE_ASSISTANT_KEEP)));
  if (!stale.size) return list;
  return list.map((message, index) =>
    stale.has(index) ? { ...message, content: foldWriteBodies(message.content) } : message,
  );
}

/** The execution turn already contains the task and the approved plan. */
function dropDraftBeforePlanExecution(list: ChatMessage[]): ChatMessage[] {
  const labels = new Set([executePlanLabel(true), executePlanLabel(false)]);
  let start = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const label = list[i].displayContent?.trim();
    if (list[i].role === 'user' && label && labels.has(label)) {
      start = i;
      break;
    }
  }
  if (start <= 0) return list;
  return list.slice(start);
}

export function historyToModelMessages(source?: ChatMessage[]): ModelMessage[] {
  const list = dropDraftBeforePlanExecution(source ?? readSessionMessages(activeSessionId()));
  let summaryAt = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (extractContextTag(list[i].content ?? '')) {
      summaryAt = i;
      break;
    }
  }
  const sliced = foldStaleAssistantWrites(
    foldStaleToolOutputs(summaryAt >= 0 ? list.slice(summaryAt) : list),
  );
  const out: ModelMessage[] = [];
  let summaryEmitted = false;
  for (const m of sliced) {
    let content = m.content;
    if (summaryAt >= 0 && !summaryEmitted) {
      const extracted = extractContextTag(content ?? '');
      if (extracted) {
        out.push({ role: 'user', content: formatContextTag(extracted.summary) });
        content = extracted.cleanContent;
        summaryEmitted = true;
      }
    }
    if (m.role === 'user') content = stripCodeIndexBlocks(content);
    const hasImage =
      m.role === 'user' && m.imageDelivery !== 'caption' && imagePartsOf(m.parts).length > 0;
    if (!content.trim() && !hasImage) continue;
    if (m.role === 'system' || m.role === 'error') continue;
    if (m.role === 'tool') {
      if (m.toolName === 'nudge' || m.toolName === 'plan_write_blocked') continue;
      out.push({ role: 'user', content });
      continue;
    }
    if (m.role === 'user') {
      out.push({ role: 'user', content: userModelContent(m, content) });
    } else if (m.role === 'assistant') {
      out.push({ role: 'assistant', content });
    }
  }
  return out;
}

/** History from the latest plan-execution turn, without the drafting chat before it. */
function planExecutionModelMessages(ru: boolean, sessionId: string): ModelMessage[] {
  const list = readSessionMessages(sessionId);
  const labels = new Set([executePlanLabel(true), executePlanLabel(false)]);
  let start = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const label = list[i].displayContent;
    if (list[i].role === 'user' && label != null && labels.has(label)) {
      start = i;
      break;
    }
  }
  if (start >= 0) return historyToModelMessages(list.slice(start));
  const history = historyToModelMessages(list);
  const plan = readSessionPlan(sessionId);
  if (!plan?.markdown.trim()) return history;
  return [{ role: 'user', content: buildExecutePlanPrompt(plan.markdown, ru) }, ...history];
}

function appendChatError(sessionId: string, err: LlmHttpError, provider?: string) {
  const { content, errorAction } = humanizeChatError(err, provider);
  const traceId = err.traceId.trim();
  const errorCode = err.code.trim();
  appendSessionMessage(sessionId, {
    id: createId(),
    role: 'error',
    content,
    errorStatus: err.status,
    ...(traceId ? { errorTraceId: traceId } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorAction ? { errorAction } : {}),
    createdAt: Date.now(),
  });
}

function runFailureText(err: unknown, ru: boolean, provider?: string): string {
  if (isBrowserFetchFailure(err)) {
    if (provider === 'codex') return tr('lib.codex.streamFailed');
    return browserFetchFailureText(ru);
  }
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err.trim();
  return ru
    ? 'Не удалось выполнить запрос. Попробуйте ещё раз.'
    : 'The request could not be completed. Please try again.';
}

/** Persist a run failure in the chat. HTTP errors keep their status; the rest stay retryable. */
function appendRunError(sessionId: string, err: unknown, ru: boolean, provider?: string) {
  const httpErr = toLlmHttpError(err);
  if (httpErr) {
    appendChatError(sessionId, httpErr, provider);
    return;
  }
  appendSessionMessage(sessionId, {
    id: createId(),
    role: 'error',
    content: runFailureText(err, ru, provider),
    errorRetryable: true,
    createdAt: Date.now(),
  });
}

/** One automatic shrink of a rejected prompt. Null when a retry would not help. */
function trimRejectedContext(
  err: LlmHttpError,
  messages: ModelMessage[],
  system: string,
  alreadyTrimmed: boolean,
): ModelMessage[] | null {
  if (alreadyTrimmed) return null;
  if (err.code === 'context_too_large') {
    const trimmed = trimModelMessagesOldest(messages, system, MAX_INPUT_TOKENS_PER_REQUEST);
    if (!trimmed) return null;
    const before = estimateInputTokens(messages, system);
    const after = estimateInputTokens(trimmed, system);
    return contextTrimShrinksEnough(before, after) ? trimmed : null;
  }
  if (err.code === 'insufficient_tokens' && err.currentBalance > 0) {
    const prefix = cachedPrefixDiscount();
    return trimModelMessagesOldest(
      messages,
      system,
      inputTokenBudget(err.currentBalance),
      (msgs, sys) => billableInputTokens(estimateInputTokens(msgs, sys), prefix, prefix > 0),
    );
  }
  return null;
}

const NUDGE_EN =
  'You did not emit action tags and did not end with <done />. Continue with protocol tags, or finish with a short report and <done />.';

const NUDGE_RU =
  'Ты не выдал теги действий и не завершил ответ тегом <done />. Продолжай через теги протокола или закончи кратким отчётом и <done />.';

const NUDGE_TERMINAL_EN =
  'You did not emit action tags and did not end with <done />. Continue with protocol tags, or finish with a short report and <done />. Put every command inside the tag: <run_command>command</run_command>. Multi-line scripts and heredocs use the same body, then </run_command>.';

const NUDGE_TERMINAL_RU =
  'Ты не выдал теги действий и не завершил ответ тегом <done />. Продолжай через теги протокола или закончи кратким отчётом и <done />. Клади команду внутрь тега: <run_command>команда</run_command>. Многострочный скрипт и heredoc — в том же теле, затем </run_command>.';

const NUDGE_PLAN_EN =
  'You did not finish with <done /> and did not emit a search_code, read_file, or list_directory tag. Continue research with one of those tags, or emit <plan_questions> with 2–4 <question> items and end with <done />, or output the full markdown plan (`- [ ]` steps, prose, and fenced code are allowed) and end with <done />. Do not ask in free markdown. Do NOT emit create_file, edit_file, or other write tags.';

const NUDGE_PLAN_RU =
  'Ты не завершил ответ тегом <done /> и не выдал search_code, read_file или list_directory. Продолжи исследование одним из этих тегов, либо выдай <plan_questions> с 2–4 вопросами <question> и заверши <done />, либо выдай полный markdown-план (пункты `- [ ]`, проза и код в блоках разрешены) и заверши <done />. Не задавай вопросы свободным markdown. НЕ выдавай create_file, edit_file и другие write-теги.';

const FINISH_NUDGE_PLAN_EN =
  'This is the last step. Stop exploring — do NOT emit search_code, read_file, or list_directory. Either output the full markdown plan and end with <done />, or emit <plan_questions> with 2–4 clarifying <question> items and end with <done />. Do not invent a checklist when the choice is still ambiguous. Do not ask in free markdown.';

const FINISH_NUDGE_PLAN_RU =
  'Это последний шаг. Прекрати исследование — не вызывай search_code, read_file и list_directory. Либо сразу выдай полный markdown-план и заверши <done />, либо выдай <plan_questions> с 2–4 уточняющими вопросами <question> и заверши <done />. Не выдумывай чеклист, если выбор всё ещё неоднозначен. Не задавай вопросы свободным markdown.';

const FINISH_NUDGE_AGENT_EN =
  'This is the last step: the step limit for this run has been reached. Do not continue the work: the limit is exhausted. Give a short report of the result and end with <done />. In the user-facing report, say that this was the last step because the step limit was reached, and that is why the work stopped. Do not say that tool tags are forbidden.';

const FINISH_NUDGE_AGENT_RU =
  'Это последний шаг: достигнут лимит шагов этого прогона. Дальше работу не продолжай: лимит исчерпан. Кратко отчитайся о результате и заверши <done />. В отчёте пользователю напиши, что это был последний шаг из-за лимита шагов и поэтому работа остановлена. Не пиши, что tool-теги запрещены.';

const COMMAND_RUNNING_DONE_EN =
  'The command is still running. Do not emit <done />. Tell the user you are waiting, then emit <poll_command/>.';

const COMMAND_RUNNING_DONE_RU =
  'Команда ещё выполняется. Нельзя завершать <done />. Сообщи пользователю, что ждёшь, и выдай <poll_command/>.';

const COMMAND_RUNNING_POLL_EN =
  'The command is still running. Do not finish. Tell the user how long it has already run, then emit <poll_command/>.';

const COMMAND_RUNNING_POLL_RU =
  'Команда ещё выполняется. Не завершай ответ. Сообщи пользователю, сколько она уже идёт, и выдай <poll_command/>.';

const FINISH_NUDGE_ASK_EN =
  'This is the last step. Do not emit read_file. Reply to the user in plain text and end with 2–4 <answer> tags.';

const FINISH_NUDGE_ASK_RU =
  'Это последний шаг. Не вызывай read_file. Ответь пользователю обычным текстом и в конце поставь 2–4 тега <answer>.';

const PLAN_CONTINUE_NUDGE_EN =
  'The plan is incomplete (no <done />). Continue the checklist from where it was cut off and end with <done />. Do not restart the plan from the beginning.';
const PLAN_CONTINUE_NUDGE_RU =
  'План не завершён (нет <done />). Продолжи чеклист с того места, где остановился, и в конце обязательно поставь <done />. Не начинай план заново.';

const NO_PLAN_NUDGE_EN =
  'There is no plan. The previous reply contained only <thought> and <done />. Write the `- [ ]` checklist as plain text after </thought>, then <done />. If a user decision is required, emit <plan_questions> instead of inventing a checklist. An empty project is not a reason to stop.';
const NO_PLAN_NUDGE_RU =
  'Плана нету. Предыдущий ответ содержал только <thought> и <done />. Выдай пункты `- [ ]` обычным текстом после </thought> и только потом <done />. Если нужно решение пользователя, выдай <plan_questions>, а не выдуманный чеклист. Пустой проект — не повод останавливаться.';

/** Refused mode switches in a row. Stops before the general self-correction cap of 10. */
const MAX_CONSECUTIVE_SWITCH_REFUSALS = 3;
const MAX_TRANSPORT_RETRIES = 2;
const MAX_PLAN_TRUNCATE_RETRIES = 2;
const MAX_PLAN_NUDGE_RETRIES = 2;
const MAX_EMPTY_PLAN_RETRIES = 2;

function joinPlanMarkdown(accumulated: string, step: string): string {
  if (accumulated && step) return `${accumulated}\n\n${step}`;
  return accumulated || step;
}

/** Structured questions finish this planning turn and wait for the survey. */
function isClarifyingPlanReply(assistantReply: string): boolean {
  return hasPlanQuestions(assistantReply);
}

/** `<done />` in plan drafting before any checklist exists, while a retry is still allowed. */
function isPrematureEmptyPlan(opts: {
  drafting: boolean;
  done: boolean;
  finishReason: string;
  planMarkdown: string;
  assistantReply: string;
  retries: number;
}): boolean {
  return (
    opts.drafting &&
    opts.done &&
    opts.finishReason !== 'length' &&
    !hasPlanTasks(opts.planMarkdown) &&
    !isClarifyingPlanReply(opts.assistantReply) &&
    opts.retries < MAX_EMPTY_PLAN_RETRIES
  );
}

const EMPTY_RESPONSE_NUDGE_EN =
  'Your previous completion contained only internal reasoning and no protocol response. ' +
  'Now output the first concrete protocol action immediately, starting with <thought>.';
const EMPTY_RESPONSE_NUDGE_RU =
  'Предыдущий ответ содержал только внутреннее рассуждение без протокольного ответа. ' +
  'Теперь сразу выдай первое конкретное действие протокола, начиная с <thought>.';
const LENGTH_NUDGE_EN =
  'The previous response hit the model token limit and was truncated. Continue from the exact point reached; do not repeat successful actions, and do not emit <done /> until the protocol response is complete.';
const LENGTH_NUDGE_RU =
  'Предыдущий ответ достиг лимита токенов модели и был обрезан. Продолжи точно с достигнутого места, не повторяй успешные действия и не ставь <done />, пока протокольный ответ не завершён.';

const PLAN_WRITE_BLOCKED_EN = 'Error: Editing is unavailable in plan mode';
const PLAN_WRITE_BLOCKED_RU = 'Ошибка: В режиме плана редактирование недоступно';

const PLAN_CREATE_MISSING_EN =
  'Error: <done /> was emitted but these CREATE plan files do not exist on disk: ';
const PLAN_CREATE_MISSING_RU =
  'Ошибка: выдан <done />, но эти файлы из CREATE-шагов плана отсутствуют на диске: ';
const PLAN_CREATE_MISSING_FINISH_EN =
  '. Create exactly one missing file per reply with <create_file> and only then end with <done />. Fit this into at most 5 steps.';
const PLAN_CREATE_MISSING_FINISH_RU =
  '. За один ответ создай ровно один недостающий файл через <create_file> и только потом заверши <done />. Уложись максимум в 5 шагов.';
const PLAN_RECOVERY_EXTRA_STEPS = 5;
/** Extra poll turns while an agent command is still running after the normal step budget. */
export const COMMAND_WAIT_EXTRA_STEPS = 24;
const PLAN_EXECUTION_FALLBACK_STEPS = 24;
const PLAN_EXECUTION_STEP_SPARE = 10;

/** Checklist size plus spare steps. An empty checklist keeps the old fixed budget. */
export function planExecutionStepLimit(taskCount: number): number {
  if (!Number.isFinite(taskCount) || taskCount <= 0) return PLAN_EXECUTION_FALLBACK_STEPS;
  return Math.floor(taskCount) + PLAN_EXECUTION_STEP_SPARE;
}

/** Desktop executes a plan as the general agent. The web build has no general mode. */
function planExecutionChatMode(): ChatMode {
  return defaultChatMode();
}

const WRITE_FAIL_TOOLS = new Set([
  'create_file',
  'edit_file',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

const WRITE_FAIL_RECOVERY_EN =
  'Error: <done /> was emitted but these write actions failed: ';
const WRITE_FAIL_RECOVERY_RU =
  'Ошибка: выдан <done />, но эти действия записи не применились: ';
const WRITE_FAIL_RECOVERY_FINISH_EN =
  '. Re-emit ONLY the failed paths with correct tags. Do NOT emit <done /> until the tool results have no Error. Fit this into at most 5 steps.';
const WRITE_FAIL_RECOVERY_FINISH_RU =
  '. Пришли заново ТОЛЬКО упавшие пути корректными тегами. НЕ ставь <done />, пока в tool result есть Error. Уложись максимум в 5 шагов.';

export const WRITE_FINISH_NUDGE_RU =
  'Правки применены. Если задача решена — ответь только кратким отчётом и <done />. Не делай повторный edit_file ради косметики.';
export const WRITE_FINISH_NUDGE_EN =
  'Edits applied. If the task is solved, reply with only a short report and <done />. Do not emit another edit_file just to tidy the same change.';

export const REPORT_NUDGE_RU =
  'Отчёт для пользователя отсутствует. Не повторяй правки. Напиши вне тегов 1–3 предложения в прошедшем времени: какие файлы созданы или изменены. Закончи <done />.';
export const REPORT_NUDGE_EN =
  'The user-facing report is missing. Do not repeat file changes. Outside any tag, write 1–3 past-tense sentences naming the files created or changed, then end with <done />.';

export function isSuccessfulWriteOnlyStep(
  actions: { type: string }[],
  results: { toolName: string; content: string }[],
): boolean {
  if (!actions.length || !results.length) return false;
  if (
    actions.some(
      (a) =>
        a.type === 'read_file' ||
        a.type === 'list_directory' ||
        a.type === 'search_code' ||
        a.type === 'web_search' ||
        a.type === 'fetch_page_text',
    )
  ) {
    return false;
  }
  if (!actions.every((a) => WRITE_FAIL_TOOLS.has(a.type))) return false;
  if (results.some((r) => /^Error\b/i.test(r.content.trim()) || r.content.trim().startsWith('Ошибка'))) {
    return false;
  }
  return results.every((r) => isWriteSuccess(r));
}

function isWriteFailure(r: { toolName: string; content: string }): boolean {
  return WRITE_FAIL_TOOLS.has(r.toolName) && /^Error\b/i.test(r.content.trim());
}

function isWriteSuccess(r: { toolName: string; content: string }): boolean {
  if (!WRITE_FAIL_TOOLS.has(r.toolName)) return false;
  const text = r.content.trim();
  if (/^Error\b/i.test(text)) return false;
  if (/отменено пользователем/i.test(text)) return false;
  return true;
}

export type EditStreak = { path: string; count: number } | null;

/** Consecutive successful edits of one path. The 6th ACK is a full view, then the streak resets. */
export function advanceEditStreak(
  streak: EditStreak,
  results: { toolName: string; path?: string; content: string }[],
): { streak: EditStreak; fullViewIndexes: number[] } {
  let next = streak;
  const fullViewIndexes: number[] = [];
  let sawSuccess = false;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.toolName !== 'edit_file') continue;
    if (!isWriteSuccess(result) || !result.path) {
      next = null;
      continue;
    }
    sawSuccess = true;
    next =
      next?.path === result.path
        ? { path: result.path, count: next.count + 1 }
        : { path: result.path, count: 1 };
    if (next.count > 5) {
      fullViewIndexes.push(i);
      next = null;
    }
  }
  if (!sawSuccess) next = null;
  return { streak: next, fullViewIndexes };
}

function syncPlanProgress(
  sessionId: string,
  stages: { type: 'start_stage' | 'complete_stage'; name: string }[],
  results: { toolName: string; path?: string; content: string }[],
) {
  for (const stage of stages) {
    if (stage.type === 'start_stage') applyPlanStageEvent(stage, sessionId);
  }
  if (results.some(isWriteFailure)) return;
  for (const result of results) {
    if (isWriteSuccess(result) && result.path) completePlanTaskForPath(result.path, sessionId);
  }
  for (const stage of stages) {
    if (stage.type === 'complete_stage') applyPlanStageEvent(stage, sessionId);
  }
}

function writeFailurePaths(failures: { path?: string; content: string }[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const f of failures) {
    const p = f.path?.trim();
    if (p) {
      if (seen.has(p)) continue;
      seen.add(p);
      paths.push(p);
      continue;
    }
    const m = /\b(?:for|для)\s+(\S+?)\)/.exec(f.content);
    if (m && !seen.has(m[1])) {
      seen.add(m[1]);
      paths.push(m[1]);
    }
  }
  return paths;
}

const STEP_DELAY_MS = 500;
const PLAN_EXPLORE_DELAY_MS = 1000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isPriorExecutePlanTurn(m: ChatMessage): boolean {
  if (m.role !== 'user') return false;
  const label = m.displayContent?.trim();
  if (label === executePlanLabel(true) || label === executePlanLabel(false)) return true;
  const content = m.content.trimStart();
  return (
    content.startsWith('Выполни утверждённый план') ||
    content.startsWith('Execute the approved plan') ||
    content.startsWith('Выполни следующий план')
  );
}

/** User turns that describe the task, without plan dumps or earlier execution attempts. */
function priorUserTaskContext(sessionId: string): string {
  const chunks: string[] = [];
  for (const m of readSessionMessages(sessionId)) {
    if (m.role !== 'user' || isPriorExecutePlanTurn(m)) continue;
    const text = m.content.trim();
    if (!text) continue;
    chunks.push(text);
  }
  if (!chunks.length) return '';
  return (
    'Исходная задача пользователя (контекст задачи; утверждённый план ниже является техническим заданием):\n' +
    chunks.join('\n\n')
  );
}

function buildExecutePlanPrompt(markdown: string, ru: boolean): string {
  const baseInstruction = ru
    ? 'Выполни утверждённый план (Фаза 2) сверху вниз. ' +
      'Текст и схема до первого заголовка «### Stage» — постановка задачи, не шаги; начни с первого этапа. ' +
      'В начале этапа один раз выдай <start_stage name="точное название заголовка"/>. ' +
      'В одном ответе можно создать до 4 небольших независимых файлов (create_file короче 150 строк). Крупный файл и любую правку edit_file оставляй по одному на ответ. ' +
      'Когда все задачи этапа успешно выполнены, выдай <complete_stage name="точное название заголовка"/>. ' +
      'После всех этапов кратко отчитайся и заверши <done />.'
    : 'Execute the approved plan (Phase 2) from top to bottom. ' +
      'Text and any diagram before the first "### Stage" heading are the problem statement, not steps; start at the first stage. ' +
      'When you begin a stage, emit <start_stage name="exact heading"/> once. ' +
      'In one reply you may create up to 4 small independent files (create_file under 150 lines). Keep a large file, and any edit_file, to one per reply. ' +
      'When every task in the stage has succeeded, emit <complete_stage name="exact heading"/>. ' +
      'After every stage is closed, give a short report and end with <done />.';
  return `${PHASE2_EXECUTION_SYSTEM_NOTE}\n\n${baseInstruction}\n\n${markdown}`;
}

/** CREATE checklist paths that are still missing after the model claimed done. */
async function missingPlanCreatePaths(fs: AnyWorkspaceFs, sessionId: string): Promise<string[]> {
  const plan = readSessionPlan(sessionId);
  if (!plan?.tasks.length) return [];
  const missing: string[] = [];
  for (const task of plan.tasks) {
    if (task.action !== 'CREATE') continue;
    const path = task.filePath.trim();
    if (!path) continue;
    if (!(await fs.exists(path))) missing.push(path);
  }
  return missing;
}

function appendToolFeedback(
  sessionId: string,
  results: { toolName: string; path?: string; content: string }[],
  agentTurnId?: string,
): string[] {
  const parts: string[] = [];
  for (const r of results) {
    parts.push(r.content);
    appendSessionMessage(sessionId, {
      id: createId(),
      role: 'tool',
      content: r.content,
      toolName: r.toolName,
      ...(r.path ? { toolPath: r.path } : {}),
      toolCallId: createId(),
      ...(agentTurnId ? { agentTurnId } : {}),
      createdAt: Date.now(),
    });
  }
  return parts;
}

/** Persist a loop-to-model reply without treating it as an applied tool result. */
function appendLoopFeedback(
  sessionId: string,
  toolName: 'nudge' | 'loop_refuse' | 'loop_warn' | 'loop_feedback',
  content: string,
  agentTurnId?: string,
  path?: string,
): void {
  appendSessionMessage(sessionId, {
    id: createId(),
    role: 'tool',
    content,
    toolName,
    ...(path ? { toolPath: path } : {}),
    toolCallId: createId(),
    ...(agentTurnId ? { agentTurnId } : {}),
    createdAt: Date.now(),
  });
}

function pushLoopFeedback(
  sessionId: string,
  feedbackParts: string[],
  content: string,
  agentTurnId: string | undefined,
  toolName: 'loop_warn' | 'loop_feedback' = 'loop_feedback',
): void {
  feedbackParts.push(content);
  appendLoopFeedback(sessionId, toolName, content, agentTurnId);
}

/** Tags that change project files. Their successful results list the changed files in terminal mode. */
const TERMINAL_EDIT_TOOLS = new Set(['create_file', 'edit_file']);
const CHANGED_FILES_CAP = 20;

/** Files the terminal session created or edited, most recent last. Read from the session, so it survives history rebuilds. */
export function terminalChangedFiles(sessionId: string): string[] {
  const paths: string[] = [];
  for (const m of readSessionMessages(sessionId)) {
    if (m.role !== 'tool' || !m.toolName || !TERMINAL_EDIT_TOOLS.has(m.toolName)) continue;
    if (!m.toolPath || m.content.startsWith('Error')) continue;
    const idx = paths.indexOf(m.toolPath);
    if (idx >= 0) paths.splice(idx, 1);
    paths.push(m.toolPath);
  }
  return paths.slice(-CHANGED_FILES_CAP);
}

function changedFilesLine(paths: string[], ru: boolean, mode: 'terminal' | 'browser'): string {
  const list = paths.map((p) => `\`${p}\``).join(', ');
  if (mode === 'browser') {
    return ru
      ? `Файлы, изменённые в этой сессии браузера: ${list}.`
      : `Files changed in this browser session: ${list}.`;
  }
  return ru ? `Файлы, изменённые в этой сессии терминала: ${list}.` : `Files changed in this terminal session: ${list}.`;
}

async function gatherContext(
  fs: AnyWorkspaceFs,
  mentions: ChatMention[],
  ru: boolean,
  sessionId?: string,
): Promise<SelectiveContext> {
  const tabs = getAllFileTabPaths();
  return collectSelectiveContext({
    fs,
    openFiles: get(openFiles),
    openTabPaths: tabs,
    mentions,
    ru,
    gitignore: fs.gitignore,
    planMarkdown: sessionId ? (readSessionPlan(sessionId)?.markdown ?? '') : '',
    explainDiff: sessionId ? readSessionExplainDiff(sessionId) : false,
  });
}

async function resolveProjectRules(mentions: ChatMention[]): Promise<InstructionBlock[]> {
  const activeFile = getActiveFilePath();
  const mentionPaths = mentions.map((m) => m.path);
  const selected = selectRulesForContext(get(projectRulesStore), {
    activeFile,
    mentionPaths,
  });
  const fs = getWorkspace();
  const contextMd = fs
    ? await loadContextMdBlocks(fs, [activeFile, ...mentionPaths])
    : [];
  return [...selected, ...contextMd];
}

/** Publish the files-closed context size so the next i-coder request can discount it. */
function replyRu(model: LlmModel | null | undefined): boolean {
  return modelReplyLanguage(model) !== 'en';
}

function webToolsEnabled(): boolean {
  return isDesktop() && get(webSearch).enabled;
}

function publishEmptyContextPrefix(
  model: LlmModel,
  fs: AnyWorkspaceFs,
  mode: ChatMode,
  ru: boolean,
  conflictResolve = false,
  explainDiff = false,
  httpClient: { path: string; line: number | null } | null = null,
  dbClient: { name: string; engine: string; database: string; table?: string | null } | null = null,
  automationScript: { formKey: string } | null = null,
  fileProtocol: ReturnType<typeof readSessionFileProtocol> = 'search-replace',
  mcpTools = false,
  mcpCatalog = '',
  terminalAvailable = true,
  hostEnvironment: HostEnvironmentPrompt | null = null,
  terminalSecurity: LlmModel['security'] = undefined,
) {
  if (!isIcoderFamily(model.provider)) {
    setCachedPrefixTokens(0);
    return;
  }
  const rules = selectRulesForContext(get(projectRulesStore), {
    activeFile: null,
    mentionPaths: [],
  });
  setCachedPrefixTokens(
    estimateEmptyContextTokens({
      provider: model.provider,
      mode,
      ru,
      conflictResolve,
      explainDiff,
      httpClient,
      dbClient,
      automationScript,
      fileProtocol,
      webTools: webToolsEnabled(),
      mcpTools,
      mcpCatalog,
      terminalAvailable,
      hostEnvironment,
      terminalSecurity: model.security,
      workspaceName: fs.name,
      rootPath: workspaceRootPath(fs),
      projectStructure: formatProjectStructure(get(treeStore), {
        expanded: get(treeExpandedStore),
        activeFile: null,
        activeFiles: [],
      }),
      projectRules: rules,
    }),
  );
}

/** Absolute folder on disk for desktop projects. Cloud and browser projects have none. */
function workspaceRootPath(fs: AnyWorkspaceFs): string | undefined {
  return 'rootPath' in fs && typeof fs.rootPath === 'string' ? fs.rootPath : undefined;
}

/** Unfinished agent command for this project. Does not open a terminal. */
function peekRunningAgentCommand(fs: AnyWorkspaceFs): string {
  if (!isDesktop()) return '';
  const root = workspaceRootPath(fs);
  if (!root) return '';
  return peekPendingAgentCommand(root);
}

function actionCallParts(
  actions: XmlAction[],
  pollCommand: string,
): { toolName: string; path?: string }[] {
  return actions
    .filter((action) => action.type !== 'switch_mode')
    .map((action) => {
      const path =
        action.type === 'poll_command'
          ? pollCommand || undefined
          : actionPathLabel(action) || undefined;
      return { toolName: action.type, path };
    });
}

function refuseBlockedLoopCalls(
  calls: { toolName: string; path?: string }[],
  ru: boolean,
): { toolName: string; path?: string; content: string }[] {
  const content = formatLoopRefuse(calls, ru);
  return calls.map((call) => ({
    toolName: call.toolName,
    ...(call.path ? { path: call.path } : {}),
    content,
  }));
}

const CANCELLED_COMMAND_STDERR = 'Command cancelled by the user.';

function lastCommandResultStillRunning(sessionId: string): boolean {
  const messages = readSessionMessages(sessionId);
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'tool') continue;
    if (message.toolName !== 'run_command' && message.toolName !== 'poll_command') continue;
    if (!isAppliedCommandContent(message.content)) continue;
    return /<status>\s*running\s*<\/status>/i.test(message.content);
  }
  return false;
}

/**
 * Stop left a command between polls. Cancel the PTY and close the chat card
 * so the last result is no longer `<status>running</status>`.
 */
async function closeRunningAgentCommand(
  sessionId: string,
  fs: AnyWorkspaceFs,
  agentTurnId: string,
): Promise<void> {
  if (!isDesktop()) return;
  const root = workspaceRootPath(fs);
  if (!root || !peekPendingAgentCommand(root)) return;
  const closed = await cancelPendingAgentCommand(root);
  if (!closed || !lastCommandResultStillRunning(sessionId)) return;
  appendSessionMessage(sessionId, {
    id: createId(),
    role: 'tool',
    content: formatToolResponse({
      command: closed.command,
      cwd: closed.cwd,
      exitCode: 130,
      stdout: '',
      stderr: CANCELLED_COMMAND_STDERR,
    }),
    toolName: 'poll_command',
    toolPath: closed.command,
    toolCallId: createId(),
    agentTurnId,
    createdAt: Date.now(),
  });
}

async function ensureEmbeddedBrowser(sessionId: string) {
  openBrowserTab(sessionId);
  if (!isDesktop()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('browser_ensure_session', { session: sessionId }).catch(() => {});
}

function buildPromptOpts(
  model: LlmModel,
  fs: AnyWorkspaceFs,
  mode: ChatMode,
  selective: SelectiveContext,
  projectRules: InstructionBlock[],
  ru: boolean,
): BuildSystemPromptOpts {
  const activeFiles = getActiveFilePaths();
  return {
    provider: model.provider,
    mode,
    workspaceName: fs.name,
    rootPath: workspaceRootPath(fs),
    projectStructure: formatProjectStructure(get(treeStore), {
      expanded: get(treeExpandedStore),
      activeFile: getActiveFilePath(),
      activeFiles,
    }),
    activeFile: getActiveFilePath(),
    attachedFiles: selective.attachedFiles,
    openFiles: selective.openFiles,
    projectRules,
    ru,
    terminalSecurity: model.security,
  };
}

function appendMaskedUser(
  apiMessages: ModelMessage[],
  content: string,
  planMode = false,
  ru = false,
  mask = true,
  mcpTools = false,
): ModelMessage[] {
  // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
  // const masked = mask ? maskData(content).text : content;
  const masked = content;
  void mask;
  const last = apiMessages.at(-1);
  if (last && last.role === 'user' && typeof last.content === 'string') {
    const combined = `${last.content}\n\n---\n\n${masked}`;
    const finalized = planMode ? withPlanModeMarker(combined, ru, mcpTools) : combined;
    return [...apiMessages.slice(0, -1), { role: 'user', content: finalized }];
  }
  const body = planMode ? withPlanModeMarker(masked, ru, mcpTools) : masked;
  return [...apiMessages, { role: 'user', content: body }];
}

function mentionsFromParts(parts?: UserMessagePart[]): ChatMention[] {
  if (!parts?.length) return [];
  return parts
    .filter((p): p is Extract<UserMessagePart, { type: 'mention' }> => p.type === 'mention')
    .map((p) => ({
      path: p.path,
      startLine: p.startLine,
      endLine: p.endLine,
      kind: p.kind,
      base: p.base,
      head: p.head,
      diffId: p.diffId,
      text: p.text,
    }));
}

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof Error && e.name === 'AbortError') ||
    (!!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError')
  );
}

/** Model-only block so a follow-up rewrites the whole plan. The chat bubble keeps the user text. */
function currentPlanRevisionBlock(sessionId: string): string {
  const markdown = readSessionPlan(sessionId)?.markdown.trim() ?? '';
  if (!markdown || isSearchRefusalDraft(markdown)) return '';
  return [
    '[CURRENT PLAN]',
    markdown,
    '[/CURRENT PLAN]',
    'The user may ask to change this plan. Output the FULL updated plan in markdown, keeping previous valid steps, then <done />.',
  ].join('\n');
}

function appendVisionFailure(
  sessionId: string,
  userText: string,
  isPlanDraft: boolean,
  parts: UserMessagePart[],
  imageDelivery?: ChatMessage['imageDelivery'],
) {
  const content = isPlanDraft ? `${PHASE1_PLAN_SYSTEM_NOTE}\n\n${userText}` : userText;
  appendSessionMessage(sessionId, {
    id: createId(),
    role: 'user',
    content,
    ...(isPlanDraft ? { displayContent: userText } : {}),
    ...(parts.length ? { parts } : {}),
    ...(imageDelivery ? { imageDelivery } : {}),
    createdAt: Date.now(),
  });
}

function modelForRun(sessionId: string): LlmModel | null {
  const id = readSessionModel(sessionId);
  if (!id) return null;
  return get(models).find((item) => item.id === id) ?? null;
}

/** Re-run the agent from an existing user turn without adding another user bubble. */
async function retryFromUserMessage(
  userMsg: ChatMessage,
  hooks: AgentHooks,
  sessionId: string,
  prepare?: () => void,
) {
  const model = modelForRun(sessionId);
  if (!model) {
    hooks.onError(tr('lib.agent.pickModel'));
    return;
  }

  const fs = getWorkspace();
  if (!fs) {
    hooks.onError(tr('lib.agent.openProject'));
    return;
  }

  const controller = beginSessionController(sessionId);
  if (!controller) {
    hooks.onError(tr('lib.agent.alreadyRunning'));
    return;
  }

  prepare?.();

  const storedMode = readSessionMode(sessionId);
  const ru = replyRu(model);
  const rawMentions = mentionsFromParts(userMsg.parts);
  const mentions = mentionsWithoutVisionImages(
    rawMentions,
    rawMentions.filter((m) => !m.kind && isVisionImagePath(m.path)).map((m) => m.path),
  );
  const continuePlan = readSessionPlan(sessionId)?.status === 'executing';
  const mode: ChatMode = continuePlan ? planExecutionChatMode() : storedMode;
  if (continuePlan && storedMode !== mode) writeSessionMode(sessionId, mode);
  const needsWriteLock = sessionNeedsWriteLock(mode);
  publishRun(sessionId, {
    status: needsWriteLock ? 'queued' : 'running',
    streaming: '',
    phase: null,
  });

  let holdsWrite = false;
  try {
    const selective = await gatherContext(fs, mentions, ru, sessionId);
    if (controller.signal.aborted) return;

    if (needsWriteLock) {
      holdsWrite = await waitForAgentWrite(sessionId, controller.signal, controller);
      if (!holdsWrite) return;
    }
    if (controller.signal.aborted) return;

    await runAgentLoop({
      sessionId,
      model,
      fs,
      mode,
      hooks: sessionHooks(sessionId, hooks, controller.signal),
      mentions,
      ru,
      runId: createId(),
      maxSteps: continuePlan
        ? planExecutionStepLimit(readSessionPlan(sessionId)?.tasks.length ?? 0)
        : mode === 'plan' || mode === 'browser'
          ? 24
          : mode === 'ask'
            ? 6
            : agentStepLimitFor(model),
      nudgeLimit: nudgeLimitFor(model),
      initialSelective: selective,
      markPlanComplete: continuePlan,
      initialMessages: continuePlan ? planExecutionModelMessages(ru, sessionId) : undefined,
      signal: controller.signal,
      ensureWriteLock: async () => {
        if (holdsWrite) return true;
        const ok = await waitForAgentWrite(sessionId, controller.signal, controller);
        if (ok) holdsWrite = true;
        return ok;
      },
    });
  } catch (e) {
    if (!controller.signal.aborted && !isAbortError(e)) {
      appendRunError(sessionId, e, ru, model.provider);
    }
  } finally {
    if (holdsWrite) releaseAgentWrite(sessionId, controller);
    finishSessionRun(sessionId, controller);
    void flushRunIndex(sessionId);
  }
}

/** Re-run agent from the user turn before a chat HTTP error, without duplicating the user bubble. */
export async function retryAfterError(errorId: string, hooks: AgentHooks, sessionId = activeSessionId()) {
  if (controllers.has(sessionId)) {
    hooks.onError(tr('lib.agent.alreadyRunning'));
    return;
  }

  const list = readSessionMessages(sessionId);
  const errIdx = list.findIndex((m) => m.id === errorId && m.role === 'error');
  if (errIdx < 0) {
    hooks.onError(tr('lib.agent.errorNotFound'));
    return;
  }

  let userMsg: ChatMessage | undefined;
  for (let i = errIdx - 1; i >= 0; i--) {
    if (list[i].role === 'user') {
      userMsg = list[i];
      break;
    }
  }
  if (!userMsg) {
    hooks.onError(tr('lib.agent.nothingToRetry'));
    return;
  }

  await retryFromUserMessage(userMsg, hooks, sessionId, () => removeSessionMessage(sessionId, errorId));
}

/** Re-send or continue the latest user turn after stop, without duplicating the user bubble. */
export async function retryUserMessage(userMsgId: string, hooks: AgentHooks, sessionId = activeSessionId()) {
  if (controllers.has(sessionId)) {
    hooks.onError(tr('lib.agent.alreadyRunning'));
    return;
  }

  const list = readSessionMessages(sessionId);
  const userMsg = list.find((message) => message.id === userMsgId && message.role === 'user');
  if (!userMsg || !isRetryableUserTurn(list, userMsgId)) {
    hooks.onError(tr('lib.agent.nothingToRetry'));
    return;
  }

  await retryFromUserMessage(userMsg, hooks, sessionId);
}

export async function runAgent(
  userText: string,
  hooks: AgentHooks,
  mentions: ChatMention[] = [],
  parts?: UserMessagePart[],
  sessionId = activeSessionId(),
) {
  if (readSessionReview(sessionId)) hooks = { ...hooks, openFile: () => {} };
  const model = modelForRun(sessionId);
  if (!model) {
    hooks.onError(tr('lib.agent.pickModel'));
    return;
  }

  const fs = getWorkspace();
  if (!fs) {
    hooks.onError(tr('lib.agent.openProject'));
    return;
  }

  const controller = beginSessionController(sessionId);
  if (!controller) {
    hooks.onError(tr('lib.agent.alreadyRunning'));
    return;
  }

  const storedMode = readSessionMode(sessionId);
  const ru = replyRu(model);
  const planExecuting = readSessionPlan(sessionId)?.status === 'executing';
  const cancelPlan = planExecuting && isCancelPlanPrompt(userText);
  if (cancelPlan) setPlanStatus('ready', sessionId);
  const continuePlan = planExecuting && !cancelPlan;
  const mode: ChatMode = continuePlan ? planExecutionChatMode() : storedMode;
  if (continuePlan && storedMode !== mode) writeSessionMode(sessionId, mode);
  const needsWriteLock = sessionNeedsWriteLock(mode);
  publishRun(sessionId, {
    status: needsWriteLock ? 'queued' : 'running',
    streaming: '',
    phase: null,
  });

  let holdsWrite = false;
  try {
    const outgoingText = await messageWithPinnedSkills(sessionId, userText);
    if (controller.signal.aborted) return;
    const reviewAnchor = readSessionReview(sessionId);
    const reviewBlock = reviewAnchor ? await buildReviewAnchorBlock(reviewAnchor) : '';
    if (controller.signal.aborted) return;
    const sessionHooksForRun = sessionHooks(sessionId, hooks, controller.signal);
    const resolved = await resolveMentionImages(fs, parts);
    let messageParts = resolved.parts;
    const contextMentions = mentionsWithoutVisionImages(mentions, resolved.skipPaths);
    if (resolved.error) {
      appendVisionFailure(sessionId, outgoingText, mode === 'plan', messageParts);
      appendSessionMessage(sessionId, {
        id: createId(),
        role: 'error',
        content: resolved.error,
        createdAt: Date.now(),
      });
      return;
    }

    const isPlanDraft = mode === 'plan';
    const runId = createId();
    const modelBody = reviewBlock ? reviewUserMessage(outgoingText, reviewBlock).content : outgoingText;
    let fullUserContent = isPlanDraft ? `${PHASE1_PLAN_SYSTEM_NOTE}\n\n${modelBody}` : modelBody;
    let imageDelivery: ChatMessage['imageDelivery'];
    let imageCaption: string | undefined;

    // Show the user's message right away; the final version (caption, index paths) replaces it below.
    const userMsgId = createId();
    const userCreatedAt = Date.now();
    appendSessionMessage(sessionId, {
      id: userMsgId,
      role: 'user',
      content: fullUserContent,
      ...(isPlanDraft || reviewBlock ? { displayContent: outgoingText } : {}),
      ...(messageParts.length ? { parts: messageParts } : {}),
      createdAt: userCreatedAt,
    });
    /** Failure branches below write their own user message, so the placeholder must go first. */
    const dropUserPlaceholder = () => removeSessionMessage(sessionId, userMsgId);

    const images = imagePartsOf(messageParts);
    if (images.length) {
      const vision = planVision(model, get(models), true);
      if (vision.kind === 'missing') {
        dropUserPlaceholder();
        appendVisionFailure(sessionId, outgoingText, isPlanDraft, messageParts, 'caption');
        appendSessionMessage(sessionId, {
          id: createId(),
          role: 'error',
          content: NO_IMAGE_MODEL_MESSAGE,
          createdAt: Date.now(),
        });
        return;
      }
      if (vision.kind === 'inline') {
        imageDelivery = 'inline';
      } else if (vision.kind === 'caption') {
        notePhase(
          sessionId,
          { phase: 'thinking', message: tr('chat.phase.vision') },
          sessionHooksForRun,
          controller.signal,
        );
        try {
          const description = await describeImages({
            model: vision.model,
            userText: outgoingText,
            images,
            runId,
            signal: controller.signal,
            onUsage: (usage) => recordSessionTokenUsage(sessionId, usage),
          });
          const body = captionedUserContent(outgoingText, description);
          fullUserContent = isPlanDraft ? `${PHASE1_PLAN_SYSTEM_NOTE}\n\n${body}` : body;
          imageDelivery = 'caption';
          imageCaption = description.trim();
        } catch (e) {
          dropUserPlaceholder();
          if (isAbortError(e) || controller.signal.aborted) {
            appendVisionFailure(sessionId, outgoingText, isPlanDraft, messageParts, 'caption');
            return;
          }
          appendVisionFailure(sessionId, outgoingText, isPlanDraft, messageParts, 'caption');
          const httpErr = toLlmHttpError(e);
          if (httpErr?.code === 'no_image_model') {
            appendSessionMessage(sessionId, {
              id: createId(),
              role: 'error',
              content: NO_IMAGE_MODEL_MESSAGE,
              createdAt: Date.now(),
            });
          } else if (httpErr) {
            appendChatError(sessionId, httpErr, vision.model.provider);
          } else {
            appendSessionMessage(sessionId, {
              id: createId(),
              role: 'error',
              content: 'Не удалось распознать изображение.',
              createdAt: Date.now(),
            });
          }
          return;
        }
      }
    }
    const selective = await gatherContext(fs, contextMentions, ru, sessionId);
    if (controller.signal.aborted) return;

    if (isPlanDraft) {
      const revision = currentPlanRevisionBlock(sessionId);
      if (revision && !fullUserContent.includes('[CURRENT PLAN]')) {
        fullUserContent = `${fullUserContent}\n\n${revision}`;
      }
    }

    /** Index block lives only in this run's request messages, never in session content. */
    let codeIndexBlock: string | undefined;
    let indexPaths: string[] | undefined;
    const httpChat = readSessionHttpClient(sessionId);
    const dbChat = readSessionDbClient(sessionId);
    const conflictChat = readSessionConflictResolve(sessionId);
    const explainChat = readSessionExplainDiff(sessionId);
    if (!httpChat && !dbChat && !conflictChat && !explainChat && !controller.signal.aborted) {
      const clearIndexSearch = () => setIndexSearchPending(userMsgId, false);
      controller.signal.addEventListener('abort', clearIndexSearch, { once: true });
      try {
        const found = await import('../embedding/retrieve').then((m) =>
          m.retrieveCodeIndex(userText, model, (busy) => {
            if (busy && controller.signal.aborted) return;
            setIndexSearchPending(userMsgId, busy);
          }),
        );
        if (!controller.signal.aborted && found) {
          codeIndexBlock = found.block;
          indexPaths = found.paths;
        }
      } catch {
        /* retrieval is optional */
      } finally {
        controller.signal.removeEventListener('abort', clearIndexSearch);
        if (controller.signal.aborted) clearIndexSearch();
      }
    }
    if (controller.signal.aborted) return;

    if (reviewBlock && !fullUserContent.includes('<review_anchor')) {
      fullUserContent = `${reviewBlock}\n\n${fullUserContent}`;
    }

    // Replace the placeholder shown at send time with the final message (same id and position).
    const userMsg: ChatMessage = {
      id: userMsgId,
      role: 'user',
      content: fullUserContent,
      ...(isPlanDraft || imageCaption || indexPaths || reviewBlock ? { displayContent: outgoingText } : {}),
      ...(indexPaths ? { indexPaths } : {}),
      ...(messageParts.length ? { parts: messageParts } : {}),
      ...(imageDelivery ? { imageDelivery } : {}),
      ...(imageCaption ? { imageCaption } : {}),
      contextItems: selective.contextItems,
      createdAt: userCreatedAt,
    };
    replaceSessionMessage(sessionId, userMsg);
    if (controller.signal.aborted) return;

    if (needsWriteLock) {
      holdsWrite = await waitForAgentWrite(sessionId, controller.signal, controller);
      if (!holdsWrite) return;
    }
    if (controller.signal.aborted) return;

    await runAgentLoop({
      sessionId,
      model,
      fs,
      mode,
      hooks: sessionHooksForRun,
      mentions: contextMentions,
      ru,
      runId,
      maxSteps: continuePlan
        ? planExecutionStepLimit(readSessionPlan(sessionId)?.tasks.length ?? 0)
        : mode === 'plan' || mode === 'browser'
          ? 24
          : mode === 'ask'
            ? 6
            : agentStepLimitFor(model),
      nudgeLimit: nudgeLimitFor(model),
      initialSelective: selective,
      markPlanComplete: continuePlan,
      initialMessages: continuePlan ? planExecutionModelMessages(ru, sessionId) : undefined,
      codeIndexBlock,
      signal: controller.signal,
      ensureWriteLock: async () => {
        if (holdsWrite) return true;
        const ok = await waitForAgentWrite(sessionId, controller.signal, controller);
        if (ok) holdsWrite = true;
        return ok;
      },
    });
  } catch (e) {
    if (!controller.signal.aborted && !isAbortError(e)) {
      appendRunError(sessionId, e, ru, model.provider);
    }
  } finally {
    if (holdsWrite) releaseAgentWrite(sessionId, controller);
    finishSessionRun(sessionId, controller);
    void flushRunIndex(sessionId);
  }
}

/** Run agent to execute the current plan checklist. */
export async function runPlanExecution(markdown: string, hooks: AgentHooks, sessionId = activeSessionId()) {
  const model = modelForRun(sessionId);
  if (!model) {
    hooks.onError(tr('lib.agent.pickModel'));
    return;
  }

  const fs = getWorkspace();
  if (!fs) {
    hooks.onError(tr('lib.agent.openProject'));
    return;
  }

  const controller = beginSessionController(sessionId);
  if (!controller) {
    hooks.onError(tr('lib.agent.alreadyRunning'));
    return;
  }

  const ru = replyRu(model);
  const taskContext = priorUserTaskContext(sessionId);
  const userText = taskContext
    ? `${taskContext}\n\n${buildExecutePlanPrompt(markdown, ru)}`
    : buildExecutePlanPrompt(markdown, ru);

  const mode = planExecutionChatMode();
  writeSessionMode(sessionId, mode);
  const needsWriteLock = sessionNeedsWriteLock(mode);
  publishRun(sessionId, {
    status: needsWriteLock ? 'queued' : 'running',
    streaming: '',
    phase: null,
  });

  let holdsWrite = false;
  try {
    const selective = await gatherContext(fs, [], ru, sessionId);
    if (controller.signal.aborted) return;

    appendSessionMessage(sessionId, {
      id: createId(),
      role: 'user',
      content: userText,
      displayContent: executePlanLabel(ru),
      contextItems: selective.contextItems,
      createdAt: Date.now(),
    });

    if (needsWriteLock) {
      holdsWrite = await waitForAgentWrite(sessionId, controller.signal, controller);
      if (!holdsWrite || controller.signal.aborted) return;
    } else if (controller.signal.aborted) return;
    setPlanStatus('executing', sessionId);

    await runAgentLoop({
      sessionId,
      model,
      fs,
      mode,
      hooks: sessionHooks(sessionId, hooks, controller.signal),
      mentions: [],
      ru,
      runId: createId(),
      maxSteps: planExecutionStepLimit(parsePlanTasks(markdown).length),
      nudgeLimit: nudgeLimitFor(model),
      initialSelective: selective,
      markPlanComplete: true,
      // The execution prompt carries the original user request and the approved
      // plan. Do not resend plan-generation turns or earlier execution attempts.
      initialMessages: [{ role: 'user', content: userText }],
      signal: controller.signal,
      ensureWriteLock: async () => {
        if (holdsWrite) return true;
        const ok = await waitForAgentWrite(sessionId, controller.signal, controller);
        if (ok) holdsWrite = true;
        return ok;
      },
    });
  } catch (e) {
    if (!controller.signal.aborted && !isAbortError(e)) {
      appendRunError(sessionId, e, ru, model.provider);
    }
  } finally {
    if (holdsWrite) releaseAgentWrite(sessionId, controller);
    finishSessionRun(sessionId, controller);
    void flushRunIndex(sessionId);
  }
}

/** Resume an approved plan from chat without dropping its execution state. */
export async function continuePlanExecution(hooks: AgentHooks, sessionId = activeSessionId()) {
  const ru = replyRu(modelForRun(sessionId));
  await runAgent(
    ru
      ? 'Продолжай выполнение утверждённого плана с того места, где остановился.'
      : 'Continue executing the approved plan from where you stopped.',
    hooks,
    [],
    undefined,
    sessionId,
  );
}

async function runAgentLoop(opts: {
  sessionId: string;
  model: LlmModel;
  fs: AnyWorkspaceFs;
  mode: ChatMode;
  hooks: AgentHooks;
  mentions: ChatMention[];
  ru: boolean;
  runId: string;
  maxSteps: number;
  nudgeLimit: number;
  initialSelective: SelectiveContext;
  markPlanComplete: boolean;
  initialMessages?: ModelMessage[];
  /** Ephemeral `<code_index>` preview for this run only; never persisted to session content. */
  codeIndexBlock?: string;
  /** Stable for the whole run — survives early finishSessionRun / controller map delete. */
  signal: AbortSignal;
  /** Taken when a general run switches into the terminal. */
  ensureWriteLock?: () => Promise<boolean>;
}) {
  const { sessionId, model, fs, mode, hooks, mentions, ru, maxSteps, nudgeLimit } = opts;
  const agentTurnId = createId();
  const appendMessage = (msg: ChatMessage) =>
    appendSessionMessage(sessionId, { ...msg, agentTurnId });
  const runSignal = () => opts.signal;
  let accumulatedPlanMarkdown = '';
  let lastPlanAssistantReply = '';
  let explicitPlan: string | null = null;
  let sawExplicitPlan = false;
  let draftingThisRun = false;
  let wroteFiles = false;

  try {
    if (opts.codeIndexBlock) publishRun(sessionId, { codeIndexBlock: opts.codeIndexBlock }, opts.signal);
    /** Mentions stay fixed; open tabs refresh each step via append-only context snapshots. */
    let selective: SelectiveContext = opts.initialSelective;
    let stepCompletion = 0;
    const noteUsage = (usage: LlmCallUsage) => {
      recordSessionTokenUsage(sessionId, usage);
      if (usage.completionTokens > 0) stepCompletion = usage.completionTokens;
    };
    const llm = await createProxyModel(
      model,
      mode,
      opts.runId,
      (phase) => notePhase(sessionId, phase, hooks, opts.signal),
      () => readSessionRequest(sessionId),
      { onUsage: isIcoderFamily(model.provider) ? noteUsage : undefined },
    );
    const baseMessages = opts.initialMessages ?? historyToModelMessages(readSessionMessages(sessionId));
    const dbClient = readSessionDbClient(sessionId);
    const outbound = opts.codeIndexBlock ? attachCodeIndexBlock(baseMessages, opts.codeIndexBlock) : baseMessages;
    // A database chat inserts and reads the user's own rows. Masking would turn every address into one placeholder.
    // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
    // let apiMessages = dbClient ? outbound : maskMessageContents(outbound);
    let apiMessages = outbound;
    let finishedWithDone = false;
    let stepLimit = maxSteps;
    let commandWaitExtra = 0;
    let planRecoveryGranted = false;
    let writeFailureRecoveryGranted = false;
    let transportRetries = 0;
    let planTruncateRetries = 0;
    let planNudgeRetries = 0;
    let emptyPlanRetries = 0;
    let agentNudgeRetries = 0;
    let reportNudgeUsed = false;
    let selfCorrections = 0;
    let pendingNudge: string | null = null;
    const queueNudge = (text: string) => {
      pendingNudge = text;
      appendLoopFeedback(sessionId, 'nudge', text, agentTurnId);
    };
    let isTrimmed = false;
    let balanceTrimNoticeShown = false;
    /** idle: may summarize; inflight: waiting for <context_tag>; failed: do not retry this run. */
    let compactionState: 'idle' | 'inflight' | 'failed' = 'idle';
    const conflictResolve = readSessionConflictResolve(sessionId);
    const explainDiff = readSessionExplainDiff(sessionId);
    const httpClient = readSessionHttpClient(sessionId);
    const automationScript = readSessionAutomationScript(sessionId);
    const fileProtocol = readSessionFileProtocol(sessionId);
    const mcpListed =
      httpClient || dbClient || conflictResolve || explainDiff
        ? []
        : await ensureMcpCatalog(fs, workspaceRootPath(fs));
    if (opts.signal.aborted) return;
    const mcpToolsOn = mcpListed.length > 0;
    const mcpSuffix = mcpCatalogText(mcpListed);
    const orchestrated = mode === 'general';
    const terminalAvailable = Boolean(workspaceRootPath(fs));
    let activeMode: ChatMode = mode;
    if (orchestrated) {
      const restored = lastSpecialistMode(baseMessages);
      if (restored && (restored !== 'terminal' || terminalAvailable)) {
        activeMode = restored;
        if (restored === 'browser') {
          if (stepLimit < 24) stepLimit = 24;
          await ensureEmbeddedBrowser(sessionId);
        }
      }
    }
    if (opts.signal.aborted) return;
    const hostEnvironment = await hostEnvironmentForPrompt(sessionId, mode, {
      conflictResolve,
      explainDiff,
      httpClient,
      dbClient,
    });
    if (opts.signal.aborted) return;
    let previousWasSwitch = false;
    let consecutiveSwitchRefusals = 0;
    const refusedModes = new Set<PublicAgentMode>();
    const system =
      buildImmutableSystemPrompt({
        provider: model.provider,
        mode,
        ru,
        conflictResolve,
        explainDiff,
        httpClient,
        dbClient,
        automationScript,
        fileProtocol,
        webTools: webToolsEnabled(),
        mcpTools: mcpToolsOn,
        terminalAvailable,
        hostEnvironment,
        terminalSecurity: model.security,
      }) +
      (readSessionReview(sessionId) ? `\n\n${REVIEW_THREAD_SYSTEM_NOTE}` : '') +
      (opts.markPlanComplete
        ? `\n\n${planExecutionOverlay(ru, fileProtocol, orchestrated, orchestrated && activeMode !== 'general')}`
        : '') +
      (!orchestrated && mcpSuffix ? `\n\n${mcpSuffix}` : '');
    const projectPaths = await scanProjectPaths(fs, get(treeStore));
    if (opts.signal.aborted) return;
    const outgoingMessages = (messages: ModelMessage[]): ModelMessage[] => {
      const specialist = orchestrated ? activeSpecialistMode(activeMode) : null;
      const withProtocol = !specialist
        ? messages
        : attachModeProtocol(
            messages,
            buildModeProtocolBlock({
              mode: specialist,
              fileProtocol,
              webTools: webToolsEnabled(),
              mcpTools: mcpToolsOn,
              mcpCatalog: mcpSuffix,
              terminalAvailable,
              ru,
              terminalSecurity: model.security,
              windowsShell: hostEnvironment?.os === 'windows',
            }),
          );
      return attachStackHints(
        withProtocol,
        buildStackHintsBlock(projectPaths, stackHintStyle(mode, activeMode, terminalAvailable)),
      );
    };
    let lastContextSnapshot = '';
    let lastUserContextSnapshot = '';
    let editStreak: EditStreak = null;
    let repetition: RepetitionState | null = null;
    let blockedCallKey = '';
    let loopRefuseCount = 0;
    let browserStepsWithoutEdit = 0;
    const inPlan = mode === 'plan';
    const appendRunUser = (messages: ModelMessage[], content: string) =>
      appendMaskedUser(messages, content, inPlan, ru, !dbClient, mcpToolsOn);
    if (inPlan && !opts.markPlanComplete) {
      beginPlanDraft(sessionId);
      draftingThisRun = true;
      planDraftSignal.set(sessionId, opts.signal);
    }

    let step = 0;
    const spent: StepKind[] = [];
    let noted = false;
    let compactedThisStep = false;
    const spend = (kind: StepKind) => {
      if (noted) return;
      noted = true;
      spent.push(kind);
    };
    const appendStepStop = (
      reason: StepStopReason,
      override?: { used: number; limit: number },
    ) => {
      const correction = reason === 'correction';
      appendMessage({
        id: createId(),
        role: 'error',
        content: formatStepStop({
          reason,
          spent,
          limit: override?.limit ?? (correction ? MAX_SELF_CORRECTIONS : stepLimit),
          ...((override ?? correction)
            ? { used: override?.used ?? MAX_SELF_CORRECTIONS }
            : {}),
          plan: mode === 'plan',
          ru,
        }),
        stepLimit: true,
        createdAt: Date.now(),
      });
    };
    /** Returns false when the self-correction budget is exhausted (stop message already appended). */
    const trySelfCorrection = (): boolean => {
      if (selfCorrections >= MAX_SELF_CORRECTIONS) {
        appendStepStop('correction');
        return false;
      }
      selfCorrections++;
      return true;
    };
    const grantCommandWaitSteps = (pending: string) => {
      if (!pending || commandWaitExtra >= COMMAND_WAIT_EXTRA_STEPS) return;
      if (step < stepLimit - 1) return;
      const add = COMMAND_WAIT_EXTRA_STEPS - commandWaitExtra;
      stepLimit += add;
      commandWaitExtra += add;
    };
    for (; step < stepLimit; step++) {
      const signal = runSignal();
      if (!signal || signal.aborted) break;
      noted = false;
      compactedThisStep = false;
      let switchedMode = false;
      stepCompletion = 0;

      if (step > 0) {
        await sleep(STEP_DELAY_MS, signal);
        selective = await gatherContext(fs, mentions, ru, sessionId);
      }

      const pendingAtStart = peekRunningAgentCommand(fs);
      grantCommandWaitSteps(pendingAtStart);

      if (step === stepLimit - 1 && !pendingNudge) {
        if (pendingAtStart) {
          queueNudge(ru ? COMMAND_RUNNING_POLL_RU : COMMAND_RUNNING_POLL_EN);
        } else {
          const finishNudge =
            mode === 'ask'
              ? ru
                ? FINISH_NUDGE_ASK_RU
                : FINISH_NUDGE_ASK_EN
              : mode === 'plan'
                ? ru
                  ? FINISH_NUDGE_PLAN_RU
                  : FINISH_NUDGE_PLAN_EN
                : ru
                  ? FINISH_NUDGE_AGENT_RU
                  : FINISH_NUDGE_AGENT_EN;
          queueNudge(finishNudge);
        }
      }

      if (!httpClient && !dbClient && !conflictResolve) {
        const promptOpts = {
          ...buildPromptOpts(
            model,
            fs,
            mode,
            selective,
            await resolveProjectRules(mentions),
            ru,
          ),
          automationScript,
        };
        if (signal.aborted) break;
        const userSnapshot = buildContextSnapshotText({
          ...promptOpts,
          includeProjectStructure: false,
        });
        if (step === 0) {
          const snapshot = buildContextSnapshotText(promptOpts);
          if (snapshot !== lastContextSnapshot) {
            apiMessages = appendRunUser(apiMessages, snapshot);
            lastContextSnapshot = snapshot;
          }
          lastUserContextSnapshot = userSnapshot;
        } else if (userSnapshot !== lastUserContextSnapshot) {
          apiMessages = appendRunUser(apiMessages, userSnapshot);
          lastUserContextSnapshot = userSnapshot;
        }
      }

      let messagesToSend = pendingNudge
        ? appendRunUser(apiMessages, pendingNudge)
        : apiMessages;
      pendingNudge = null;
      messagesToSend = outgoingMessages(messagesToSend);

      if (
        compactionState === 'idle' &&
        isCompactionThresholdReached(
          estimateInputTokens(messagesToSend, system),
          resolveContextWindow(model),
        )
      ) {
        messagesToSend = injectCompactionInstruction(messagesToSend, ru);
        compactionState = 'inflight';
      }

      publishEmptyContextPrefix(
        model,
        fs,
        mode,
        ru,
        conflictResolve,
        explainDiff,
        httpClient,
        dbClient,
        automationScript,
        fileProtocol,
        mcpToolsOn,
        orchestrated ? '' : mcpSuffix,
        terminalAvailable,
        hostEnvironment,
        model.security,
      );

      logLlmRequest({
        modelId: model.modelId,
        system,
        messages: [{ role: 'system', content: system }, ...messagesToSend],
      });

      if (signal.aborted) break;
      const initialPhase: StreamPhase = {
        phase: 'thinking',
        message: tr('chat.phase.thinking'),
      };
      notePhase(sessionId, initialPhase, hooks, signal);
      const stepStartedAt = Date.now();

      let streamError: unknown;
      const streamPainter = createStreamPainter((full) => hooks.onStreaming?.(full));
      const paintStream = (full: string, force = false) => streamPainter.paint(full, force);
      const clearStreaming = () => {
        streamPainter.cancel();
        hooks.onStreaming?.('');
      };
      const stepCtl = createStreamStep(signal);
      const result = streamText({
        model: llm,
        system,
        messages: messagesToSend,
        abortSignal: stepCtl.signal,
        ...(sdkMaxRetries(model) === 0 ? { maxRetries: 0 } : {}),
        // textStream does not surface error parts — capture here.
        onError: ({ error }) => {
          streamError = error;
        },
      });

      let fullResponse = '';
      let finishReason = '';
      let userAbortedStream = false;
      try {
        const consumed = await consumeAssistantStream({
          textStream: result.textStream,
          response: result.response,
          step: stepCtl,
          parentSignal: signal,
          onText: (full) => {
            // Final buffered answer arrived — hide phase chip.
            hooks.onPhase?.(null);
            if (opts.markPlanComplete) {
              for (const ev of parseStageEvents(full)) {
                if (ev.type === 'start_stage') applyPlanStageEvent(ev, sessionId);
              }
            }
            paintStream(full);
          },
          shouldStop: (full) => hallucinatedToolMarkupIndex(full) >= 0,
        });
        fullResponse = cutHallucinatedToolMarkup(rewriteDsmlCalls(consumed.text));
        if (fullResponse && !stepCtl.signal.aborted) paintStream(fullResponse, true);
        userAbortedStream = consumed.userAborted;
        const stoppedEarly = stepCtl.signal.aborted && !signal.aborted;
        // Do not wait on provider metadata after Stop or an early cut — finishReason may hang.
        if (!userAbortedStream && !signal.aborted && !stoppedEarly) {
          finishReason = await result.finishReason;
        }
      } catch (e) {
        streamError ??= e;
      } finally {
        streamPainter.cancel();
        stepCtl.dispose();
        hooks.onPhase?.(null);
      }

      if (!userAbortedStream && !signal.aborted && !isIcoderFamily(model.provider)) {
        try {
          const mapped = llmCallUsageFromSdk(await result.usage);
          if (mapped) noteUsage(mapped);
        } catch {
          // Provider usage is optional. A missing total must not fail the step.
        }
      }

      if (userAbortedStream || signal.aborted) {
        if (fullResponse.trim()) {
          appendMessage({
            id: createId(),
            role: 'assistant',
            content: fullResponse,
            ...(mode === 'plan' ? { planReply: true } : {}),
            durationMs: Math.max(0, Date.now() - stepStartedAt),
            ...(stepCompletion > 0 ? { completionTokens: stepCompletion } : {}),
            createdAt: Date.now(),
          });
        }
        clearStreaming();
        break;
      }

      if (streamError) {
        const abortish =
          (streamError instanceof DOMException && streamError.name === 'AbortError') ||
          (streamError instanceof Error && streamError.name === 'AbortError');
        // Idle abort may surface via onError; keep partial text and continue the step.
        if (!abortish) {
          const httpErr = toLlmHttpError(streamError);
          if (
            !httpErr &&
            isBrowserFetchFailure(streamError) &&
            transportRetries < MAX_TRANSPORT_RETRIES
          ) {
            transportRetries++;
            clearStreaming();
            step -= 1;
            continue;
          }
          if (httpErr?.code === 'context_too_large' || httpErr?.code === 'insufficient_tokens') {
            const trimmed = trimRejectedContext(httpErr, messagesToSend, system, isTrimmed);
            if (trimmed) {
              apiMessages = stripStackHints(stripModeProtocol(trimmed));
              isTrimmed = true;
              if (httpErr.code === 'insufficient_tokens' && !balanceTrimNoticeShown) {
                balanceTrimNoticeShown = true;
                appendMessage({
                  id: createId(),
                  role: 'assistant',
                  content: ru
                    ? 'Контекст автоматически уменьшен под ваш баланс'
                    : 'Context was automatically reduced to fit your balance',
                  createdAt: Date.now(),
                });
              }
              step -= 1;
              continue;
            }
            appendChatError(sessionId, httpErr, model.provider);
            break;
          }
          throw streamError;
        }
      }

      // A deterministic proxy stream has no client-side time limit. Only a
      // completed response with no model content is retryable here.
      const isTransportFailure = !fullResponse.trim();

      if (isTransportFailure) {
        clearStreaming();
        if (transportRetries < MAX_TRANSPORT_RETRIES) {
          transportRetries++;
          queueNudge(ru ? EMPTY_RESPONSE_NUDGE_RU : EMPTY_RESPONSE_NUDGE_EN);
          spend('empty');
          continue;
        }
        appendChatError(
          sessionId,
          new LlmHttpError(
            502,
            'Bad Gateway',
            ru
              ? 'Модель не вернула итоговый ответ. Попробуйте повторить запрос.'
              : 'The model did not return a final answer. Please try again.',
          ),
          model.provider,
        );
        break;
      }

      transportRetries = 0;
      isTrimmed = false;

      if (compactionState === 'inflight') {
        const extracted = extractContextTag(fullResponse);
        if (extracted) {
          compactedThisStep = true;
          const summary = appendBrowserChainToSummary(extracted.summary, apiMessages, ru);
          fullResponse = replaceContextTag(fullResponse, summary);
          apiMessages = compactModelMessages(apiMessages, summary);
          const contextWindow = resolveContextWindow(model);
          compactionState = isCompactionThresholdReached(
            estimateInputTokens(apiMessages, system),
            contextWindow,
          )
            ? 'failed'
            : 'idle';
        } else {
          compactionState = 'failed';
        }
      }

      if (mode === 'ask') {
        if (finishReason === 'length') {
          clearStreaming();
          appendChatError(
            sessionId,
            new LlmHttpError(
              502,
              'Model output truncated',
              ru
                ? 'Ответ модели достиг настроенного лимита токенов и был обрезан. Увеличьте max_completion_tokens для маршрута модели.'
                : 'The model response reached its configured token limit and was truncated. Increase max_completion_tokens for this model route.',
            ),
            model.provider,
          );
          break;
        }
        const parsedAsk = parseXmlActions(fullResponse, {
          fileProtocol,
          automationScript: !!automationScript,
        });
        const hasRead = parsedAsk.actions.some(
          (a) =>
            a.type === 'read_file' ||
            a.type === 'web_search' ||
            a.type === 'fetch_page_text' ||
            a.type === 'use_mcp_tool',
        );
        appendMessage({
          id: createId(),
          role: 'assistant',
          content: fullResponse,
          ...(hasRead ? {} : { final: true }),
          durationMs: Math.max(0, Date.now() - stepStartedAt),
          ...(stepCompletion > 0 ? { completionTokens: stepCompletion } : {}),
          createdAt: Date.now(),
        });
        clearStreaming();
        if (!hasRead) {
          finishedWithDone = true;
          break;
        }

        apiMessages = [...apiMessages, { role: 'assistant', content: fullResponse }];
        const askFeedback: string[] = [];
        if (parsedAsk.parseErrors.length) {
          askFeedback.push(...appendToolFeedback(sessionId, parsedAsk.parseErrors, agentTurnId));
        }
        const askResults = await executeXmlActions(parsedAsk.actions, {
          fs,
          mode,
          onFsChanged: async () => {},
          confirmDangerous: hooks.confirmDangerous,
          sessionId,
          fileProtocol,
          automationScript,
          signal: runSignal(),
          agentTurnId,
          security: model.security,
          onToolStatus: (line) => publishRun(sessionId, { toolLine: line }, signal),
        });
        askFeedback.push(...appendToolFeedback(sessionId, askResults, agentTurnId));
        if (runSignal()?.aborted) {
          if (askFeedback.length) {
            apiMessages = appendRunUser(apiMessages, askFeedback.join('\n\n---\n\n'));
          }
          break;
        }
        if (askFeedback.length) {
          apiMessages = appendRunUser(apiMessages, askFeedback.join('\n\n---\n\n'));
        }
        noteToolPaths(projectPaths, askResults);
        spend(
          classifyModelStep({
            results: askResults,
            parseErrors: parsedAsk.parseErrors.length > 0,
            compacted: compactedThisStep,
          }),
        );
        continue;
      }

      // Terminal: text after the first run_command is invented output. Drop it before history and chat.
      if (activeMode === 'terminal') fullResponse = truncateAfterRunCommand(fullResponse);
      const parsed = parseXmlActions(fullResponse, {
        conflictResolve,
        httpClient: !!httpClient,
        dbClient: !!dbClient,
        automationScript: !!automationScript,
        fileProtocol,
      });
      const draftingPlan = mode === 'plan' && !opts.markPlanComplete;
      if (
        draftingPlan &&
        (isSearchRefusalDraft(fullResponse) || isSearchRefusalDraft(extractPlanMarkdown(fullResponse)))
      ) {
        finishedWithDone = true;
        break;
      }
      const stepPlanMd = mode === 'plan' ? extractPlanMarkdown(fullResponse) : '';
      const combinedPlanMd = joinPlanMarkdown(accumulatedPlanMarkdown, stepPlanMd);
      const prematureEmptyPlan = isPrematureEmptyPlan({
        drafting: draftingPlan,
        done: parsed.done,
        finishReason,
        planMarkdown: combinedPlanMd,
        assistantReply: fullResponse,
        retries: emptyPlanRetries,
      });
      const exhaustedEmptyPlan =
        draftingPlan &&
        parsed.done &&
        finishReason !== 'length' &&
        !hasPlanTasks(combinedPlanMd) &&
        !prematureEmptyPlan &&
        isPlanReplyEmpty(combinedPlanMd || fullResponse);
      const mayNeedCompletionReport =
        (activeMode === 'agent' || activeMode === 'browser') &&
        parsed.done &&
        finishReason !== 'length' &&
        !reportNudgeUsed &&
        parsed.actions.some((a) => isWriteAction(a)) &&
        !hasPlainTextReport(fullResponse);

      const pendingAfterReply = peekRunningAgentCommand(fs);
      appendMessage({
        id: createId(),
        role: 'assistant',
        content: fullResponse,
        final:
          parsed.done &&
          !parsed.actions.length &&
          !prematureEmptyPlan &&
          !exhaustedEmptyPlan &&
          !mayNeedCompletionReport &&
          !pendingAfterReply
            ? true
            : undefined,
        ...(mode === 'plan' ? { planReply: true } : {}),
        durationMs: Math.max(0, Date.now() - stepStartedAt),
        ...(stepCompletion > 0 ? { completionTokens: stepCompletion } : {}),
        createdAt: Date.now(),
      });
      clearStreaming();

      apiMessages = [...apiMessages, { role: 'assistant', content: fullResponse }];

      if (mode === 'plan') {
        lastPlanAssistantReply = fullResponse;
        if (stepPlanMd) accumulatedPlanMarkdown = combinedPlanMd;
      }

      const feedbackParts: string[] = [];
      let actionResults: { toolName: string; path?: string; content: string }[] = [];
      let switchModeError = false;
      let stopForLock = false;

      if (finishReason === 'length') {
        pushLoopFeedback(sessionId, feedbackParts, ru ? LENGTH_NUDGE_RU : LENGTH_NUDGE_EN, agentTurnId);
      }

      if (parsed.parseErrors.length) {
        feedbackParts.push(...appendToolFeedback(sessionId, parsed.parseErrors, agentTurnId));
      }

      if (parsed.actions.length) {
        const writeBlocked =
          mode === 'plan' && parsed.actions.some((a) => isWriteAction(a));
        if (writeBlocked) {
          const correction = ru ? PLAN_WRITE_BLOCKED_RU : PLAN_WRITE_BLOCKED_EN;
          appendMessage({
            id: createId(),
            role: 'error',
            content: correction,
            createdAt: Date.now(),
          });
          break;
        }

        const attemptCalls = actionCallParts(parsed.actions, peekRunningAgentCommand(fs));
        const attemptKey = toolCallKey(attemptCalls);
        let loopRefused = false;
        if (blockedCallKey && attemptKey === blockedCallKey) {
          loopRefuseCount += 1;
          actionResults = refuseBlockedLoopCalls(attemptCalls, ru);
          loopRefused = true;
        } else if (blockedCallKey) {
          blockedCallKey = '';
          loopRefuseCount = 0;
        }

        const editedModes = new Set<'terminal' | 'browser'>();
        const execActions = async (batch: XmlAction[], execMode: ChatMode) => {
          if (!batch.length) return;
          const part = await executeXmlActions(batch, {
            fs,
            mode: execMode,
            // A terminal command may have changed the tree on disk; re-read it. A failed refresh must not fail the command.
            onFsChanged: async () => {
              try {
                await refreshTree();
              } catch (error) {
                console.warn('[agent] tree refresh skipped', error);
              }
            },
            confirmDangerous: hooks.confirmDangerous,
            sessionId,
            conflictResolve,
            httpClient,
            dbClient: dbClient
              ? { connectionId: dbClient.connectionId, name: dbClient.name, database: dbClient.database }
              : null,
            automationScript,
            fileProtocol,
            signal: runSignal(),
            agentTurnId,
            security: model.security,
            onToolStatus: (line) => publishRun(sessionId, { toolLine: line }, opts.signal),
            beforeExplore:
              mode === 'plan'
                ? async (action) => {
                    const line = activityStatusLine(action.type, actionPathLabel(action));
                    if (line) publishRun(sessionId, { toolLine: line }, opts.signal);
                    const toolSignal = runSignal();
                    if (!toolSignal || toolSignal.aborted) {
                      throw new DOMException('Aborted', 'AbortError');
                    }
                    await sleep(PLAN_EXPLORE_DELAY_MS, toolSignal);
                  }
                : undefined,
          });
          actionResults.push(...part);
          if (orchestrated) previousWasSwitch = false;
          if (
            (execMode === 'terminal' || execMode === 'browser') &&
            part.some((result) => TERMINAL_EDIT_TOOLS.has(result.toolName))
          ) {
            editedModes.add(execMode);
          }
        };

        const hasSwitch = orchestrated && parsed.actions.some((action) => action.type === 'switch_mode');
        if (loopRefused) {
          // The blocked call stays unexecuted; the refuse result goes back to the model.
        } else if (hasSwitch) {
          let batch: XmlAction[] = [];
          const flush = () => execActions(batch.splice(0), activeMode);
          for (const action of parsed.actions) {
            if (runSignal()?.aborted) break;
            if (action.type !== 'switch_mode') {
              batch.push(action);
              continue;
            }
            await flush();
            const decision = resolveModeSwitch({
              target: action.mode,
              previousWasSwitch,
              refused: refusedModes,
              terminalAvailable,
            });
            if (!decision.ok) {
              if (decision.refuse) refusedModes.add(decision.refuse);
              pushLoopFeedback(sessionId, feedbackParts, decision.error, agentTurnId);
              switchModeError = true;
              break;
            }
            const sameMode = activeMode === decision.mode;
            activeMode = decision.mode;
            switchedMode = true;
            if (decision.mode === 'browser' && stepLimit < 24) stepLimit = 24;
            if (!sameMode && decision.mode === 'browser') await ensureEmbeddedBrowser(sessionId);
            if (decision.mode === 'terminal' && opts.ensureWriteLock) {
              const locked = await opts.ensureWriteLock();
              if (!locked) {
                stopForLock = true;
                break;
              }
            }
            if (!sameMode) apiMessages = [...apiMessages, { role: 'user', content: decision.ack }];
            previousWasSwitch = true;
          }
          if (!switchModeError && !stopForLock && !runSignal()?.aborted) await flush();
        } else {
          await execActions(parsed.actions, activeMode);
        }
        if (stopForLock) break;
        if (!loopRefused) {
          noteToolPaths(projectPaths, actionResults);
          publishRun(sessionId, { toolLine: null }, opts.signal);
          if (actionResults.some((result) => TREE_CHANGING_TOOLS.has(result.toolName))) {
            wroteFiles = true;
          }
          const searchOnly =
            actionResults.length > 0 &&
            actionResults.every((result) => result.toolName === 'search_code');
          if (!searchOnly) {
            const synced = advanceEditStreak(editStreak, actionResults);
            editStreak = synced.streak;
            for (const index of synced.fullViewIndexes) {
              const result = actionResults[index];
              if (!result?.path) continue;
              try {
                const body = await fs.readFile(result.path);
                result.content = formatStateSyncAck(result.path, body);
              } catch {
                // Keep the diff ACK when the file cannot be reread.
              }
            }
          }
        } else {
          publishRun(sessionId, { toolLine: null }, opts.signal);
        }

        if (loopRefused) {
          for (const result of actionResults) {
            appendLoopFeedback(sessionId, 'loop_refuse', result.content, agentTurnId, result.path);
            feedbackParts.push(result.content);
          }
        } else {
          feedbackParts.push(...appendToolFeedback(sessionId, actionResults, agentTurnId));
        }
        if (runSignal()?.aborted) break;
        if (loopRefused) {
          if (loopRefuseAction(loopRefuseCount) === 'stop') {
            spend(
              classifyModelStep({
                results: actionResults,
                parseErrors: parsed.parseErrors.length > 0,
                compacted: compactedThisStep,
                switched: switchedMode,
              }),
            );
            appendStepStop('loop', { used: loopRefuseCount, limit: LOOP_REFUSE_STOP_AT });
            break;
          }
        } else {
          for (const editMode of editedModes) {
            pushLoopFeedback(
              sessionId,
              feedbackParts,
              changedFilesLine(terminalChangedFiles(sessionId), ru, editMode),
              agentTurnId,
            );
          }

          if (
            inPlan &&
            actionResults.some(
              (a) =>
                a.toolName === 'read_file' ||
                a.toolName === 'list_directory' ||
                a.toolName === 'search_code',
            )
          ) {
            pushLoopFeedback(sessionId, feedbackParts, planContinueLine(ru, mcpToolsOn), agentTurnId);
          }

          repetition = advanceRepetition(repetition, toolStepFingerprint(actionResults));
          if (isBrowserOnlyResults(actionResults)) browserStepsWithoutEdit += 1;
          else if (actionResults.length) browserStepsWithoutEdit = 0;
          const repeated = repetition ? repetitionAction(repetition.streak) : 'ok';
          if (repeated === 'stop' || browserStepsWithoutEdit >= MAX_BROWSER_STEPS_WITHOUT_EDIT) {
            spend(
              classifyModelStep({
                results: actionResults,
                parseErrors: parsed.parseErrors.length > 0,
                compacted: compactedThisStep,
                switched: switchedMode,
              }),
            );
            appendStepStop(
              'loop',
              repeated === 'stop'
                ? { used: repetition?.streak ?? IDENTICAL_STEP_STOP_AT, limit: IDENTICAL_STEP_STOP_AT }
                : { used: browserStepsWithoutEdit, limit: MAX_BROWSER_STEPS_WITHOUT_EDIT },
            );
            break;
          }
          if (repeated === 'warn') {
            pushLoopFeedback(
              sessionId,
              feedbackParts,
              ru ? LOOP_WARN_RU : LOOP_WARN_EN,
              agentTurnId,
              'loop_warn',
            );
          }
          if (repeated === 'break') {
            pushLoopFeedback(
              sessionId,
              feedbackParts,
              formatLoopBreakWarning(actionResults, ru),
              agentTurnId,
              'loop_warn',
            );
            blockedCallKey = toolCallKey(actionResults);
            loopRefuseCount = 0;
          }
        }
      } else {
        editStreak = null;
        // A rejected `<done />` while the same command is still running is not a new action.
        if (!peekRunningAgentCommand(fs)) {
          repetition = advanceRepetition(repetition, '');
          blockedCallKey = '';
          loopRefuseCount = 0;
        }
      }

      if (opts.markPlanComplete) {
        syncPlanProgress(sessionId, parsed.stages, [...parsed.parseErrors, ...actionResults]);
      }

      if (
        mode !== 'general' &&
        (activeMode === 'agent' || activeMode === 'browser') &&
        !parsed.done &&
        finishReason !== 'length' &&
        !parsed.parseErrors.length &&
        isSuccessfulWriteOnlyStep(parsed.actions, actionResults)
      ) {
        pushLoopFeedback(
          sessionId,
          feedbackParts,
          ru ? WRITE_FINISH_NUDGE_RU : WRITE_FINISH_NUDGE_EN,
          agentTurnId,
        );
      }

      const noteModelStep = () =>
        spend(
          classifyModelStep({
            results: actionResults,
            parseErrors: parsed.parseErrors.length > 0,
            compacted: compactedThisStep,
            switched: switchedMode,
          }),
        );

      // `<done />` with action tags is not a finish: results go back to the model first.
      if (parsed.done && finishReason !== 'length' && !parsed.actions.length) {
        if (pendingAfterReply) {
          grantCommandWaitSteps(pendingAfterReply);
          if (feedbackParts.length) {
            apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
          }
          queueNudge(ru ? COMMAND_RUNNING_DONE_RU : COMMAND_RUNNING_DONE_EN);
          noteModelStep();
          continue;
        }
        if (draftingPlan && !hasPlanTasks(combinedPlanMd)) {
          if (prematureEmptyPlan) {
            emptyPlanRetries++;
            if (step + 1 >= stepLimit) stepLimit += 1;
            if (feedbackParts.length) {
              apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
            }
            queueNudge(ru ? NO_PLAN_NUDGE_RU : NO_PLAN_NUDGE_EN);
            noteModelStep();
            continue;
          }
          if (exhaustedEmptyPlan) {
            noteModelStep();
            appendStepStop('nudge');
            break;
          }
        }

        const finalPlanMd = accumulatedPlanMarkdown || fullResponse;
        sawExplicitPlan = true;
        explicitPlan = finalPlanMd;
        if (opts.markPlanComplete) {
          const missing = await missingPlanCreatePaths(fs, sessionId);
          if (missing.length) {
            if (!planRecoveryGranted) {
              stepLimit += PLAN_RECOVERY_EXTRA_STEPS;
              planRecoveryGranted = true;
            }
            const prefix = ru ? PLAN_CREATE_MISSING_RU : PLAN_CREATE_MISSING_EN;
            const finish = ru ? PLAN_CREATE_MISSING_FINISH_RU : PLAN_CREATE_MISSING_FINISH_EN;
            const msg = prefix + missing.map((p) => `\`${p}\``).join(', ') + finish;
            feedbackParts.push(
              ...appendToolFeedback(sessionId, [{ toolName: 'plan_create_missing', content: msg }], agentTurnId),
            );
            if (feedbackParts.length) {
              apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
            }
            noteModelStep();
            continue;
          }
        }

        const writeFailures = [...parsed.parseErrors, ...actionResults].filter(isWriteFailure);
        if (writeFailures.length && !writeFailureRecoveryGranted) {
          stepLimit += PLAN_RECOVERY_EXTRA_STEPS;
          writeFailureRecoveryGranted = true;
          const paths = writeFailurePaths(writeFailures);
          const prefix = ru ? WRITE_FAIL_RECOVERY_RU : WRITE_FAIL_RECOVERY_EN;
          const finish = ru ? WRITE_FAIL_RECOVERY_FINISH_RU : WRITE_FAIL_RECOVERY_FINISH_EN;
          const list = paths.length
            ? paths.map((p) => `\`${p}\``).join(', ')
            : writeFailures.map((f) => f.toolName).join(', ');
          const msg = prefix + list + finish;
          feedbackParts.push(
            ...appendToolFeedback(sessionId, [{ toolName: 'write_fail_recovery', content: msg }], agentTurnId),
          );
          if (feedbackParts.length) {
            apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
          }
          noteModelStep();
          continue;
        }

        if (
          mayNeedCompletionReport &&
          actionResults.some((r) => isWriteSuccess(r)) &&
          !writeFailures.length
        ) {
          reportNudgeUsed = true;
          if (step + 1 >= stepLimit) stepLimit += 1;
          queueNudge(ru ? REPORT_NUDGE_RU : REPORT_NUDGE_EN);
          if (feedbackParts.length) {
            apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
          }
          noteModelStep();
          continue;
        }

        if (opts.markPlanComplete && !writeFailures.length) {
          completeAllPlanTasks(sessionId);
        }
        if (feedbackParts.length) {
          apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
        }
        finishedWithDone = true;
        break;
      }

      if (feedbackParts.length) {
        apiMessages = appendRunUser(apiMessages, feedbackParts.join('\n\n---\n\n'));
        noteModelStep();
        if (switchModeError) {
          consecutiveSwitchRefusals++;
          if (consecutiveSwitchRefusals >= MAX_CONSECUTIVE_SWITCH_REFUSALS) {
            appendMessage({
              id: createId(),
              role: 'error',
              content: formatStepStop({
                reason: 'correction',
                spent,
                limit: MAX_CONSECUTIVE_SWITCH_REFUSALS,
                used: consecutiveSwitchRefusals,
                plan: mode === 'plan',
                ru,
              }),
              stepLimit: true,
              createdAt: Date.now(),
            });
            break;
          }
        } else {
          consecutiveSwitchRefusals = 0;
        }
        if (
          isSelfCorrectionStep({
            parseErrors: parsed.parseErrors.length > 0,
            switchModeError,
            results: actionResults,
          }) &&
          !trySelfCorrection()
        ) {
          break;
        }
        continue;
      }

      if (!parsed.actions.length && !parsed.parseErrors.length) {
        if (mode === 'plan') {
          const planTasks = parsePlanTasks(extractPlanMarkdown(fullResponse));
          if (planTasks.length > 0) {
            if (planTruncateRetries < MAX_PLAN_TRUNCATE_RETRIES) {
              planTruncateRetries++;
              queueNudge(ru ? PLAN_CONTINUE_NUDGE_RU : PLAN_CONTINUE_NUDGE_EN);
              noteModelStep();
              continue;
            }
            const finalPlanMd = accumulatedPlanMarkdown || fullResponse;
            sawExplicitPlan = true;
            explicitPlan = finalPlanMd;
            finishedWithDone = true;
            break;
          }

          if (planNudgeRetries < MAX_PLAN_NUDGE_RETRIES) {
            planNudgeRetries++;
            queueNudge(ru ? NUDGE_PLAN_RU : NUDGE_PLAN_EN);
            noteModelStep();
            continue;
          }
          noteModelStep();
          appendStepStop('nudge');
          break;
        } else {
          if (agentNudgeRetries < nudgeLimit) {
            agentNudgeRetries++;
            queueNudge(
              activeMode === 'terminal'
                ? ru
                  ? NUDGE_TERMINAL_RU
                  : NUDGE_TERMINAL_EN
                : ru
                  ? NUDGE_RU
                  : NUDGE_EN,
            );
            noteModelStep();
            continue;
          }
          noteModelStep();
          appendStepStop('nudge');
          break;
        }
      }

      if (!noted) noteModelStep();
    }

    const stepLimitReached = step >= stepLimit && !finishedWithDone;
    if (stepLimitReached && !runSignal()?.aborted) {
      appendStepStop('budget');
    }
  } catch (e) {
    if (opts.signal.aborted || isAbortError(e)) {
      /* stopped */
      return;
    }
    appendRunError(sessionId, e, ru, model.provider);
  } finally {
    if (opts.signal.aborted) {
      await closeRunningAgentCommand(sessionId, fs, agentTurnId);
    }
    if (wroteFiles) void refreshTreeAfterRun();
    if (draftingThisRun && planDraftSignal.get(sessionId) === opts.signal) {
      planDraftSignal.delete(sessionId);
      finishPlanDraft(
        sessionId,
        sawExplicitPlan
          ? explicitPlan
          : accumulatedPlanMarkdown.trim()
            ? accumulatedPlanMarkdown
            : lastPlanAssistantReply.trim()
              ? lastPlanAssistantReply
              : null,
        lastPlanAssistantReply,
      );
    }
    notePhase(sessionId, null, hooks, opts.signal);
  }
}

bindActiveSessionListener((id) => syncVisibleRun(id));
bindStopSessionRun((id) => stopSession(id));
