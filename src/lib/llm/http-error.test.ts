import { describe, expect, it } from 'vitest';
import { APICallError, RetryError } from 'ai';
import { LlmHttpError } from './client';
import { isBrowserFetchFailure, toLlmHttpError } from './http-error';

describe('toLlmHttpError', () => {
  it('unwraps RetryError.lastError with APICallError 500', () => {
    const apiErr = new APICallError({
      message: 'Internal Server Error',
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 500,
      responseBody: JSON.stringify({
        error: { code: 'upstream_unavailable', message: 'LLM upstream unavailable' },
      }),
    });
    const retry = new RetryError({
      message: 'Failed after 3 attempts. Last error: Internal Server Error',
      reason: 'maxRetriesExceeded',
      errors: [apiErr, apiErr, apiErr],
    });

    const mapped = toLlmHttpError(retry);
    expect(mapped).toBeInstanceOf(LlmHttpError);
    expect(mapped?.status).toBe(500);
    expect(mapped?.reason).toContain('LLM upstream unavailable');
  });

  it('fills trace id from X-Trace-Id when the body has none', () => {
    const apiErr = new APICallError({
      message: 'Too Many Requests',
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: { 'x-trace-id': 'tid-hdr' },
      responseBody: JSON.stringify({ error: { message: 'Rate limit exceeded' } }),
    });
    const mapped = toLlmHttpError(apiErr);
    expect(mapped?.status).toBe(429);
    expect(mapped?.traceId).toBe('tid-hdr');
    expect(mapped?.reason).toContain('Rate limit');
  });

  it('returns LlmHttpError from cause chain', () => {
    const http = new LlmHttpError(502, 'Bad Gateway', 'upstream down');
    const wrap = new Error('wrapper', { cause: http });
    expect(toLlmHttpError(wrap)?.status).toBe(502);
  });

  it('maps bare Error message with 3xx status', () => {
    const mapped = toLlmHttpError(new Error('Unexpected redirect 302 Found'));
    expect(mapped?.status).toBe(302);
  });

  it('returns null for non-HTTP errors', () => {
    expect(toLlmHttpError(new Error('network flop'))).toBeNull();
  });

  it('recognizes the WebKit fetch failure', () => {
    expect(isBrowserFetchFailure(new TypeError('Load failed'))).toBe(true);
    expect(isBrowserFetchFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isBrowserFetchFailure(new Error('network flop'))).toBe(false);
  });

  it('recognizes a fetch failure wrapped in a cause or RetryError', () => {
    const wrapped = new Error('request failed', { cause: new TypeError('Load failed') });
    expect(isBrowserFetchFailure(wrapped)).toBe(true);

    const retry = new RetryError({
      message: 'Failed after 3 attempts',
      reason: 'maxRetriesExceeded',
      errors: [new TypeError('Failed to fetch')],
    });
    expect(isBrowserFetchFailure(retry)).toBe(true);
    expect(isBrowserFetchFailure(new Error('network flop', { cause: new Error('still down') }))).toBe(
      false,
    );
  });
});
