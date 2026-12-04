import { describe, expect, it } from 'vitest';
import type { LlmModel } from '../types';
import {
  fetchWithModelRatePolicy,
  isRetryableHttpStatus,
  modelRatePolicy,
  noteModelRequest,
  paceDelayMs,
  resetModelRateClock,
  retryDelayMs,
  sdkMaxRetries,
} from './rate-policy';

function model(partial: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'm1',
    name: 'GPT',
    provider: 'openai',
    baseURL: 'https://api.openai.com/v1',
    modelId: 'gpt-4o',
    apiKey: '',
    proxyUrl: '',
    ...partial,
  };
}

describe('model rate policy', () => {
  it('clamps pauses and leaves zeros off', () => {
    expect(modelRatePolicy(model())).toEqual({
      requestPauseSeconds: 0,
      retryAttempts: 0,
      retryBackoffSeconds: 0,
    });
    expect(
      modelRatePolicy(model({ requestPauseSeconds: 5.9, retryAttempts: 99, retryBackoffSeconds: -1 })),
    ).toEqual({
      requestPauseSeconds: 5,
      retryAttempts: 10,
      retryBackoffSeconds: 0,
    });
    expect(retryDelayMs({ requestPauseSeconds: 5, retryAttempts: 2, retryBackoffSeconds: 10 }, 1)).toBe(15000);
    expect(retryDelayMs({ requestPauseSeconds: 5, retryAttempts: 2, retryBackoffSeconds: 10 }, 2)).toBe(25000);
    expect(sdkMaxRetries(model({ retryAttempts: 2 }))).toBe(0);
    expect(sdkMaxRetries(model())).toBeUndefined();
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(500)).toBe(true);
    expect(isRetryableHttpStatus(403)).toBe(false);
  });

  it('waits out the pause and retries 429 on the same model', async () => {
    resetModelRateClock();
    noteModelRequest('m1', 1_000);
    expect(paceDelayMs('m1', 5, 1_000)).toBe(5000);
    expect(paceDelayMs('m1', 0, 1_000)).toBe(0);

    let calls = 0;
    const response = await fetchWithModelRatePolicy(
      model({ id: 'fresh', retryAttempts: 2, retryBackoffSeconds: 0, requestPauseSeconds: 0 }),
      async () => {
        calls += 1;
        return new Response('no', { status: calls < 3 ? 429 : 200 });
      },
    );
    expect(response.status).toBe(200);
    expect(calls).toBe(3);
  });

  it('does not retry a 403', async () => {
    let calls = 0;
    const response = await fetchWithModelRatePolicy(
      model({ id: 'forbid', retryAttempts: 3 }),
      async () => {
        calls += 1;
        return new Response('no', { status: 403 });
      },
    );
    expect(response.status).toBe(403);
    expect(calls).toBe(1);
  });
});
