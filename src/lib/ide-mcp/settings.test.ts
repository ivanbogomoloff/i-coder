import { describe, expect, it } from 'vitest';
import { mcpJsonSnippet, parseIdeMcpSettings } from './settings';

describe('parseIdeMcpSettings', () => {
  it('defaults when empty', () => {
    expect(parseIdeMcpSettings(null)).toEqual({ enabled: false, port: 18790, token: '' });
  });

  it('reads enabled port and token', () => {
    expect(parseIdeMcpSettings({ enabled: true, port: 19001, token: 'abc' })).toEqual({
      enabled: true,
      port: 19001,
      token: 'abc',
    });
  });

  it('rejects bad port', () => {
    expect(parseIdeMcpSettings({ enabled: true, port: 0 }).port).toBe(18790);
  });
});

describe('mcpJsonSnippet', () => {
  it('builds Cursor mcp.json', () => {
    const text = mcpJsonSnippet('http://127.0.0.1:18790/mcp', 'tok');
    expect(text).toContain('http://127.0.0.1:18790/mcp');
    expect(text).toContain('Bearer tok');
  });
});
