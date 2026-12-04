import { describe, expect, it } from 'vitest';
import { formatRequestSnapshot } from './export';
import {
  completionTarget,
  describeVar,
  fileVarsVisibleAt,
  HTTP_HEADER_NAMES,
  missingPlaceholderRanges,
  scriptMembers,
  variableCompletions,
} from './http-complete';
import { parseHttpFile } from './parse';
import { resolveRequest } from './substitute';

function at(doc: string, needle: string, offset = needle.length): { doc: string; pos: number } {
  const pos = doc.indexOf(needle);
  if (pos < 0) throw new Error(`missing ${needle}`);
  return { doc, pos: pos + offset };
}

describe('completionTarget', () => {
  it('completes a method prefix at the start of a request', () => {
    const doc = '### Auth\n\nPOS';
    const target = completionTarget(doc, doc.length);
    expect(target).toMatchObject({ kind: 'method', prefix: 'POS' });
  });

  it('completes a short method prefix', () => {
    const target = completionTarget('GE', 2);
    expect(target).toMatchObject({ kind: 'method', prefix: 'GE' });
  });

  it('does not complete a method inside the URL', () => {
    const doc = 'GET {{host}}/users';
    const target = completionTarget(doc, doc.length);
    expect(target).toBeNull();
  });

  it('completes header names under the request line', () => {
    const doc = 'POST {{host}}/login\nContent';
    const target = completionTarget(doc, doc.length);
    expect(target).toMatchObject({ kind: 'header', prefix: 'Content' });
  });

  it('does not complete headers once the value has started', () => {
    const doc = 'POST {{host}}/login\nContent-Type: application/json';
    const target = completionTarget(doc, doc.length);
    expect(target).toBeNull();
  });

  it('completes variables inside {{ }} and not methods', () => {
    const doc = 'POST {{host}}/login\n\n{ "email": "{{em" }';
    const needle = '{{em';
    const { pos } = at(doc, needle);
    const target = completionTarget(doc, pos);
    expect(target).toMatchObject({ kind: 'var', prefix: 'em' });
  });

  it('does not offer methods or headers in the body', () => {
    const doc = 'POST {{host}}/login\n\n{"email": "x"}\nGE';
    expect(completionTarget(doc, doc.length)).toBeNull();
  });

  it('does not offer a method after a response script', () => {
    const doc = 'GET /a\n\n> {%\nx\n%}\nPOS';
    expect(completionTarget(doc, doc.length)).toBeNull();
  });

  it('starts a new method after a separator', () => {
    const doc = 'GET /a\n\n### Next\n\nPOS';
    expect(completionTarget(doc, doc.length)).toMatchObject({ kind: 'method', prefix: 'POS' });
  });

  it('completes the script API inside a pre-request script, not a method', () => {
    const doc = '### N\n< {%\nGE';
    expect(completionTarget(doc, doc.length)).toMatchObject({
      kind: 'script',
      script: 'pre',
      base: '',
      prefix: 'GE',
    });
  });

  it('offers a method after a pre-request script', () => {
    const doc = '### N\n< {%\nGET /nope\n%}\nPAT';
    expect(completionTarget(doc, doc.length)).toMatchObject({ kind: 'method', prefix: 'PAT' });
  });
});

describe('script completion', () => {
  function labels(kind: 'pre' | 'post', base: string): string[] | null {
    const members = scriptMembers(kind, base);
    return members ? members.map((member) => member.label) : null;
  }

  it('completes client members in a post-response script', () => {
    const doc = '> {%\nclient.';
    expect(completionTarget(doc, doc.length)).toMatchObject({
      kind: 'script',
      script: 'post',
      base: 'client',
      prefix: '',
      from: doc.length,
      to: doc.length,
    });
    expect(labels('post', 'client')).toEqual(['global', 'test', 'assert', 'log']);
  });

  it('completes client.global and a partial member', () => {
    const doc = '< {%\nclient.global.s';
    const target = completionTarget(doc, doc.length);
    expect(target).toMatchObject({
      kind: 'script',
      script: 'pre',
      base: 'client.global',
      prefix: 's',
    });
    expect(target?.from).toBe(doc.length - 1);
    expect(labels('pre', 'client.global')).toEqual(['set', 'get', 'clear']);
  });

  it('offers request only in a pre-request script', () => {
    const pre = '< {%\nrequest.';
    expect(completionTarget(pre, pre.length)).toMatchObject({ script: 'pre', base: 'request', prefix: '' });
    expect(labels('pre', '')).toEqual(['client', 'request']);
    expect(labels('pre', 'request')).toEqual(['variables']);
    expect(labels('pre', 'request.variables')).toEqual(['set', 'get']);
    expect(labels('pre', 'response')).toBeNull();

    const post = '> {%\nrequest.';
    expect(completionTarget(post, post.length)).toMatchObject({ script: 'post', base: 'request' });
    expect(labels('post', 'request')).toBeNull();
    expect(labels('post', '')).toEqual(['client', 'response']);
  });

  it('offers response only in a post-response script', () => {
    const doc = '> {%\nresponse.';
    expect(completionTarget(doc, doc.length)).toMatchObject({ script: 'post', base: 'response', prefix: '' });
    expect(labels('post', 'response')).toEqual(['status', 'headers', 'body', 'bodyText', 'time']);
    expect(labels('pre', 'response')).toBeNull();
  });

  it('does not complete inside a string or a comment', () => {
    const str = '< {%\nconst x = "client.';
    expect(completionTarget(str, str.length)).toBeNull();
    const comment = '< {%\n// client.';
    expect(completionTarget(comment, comment.length)).toBeNull();
    const block = '< {%\n/*\nGE';
    expect(completionTarget(block, block.length)).toBeNull();
  });

  it('still completes {{ }} inside a script', () => {
    const doc = '> {%\nclient.global.set("t", {{tok';
    const target = completionTarget(doc, doc.length);
    expect(target).toMatchObject({ kind: 'var', prefix: 'tok' });
  });

  it('completes a one-line script before the closer', () => {
    const doc = '<{% client. %}';
    const pos = doc.indexOf('client.') + 'client.'.length;
    expect(completionTarget(doc, pos)).toMatchObject({
      kind: 'script',
      script: 'pre',
      base: 'client',
      prefix: '',
    });
  });
});

