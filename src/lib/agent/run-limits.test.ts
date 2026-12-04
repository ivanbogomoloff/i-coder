import { describe, expect, it } from 'vitest';
import { createIcoderLiteBuiltinModel, type LlmModel } from '../types';
import { agentStepLimitFor, nudgeLimitFor } from './run-limits';

function custom(partial: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'custom',
    name: 'Custom',
    provider: 'openai',
    baseURL: 'https://api.openai.com/v1',
    modelId: 'gpt-4o',
    apiKey: 'k',
    proxyUrl: '',
    ...partial,
  };
}

describe('run limits', () => {
  it('keeps built-in models on the hardcoded budgets', () => {
    const model = createIcoderLiteBuiltinModel();
    model.agentStepLimit = 40;
    model.nudgeLimit = 9;
    expect(agentStepLimitFor(model)).toBe(50);
    expect(nudgeLimitFor(model)).toBe(2);
  });

  it('reads a custom model and falls back when the value is missing', () => {
    expect(agentStepLimitFor(custom())).toBe(12);
    expect(nudgeLimitFor(custom())).toBe(2);
    expect(agentStepLimitFor(custom({ agentStepLimit: 30 }))).toBe(30);
    expect(nudgeLimitFor(custom({ nudgeLimit: 0 }))).toBe(0);
    expect(agentStepLimitFor(custom({ agentStepLimit: 500 }))).toBe(100);
  });
});
