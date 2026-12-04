import { describe, expect, it } from 'vitest';
import { llmCallUsageFromSdk } from './usage';

describe('llmCallUsageFromSdk', () => {
  it('maps prompt, completion, cache and reasoning', () => {
    expect(
      llmCallUsageFromSdk({
        inputTokens: 1000,
        outputTokens: 40,
        inputTokenDetails: { cacheReadTokens: 100 },
        outputTokenDetails: { reasoningTokens: 8 },
      }),
    ).toEqual({
      promptTokens: 1000,
      completionTokens: 40,
      precachedTokens: 100,
      reasoningTokens: 8,
    });
  });

  it('returns null when the provider reported no tokens', () => {
    expect(llmCallUsageFromSdk({ inputTokens: 0, outputTokens: 0 })).toBeNull();
    expect(llmCallUsageFromSdk(undefined)).toBeNull();
  });
});