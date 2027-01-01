/** Same preflight formula as backend/internal/limits/estimate.go. */

export const JSON_OVERHEAD_TOKENS_PER_MESSAGE = 12;

/** Same ceiling as backend limits.MaxInputTokensPerRequest. */
export const MAX_INPUT_TOKENS_PER_REQUEST = 300_000;

export type EstimableMessage = {
  content?: unknown;
};

function runeCount(text: string): number {
  return Array.from(text).length;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (!part || typeof part !== 'object' || !('text' in part)) continue;
    const text = (part as { text?: unknown }).text;
    if (typeof text === 'string') out += text;
  }
  return out;
}

/** Worst-case input tokens: content runes / 2, plus 12 per message. System counts as one message. */
export function estimateInputTokens(messages: EstimableMessage[], system = ''): number {
  let text = '';
  let count = messages.length;
  for (const message of messages) {
    text += contentToText(message.content);
  }
  if (system) {
    text += system;
    count += 1;
  }
  const runes = runeCount(text);
  const textTokens = runes > 0 ? Math.ceil(runes / 2) : 0;
  return textTokens + JSON_OVERHEAD_TOKENS_PER_MESSAGE * count;
}

/**
 * Balance preflight matching backend limits.BillableInputTokens.
 * A cold session pays the full estimate. A warm session discounts half of the
 * empty-context prefix. The prefix is clamped to the estimate.
 */
export function billableInputTokens(
  inputEst: number,
  cachedPrefix: number,
  sessionWarm: boolean,
): number {
  if (!Number.isFinite(inputEst) || inputEst < 0) inputEst = 0;
  inputEst = Math.floor(inputEst);
  if (!sessionWarm || !Number.isFinite(cachedPrefix) || cachedPrefix <= 0) return inputEst;
  const prefix = Math.min(Math.floor(cachedPrefix), inputEst);
  return inputEst - Math.floor(prefix / 2);
}

/**
 * Max input estimate that still passes the balance preflight and leaves room
 * for a completion. Preflight rejects inputEst >= balance.
 */
export function inputTokenBudget(currentBalance: number): number {
  if (!Number.isFinite(currentBalance) || currentBalance <= 1) return 0;
  const reserve = Math.min(512, Math.floor(currentBalance / 5));
  const budget = Math.max(1, currentBalance - reserve);
  return Math.min(budget, currentBalance - 1);
}

/**
 * Drop the oldest messages until the estimate is <= maxTokens.
 * The system prompt and the last message are always kept.
 * Returns null when the request already fits or the last message still does not.
 */
export function trimModelMessagesOldest<T extends EstimableMessage>(
  messages: T[],
  system: string,
  maxTokens: number,
  estimate: (messages: T[], system: string) => number = estimateInputTokens,
): T[] | null {
  if (maxTokens < 1 || messages.length === 0) return null;
  if (estimate(messages, system) <= maxTokens) return null;
  const next = messages.slice();
  while (next.length > 1 && estimate(next, system) > maxTokens) {
    next.shift();
  }
  if (estimate(next, system) > maxTokens) return null;
  return next;
}

/** True when the trimmed estimate is at least 15% smaller than the rejected request. */
export function contextTrimShrinksEnough(before: number, after: number): boolean {
  if (before <= 0) return false;
  return after * 100 <= before * 85;
}

/** Start compaction once the estimate reaches this share of the model window. */
export const CONTEXT_COMPACTION_RATIO = 0.85;

/**
 * Absolute preflight-token ceiling for a proactive summary.
 * 85% of a 256k window is far too late: a long agent run should summarize
 * before the tool history dominates the next request.
 */
export const COMPACTION_MAX_THRESHOLD_TOKENS = 32_000;

/** Recent dialogue kept after a summary so the next step stays continuous. */
export const COMPACTION_RECENT_MESSAGES = 4;

/** Marks the synthetic user message that asks the model to summarize. */
export const COMPACTION_INSTRUCTION_MARKER = '<context_compaction_request>';

function contextTagPattern(): RegExp {
  return /<context_tag>([\s\S]*?)<\/context_tag>/gi;
}

/**
 * Token estimate at which a proactive summary should run.
 * 85% of the model window, never above COMPACTION_MAX_THRESHOLD_TOKENS,
 * and never within 25k of the hard request ceiling.
 */
