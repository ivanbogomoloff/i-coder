import { describe, expect, it, vi } from 'vitest';

const files = new Map<string, Uint8Array>();

vi.mock('../fs/store', () => ({
  getWorkspace: () => ({
    exists: async (rel: string) => files.has(rel),
    readBytes: async (rel: string) => {
      const bytes = files.get(rel);
      if (!bytes) throw new Error('missing');
      return bytes;
    },
    readFile: async (rel: string) => new TextDecoder().decode(files.get(rel) ?? new Uint8Array()),
  }),
}));

import { prepareRequestBody } from './body';
import { toCurl, toFetch } from './export';
import { parseHttpFile } from './parse';
import { resolveRequest } from './substitute';
import type { ResolvedRequest } from './types';

const BOUNDARY_HTTP = `
### start — не .txt (ожидание 422: Загрузите файл в формате .txt!)
# @name startNotTxt
POST {{markingHost}}/marking/v1/processes/status-check-bulk/start
Authorization: Bearer {{accessToken}}
Accept: application/json
Accept-Language: ru
Content-Type: multipart/form-data; boundary=Boundary

--Boundary
Content-Disposition: form-data; name="activityId"

{{markingActivityId}}
--Boundary
Content-Disposition: form-data; name="file"; filename="codes.csv"
Content-Type: text/csv

< ./samples/codes.csv
--Boundary--
`.trim();

function resolvedBoundary(activityId = 'act-1'): ResolvedRequest {
  const [block] = parseHttpFile(BOUNDARY_HTTP);
  return resolveRequest(block, {
    env: {
      markingHost: 'https://marking.test',
      accessToken: 'tok',
      markingActivityId: activityId,
    },
    fileVars: block.fileVars,
    runtimeVars: {},
  });
}

describe('prepareRequestBody multipart boundary', () => {
  it('inlines the file with CRLF delimiters and does not substitute inside the file', async () => {
    const csv = new TextEncoder().encode('a,b\n{{nope}}');
    files.set('samples/codes.csv', csv);
    const resolved = resolvedBoundary();
    const { prepared, headers } = await prepareRequestBody('marking.http', resolved);
    expect(headers.find((h) => h.name === 'Content-Type')?.value).toBe(
      'multipart/form-data; boundary=Boundary',
    );
    expect(prepared.kind).toBe('multipart');
    const text = new TextDecoder().decode(prepared.body as Uint8Array);
    expect(text).toBe(
      [
        '--Boundary',
        'Content-Disposition: form-data; name="activityId"',
        '',
        'act-1',
        '--Boundary',
        'Content-Disposition: form-data; name="file"; filename="codes.csv"',
        'Content-Type: text/csv',
        '',
        'a,b\n{{nope}}',
        '--Boundary--',
        '',
      ].join('\r\n'),
    );
  });

  it('adds boundary from the body when Content-Type omits it', async () => {
    files.set('samples/codes.csv', new TextEncoder().encode('a,b\n'));
    const [block] = parseHttpFile(
      BOUNDARY_HTTP.replace('multipart/form-data; boundary=Boundary', 'multipart/form-data'),
    );
    const resolved = resolveRequest(block, {
      env: { markingHost: 'https://marking.test', accessToken: 'tok', markingActivityId: 'act-1' },
      fileVars: block.fileVars,
      runtimeVars: {},
    });
    const { headers } = await prepareRequestBody('marking.http', resolved);
    expect(headers.find((h) => h.name.toLowerCase() === 'content-type')?.value).toBe(
      'multipart/form-data; boundary=Boundary',
    );
  });

  it('rejects a Content-Type boundary that the body does not use', async () => {
    files.set('samples/codes.csv', new TextEncoder().encode('a,b\n'));
    const [block] = parseHttpFile(BOUNDARY_HTTP.replace('boundary=Boundary', 'boundary=Other'));
    const resolved = resolveRequest(block, {
      env: { markingHost: 'https://marking.test', accessToken: 'tok', markingActivityId: 'act-1' },
      fileVars: block.fileVars,
      runtimeVars: {},
    });
    await expect(prepareRequestBody('marking.http', resolved)).rejects.toThrow(
      'Body is missing the boundary --Other',
    );
  });

  it('reports a missing upload file', async () => {
    files.delete('samples/codes.csv');
    await expect(prepareRequestBody('marking.http', resolvedBoundary())).rejects.toThrow(
      'File not found: samples/codes.csv',
    );
  });
});

describe('export multipart boundary', () => {
  it('builds curl -F and fetch FormData without the literal file line', () => {
    const resolved = resolvedBoundary();
    const curl = toCurl(resolved);
    expect(curl).toContain("-F 'activityId=act-1'");
    expect(curl).toContain("-F 'file=@./samples/codes.csv;type=text/csv;filename=codes.csv'");
    expect(curl).not.toContain('multipart/form-data');
    expect(curl).not.toContain('< ./samples/codes.csv');
    expect(curl).toContain('Authorization: Bearer tok');

    const snippet = toFetch(resolved);
    expect(snippet).toContain('const form = new FormData();');
    expect(snippet).toContain('form.append("activityId", "act-1");');
    expect(snippet).toContain('/* File from ./samples/codes.csv */');
    expect(snippet).toContain('"codes.csv"');
    expect(snippet).not.toContain('< ./samples/codes.csv');
    expect(snippet).not.toContain('multipart/form-data');
  });
});