describe('variableCompletions', () => {
  it('lists env, file, runtime and dynamic names, skipping proxy', () => {
    const labels = variableCompletions({
      env: { baseUrl: 'http://localhost', proxy: 'http://127.0.0.1:8888', email: 'a@b.c' },
      fileVars: { host: '{{baseUrl}}' },
      runtimeVars: { token: 'abc' },
    }).map((option) => option.label);
    expect(labels).toContain('baseUrl');
    expect(labels).toContain('email');
    expect(labels).toContain('host');
    expect(labels).toContain('token');
    expect(labels).toContain('$uuid');
    expect(labels).not.toContain('proxy');
  });

  it('lets @file vars win over env of the same name', () => {
    const host = variableCompletions({
      env: { host: 'from-env' },
      fileVars: { host: '{{baseUrl}}' },
      runtimeVars: {},
    }).find((option) => option.label === 'host');
    expect(host?.detail).toBe('@');
  });
});

describe('headers', () => {
  it('includes Content-Type and not product headers', () => {
    expect(HTTP_HEADER_NAMES).toContain('Content-Type');
    expect(HTTP_HEADER_NAMES).toContain('Authorization');
    expect(HTTP_HEADER_NAMES).not.toContain('X-ICoder-Tariff');
  });
});

describe('describeVar', () => {
  it('expands nested file vars to the env value', () => {
    const doc = '@host = {{baseUrl}}\nGET {{host}}/health';
    const line = doc.split('\n').length - 1;
    const described = describeVar('host', {
      env: { baseUrl: 'https://api.test' },
      fileVars: fileVarsVisibleAt(doc, line, 0),
      runtimeVars: {},
    });
    expect(described).toEqual({ value: 'https://api.test', source: '@' });
  });

  it('reports a missing name and describes dynamic vars without generating them', () => {
    expect(describeVar('nope', { env: {}, fileVars: {}, runtimeVars: {} })).toEqual({
      value: 'не задано',
      source: null,
    });
    const dyn = describeVar('$uuid', { env: {}, fileVars: {}, runtimeVars: {} });
    expect(dyn.source).toBe('dynamic');
    expect(dyn.value).not.toMatch(/^[0-9a-f-]{36}$/i);
  });
});

describe('formatRequestSnapshot', () => {
  it('shows the request after substitution, including the body', () => {
    const [auth] = parseHttpFile(`
@host = {{baseUrl}}
POST {{host}}/auth/login
Content-Type: application/json

{ "email": "{{email}}" }
`);
    const resolved = resolveRequest(auth, {
      env: { baseUrl: 'https://api.test', email: 'a@b.c' },
      fileVars: auth.fileVars,
      runtimeVars: {},
    });
    expect(formatRequestSnapshot(resolved)).toBe(
      [
        'POST https://api.test/auth/login',
        'Content-Type: application/json',
        '',
        '{ "email": "a@b.c" }',
      ].join('\n'),
    );
  });
});

function placeholderTexts(doc: string, catalog: { env: Record<string, string>; runtimeVars: Record<string, string> }) {
  return missingPlaceholderRanges(doc, catalog).map((range) => doc.slice(range.from, range.to));
}

describe('missingPlaceholderRanges', () => {
  const body = `### test
GET /dsdsa
Content-Type: application/json

{
  "code": "{{ticketCode}}-noprov",
  "merchantId": "{{markingMerchantId}}"
}
`;

  it('marks placeholders that are not defined anywhere', () => {
    expect(placeholderTexts(body, { env: {}, runtimeVars: {} })).toEqual([
      '{{ticketCode}}',
      '{{markingMerchantId}}',
    ]);
  });

  it('skips names from the selected env, @ assignments, scripts and dynamic placeholders', () => {
    expect(placeholderTexts(body, { env: { ticketCode: 'T', markingMerchantId: 'M' }, runtimeVars: {} })).toEqual(
      [],
    );

    const doc = `@ticketCode = abc
### load
< {%
request.variables.set("markingMerchantId", "m");
client.global.set("fromPre", "1");
%}
GET /{{ticketCode}}/{{markingMerchantId}}/{{fromPre}}/{{$uuid}}/{{missing}}

### later
GET /bearer/{{fromPre}}/{{nope}}
`;
    expect(placeholderTexts(doc, { env: {}, runtimeVars: {} })).toEqual(['{{missing}}', '{{nope}}']);
    expect(placeholderTexts('GET /{{token}}', { env: {}, runtimeVars: { token: 't' } })).toEqual([]);
  });

  it('keeps client.global.set from an earlier request', () => {
    const doc = `### one
GET /a

> {%
client.global.set("token", "t");
%}

### two
GET /bearer/{{token}}/{{nope}}
`;
    expect(placeholderTexts(doc, { env: {}, runtimeVars: {} })).toEqual(['{{nope}}']);
  });
});
