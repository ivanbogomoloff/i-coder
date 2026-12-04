import { describe, expect, it } from 'vitest';
import { loopbackHeaders } from './http-desktop';

describe('loopbackHeaders', () => {
  it('points the native fetch at the upstream and drops content-length', () => {
    const headers = loopbackHeaders(
      new Headers({
        'Content-Type': 'application/json',
        'Content-Length': '12',
        Authorization: 'Bearer secret',
      }),
      'https://foundation-models.api.cloud.ru/v1/chat/completions',
      'omit',
      'follow',
    );
    expect(headers.get('X-Desktop-Target')).toBe(
      'https://foundation-models.api.cloud.ru/v1/chat/completions',
    );
    expect(headers.get('X-Desktop-Credentials')).toBe('omit');
    expect(headers.get('X-Desktop-Redirect')).toBe('follow');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Authorization')).toBe('Bearer secret');
    expect(headers.get('Content-Length')).toBeNull();
  });
});
