import { describe, expect, it, beforeEach } from 'vitest';
import {
  getLlmSessionId,
  llmCacheHeaders,
  needsSessionId,
  resetLlmSessionIdForTests,
} from './session';

describe('llm session headers', () => {
  beforeEach(() => {
    resetLlmSessionIdForTests();
  });

  it('reuses session id within the tab', () => {
    const a = getLlmSessionId();
    const b = getLlmSessionId();
    expect(a).toBe(b);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('sets X-Session-ID for icoder only among remaining providers', () => {
    expect(needsSessionId('icoder_lite')).toBe(true);
    expect(needsSessionId('icoder_pro')).toBe(true);
    expect(needsSessionId('openai')).toBe(false);
    expect(needsSessionId('ollama')).toBe(false);
    const h = llmCacheHeaders('icoder_lite');
    expect(h['X-Session-ID']).toBeTruthy();
    expect(h['x-client-request-id']).toBeTruthy();
  });

  it('always sets x-client-request-id and rotates it', () => {
    const a = llmCacheHeaders('openai')['x-client-request-id'];
    const b = llmCacheHeaders('openai')['x-client-request-id'];
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
    expect(llmCacheHeaders('openai')['X-Session-ID']).toBeUndefined();
  });
});
