import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/http', () => ({
  httpFetch: vi.fn(),
}));

import { openFiles } from '../fs/editor';
import { httpFetch } from '../platform/http';
import { executeSessionHttpRequest, formatHttpRequestForModel, HTTP_MODEL_BODY_CAP } from './agent-run';
import { clearRunHistory, getRunHistory } from './history';
import type { HttpRunResult } from './types';

const fetchMock = vi.mocked(httpFetch);

function result(partial: Partial<HttpRunResult>): HttpRunResult {
  return {
    id: '1',
    at: 0,
    method: 'GET',
    url: 'https://example.test/a',
    startLine: 0,
    name: null,
    status: 200,
    statusText: 'OK',
    durationMs: 40,
    sizeBytes: 123,
    headers: {},
    bodyText: 'hello',
    requestText: '',
    error: null,
    scriptError: null,
    tests: [],
    logs: [],
    pending: false,
    ...partial,
  };
}

describe('formatHttpRequestForModel', () => {
  it('returns one summary line unless the body was requested', () => {
    const row = result({});
    expect(formatHttpRequestForModel(row, false)).toBe(
      'RESULT: http_status=200, content_length=123, duration_ms=40',
    );
    expect(formatHttpRequestForModel(row, true)).toBe(
      'RESULT: http_status=200, content_length=123, duration_ms=40\n<body>hello</body>',
    );
  });

  it('adds error and script_error and truncates a long body', () => {
    const failed = result({
      status: null,
      error: 'network',
      scriptError: 'boom',
      bodyText: `</body>${'x'.repeat(HTTP_MODEL_BODY_CAP)}`,
    });
    const text = formatHttpRequestForModel(failed, true);
    expect(text.startsWith('RESULT: content_length=123, duration_ms=40, error=network, script_error=boom\n')).toBe(
      true,
    );
    expect(text).toContain('<\\/body>');
    expect(text).toContain('… обрезано');
    expect(text.endsWith('</body>')).toBe(true);
  });

  it('counts client.test results', () => {
    const row = result({
      tests: [
        { name: 'a', ok: true, message: null },
        { name: 'b', ok: false, message: 'no' },
      ],
      scriptError: 'b: no',
    });
    expect(formatHttpRequestForModel(row, false)).toBe(
      'RESULT: http_status=200, content_length=123, duration_ms=40, tests=1/2, script_error=b: no',
    );
  });
});

describe('executeSessionHttpRequest', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    openFiles.set([]);
    clearRunHistory('api.http');
  });

  it('names the method lines when the requested line is not a request', async () => {
    openFiles.set([
      {
        path: 'api.http',
        dirty: false,
        encoding: 'utf-8',
        eol: 'lf',
        content: '### Health\nGET https://example.test/health\n',
      },
    ]);
    const text = await executeSessionHttpRequest({ path: 'api.http', line: 1, needBody: true });
    expect(text).toContain('no request at line 1');
    expect(text).toContain('2 GET https://example.test/health');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs the open buffer and returns the body when need_body is set', async () => {
    openFiles.set([
      {
        path: 'api.http',
        dirty: false,
        encoding: 'utf-8',
        eol: 'lf',
        content: 'GET https://example.test/health\n',
      },
    ]);
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    const text = await executeSessionHttpRequest({ path: 'api.http', line: 1, needBody: true });
    expect(text).toContain('http_status=200');
    expect(text).toContain('<body>ok</body>');
    const row = getRunHistory('api.http').items[0];
    expect(row?.pending).toBe(false);
    expect(row?.status).toBe(200);
    expect(row?.bodyText).toBe('ok');
  });
});
