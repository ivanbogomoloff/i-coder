import type { LlmCallUsage } from '../types';

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Map an AI SDK usage object onto the chat ledger. No `billableTokens`: BYOK is not an i-coder debit. */
export function llmCallUsageFromSdk(raw: unknown): LlmCallUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const usage = raw as {
    inputTokens?: unknown;
    outputTokens?: unknown;
    inputTokenDetails?: { cacheReadTokens?: unknown };
    outputTokenDetails?: { reasoningTokens?: unknown };
  };
  const promptTokens = nonNegative(usage.inputTokens);
  const completionTokens = nonNegative(usage.outputTokens);
  if (promptTokens <= 0 && completionTokens <= 0) return null;
  return {
    promptTokens,
    completionTokens,
    precachedTokens: nonNegative(usage.inputTokenDetails?.cacheReadTokens),
    reasoningTokens: nonNegative(usage.outputTokenDetails?.reasoningTokens),
  };
}