export function compactionTokenThreshold(contextWindow: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return 0;
  const ratio = Math.floor(contextWindow * CONTEXT_COMPACTION_RATIO);
  const hard = MAX_INPUT_TOKENS_PER_REQUEST - 25_000;
  return Math.min(ratio, hard, COMPACTION_MAX_THRESHOLD_TOKENS);
}

/** True when the next request should ask the model to summarize history. */
export function isCompactionThresholdReached(
  estimatedTokens: number,
  contextWindow: number,
): boolean {
  if (!Number.isFinite(estimatedTokens) || estimatedTokens <= 0) return false;
  const threshold = compactionTokenThreshold(contextWindow);
  if (threshold <= 0) return false;
  return estimatedTokens >= threshold;
}

/** User message inserted before the latest user turn when the window is nearly full. */
export function buildCompactionInstructionPrompt(ru: boolean): string {
  if (ru) {
    return `${COMPACTION_INSTRUCTION_MARKER}
Контекст диалога близок к лимиту окна. Перед ответом на задачу пользователя кратко суммаризируй историю общения так, чтобы по этой выжимке можно было продолжить работу.
Включи: цель пользователя, принятые решения, затронутые файлы и пути, текущий статус и незавершённые шаги. Если шла проверка во встроенном браузере, сохрани последние успешные browser_navigate, browser_snapshot, browser_type, browser_click и текущие значения полей; пароль не записывай, только filled или empty.
Помести только выжимку в тег <context_tag>...</context_tag> в начале ответа.
Сразу после тега ответь на задачу пользователя обычным протоколом этого режима. Не повторяй выжимку в тексте ответа.`;
  }
  return `${COMPACTION_INSTRUCTION_MARKER}
The dialogue is close to the context window. Before answering the user's task, briefly summarize the conversation so the summary can replace the older history.
Include: the user's goal, decisions already made, files and paths involved, current status, and unfinished steps. If the embedded browser was in use, keep the latest successful browser_navigate, browser_snapshot, browser_type, browser_click, and current field values; never write a password, only filled or empty.
Put only that summary in a <context_tag>...</context_tag> at the start of your reply.
Immediately after the tag, answer the user's task with this mode's normal protocol. Do not repeat the summary in the reply text.`;
}

export function formatContextTag(summary: string): string {
  return `<context_tag>\n${summary.trim()}\n</context_tag>`;
}

/** Replace the stored summary so later turns keep client-side facts such as the browser chain. */
export function replaceContextTag(content: string, summary: string): string {
  if (!extractContextTag(content)) return content;
  return content.replace(contextTagPattern(), formatContextTag(summary));
}

/** Pull the latest <context_tag> out of a model reply. Null when the tag is missing or empty. */
export function extractContextTag(
  content: string,
): { summary: string; cleanContent: string } | null {
  if (!content) return null;
  let summary = '';
  let found = false;
  for (const match of content.matchAll(contextTagPattern())) {
    const text = match[1]?.trim() ?? '';
    if (!text) continue;
    summary = text;
    found = true;
  }
  if (!found) return null;
  const cleanContent = content.replace(contextTagPattern(), '').trim();
  return { summary, cleanContent };
}

export function isCompactionInstructionMessage(message: EstimableMessage & { role?: string }): boolean {
  return contentToText(message.content).includes(COMPACTION_INSTRUCTION_MARKER);
}

/**
 * Insert the summarization request immediately before the latest user message.
 * The instruction itself is not a user task, so a second insert skips it.
 */
export function injectCompactionInstruction<T extends EstimableMessage & { role: string }>(
  messages: T[],
  ru: boolean,
): T[] {
  const instruction = {
    role: 'user',
    content: buildCompactionInstructionPrompt(ru),
  } as T;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    if (isCompactionInstructionMessage(messages[i])) continue;
    return [...messages.slice(0, i), instruction, ...messages.slice(i)];
  }
  return [...messages, instruction];
}

/**
 * Replace older history with the summary plus the latest few messages.
 * The compaction instruction is dropped; it already did its job.
 */
export function compactModelMessages<T extends EstimableMessage & { role: string }>(
  messages: T[],
  summary: string,
): T[] {
  const summaryMessage = {
    role: 'user',
    content: formatContextTag(summary),
  } as T;
  const tail = messages
    .filter((message) => !isCompactionInstructionMessage(message))
    .slice(-COMPACTION_RECENT_MESSAGES);
  return [summaryMessage, ...tail];
}
