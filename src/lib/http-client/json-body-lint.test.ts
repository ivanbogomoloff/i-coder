import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { parseHttpFile } from './parse';
import {
  bodyOffsetToDocPos,
  findJsonBodyErrors,
  lintHttpJsonBodies,
  sanitizeJsonBodyVars,
  shouldLintJsonBody,
} from './json-body-lint';

describe('sanitizeJsonBodyVars', () => {
  it('replaces placeholders with JSON of the same length', () => {
    const bare = '{ "a": {{token}} }';
    const quoted = '{ "a": "{{token}}" }';
    const mixed = '{ "code": "{{ticketCode}}-noprov" }';
    for (const text of [bare, quoted, mixed]) {
      const sanitized = sanitizeJsonBodyVars(text);
      expect(sanitized).toHaveLength(text.length);
      expect(findJsonBodyErrors(sanitized)).toEqual([]);
    }
    expect(sanitizeJsonBodyVars(bare)).toBe('{ "a": "_______" }');
    expect(sanitizeJsonBodyVars(quoted)).toBe('{ "a": "_________" }');
    expect(sanitizeJsonBodyVars(mixed)).toBe('{ "code": "______________-noprov" }');
  });
});

describe('shouldLintJsonBody', () => {
  it('lints application/json bodies', () => {
    const [block] = parseHttpFile(`POST /x
Content-Type: application/json

{"a":1}
`);
    expect(shouldLintJsonBody(block)).toBe(true);
    expect(block.bodyStartLine).not.toBeNull();
  });

  it('lints body starting with { without content-type', () => {
    const [block] = parseHttpFile(`POST /x

{"a":1}
`);
    expect(shouldLintJsonBody(block)).toBe(true);
  });

  it('skips plain text bodies', () => {
    const [block] = parseHttpFile(`POST /x
Content-Type: text/plain

hello world
`);
    expect(shouldLintJsonBody(block)).toBe(false);
  });

  it('skips file body refs', () => {
    const [block] = parseHttpFile(`POST /x
Content-Type: application/json

< ./file.json
`);
    expect(shouldLintJsonBody(block)).toBe(false);
  });
});

describe('findJsonBodyErrors', () => {
  it('accepts valid JSON', () => {
    expect(findJsonBodyErrors('{"a":1,"b":[true]}')).toEqual([]);
  });

  it('flags a missing comma', () => {
    const errors = findJsonBodyErrors('{"a":1 "b":2}');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].from).toBeGreaterThanOrEqual(0);
  });

  it('accepts sanitized placeholders', () => {
    const text = sanitizeJsonBodyVars('{ "token": {{accessToken}} }');
    expect(findJsonBodyErrors(text)).toEqual([]);
  });

  it('flags a duplicate key', () => {
    const text = '{"a":1,"a":2}';
    const errors = findJsonBodyErrors(text);
    expect(errors).toEqual([
      { from: text.lastIndexOf('"a"'), to: text.lastIndexOf('"a"') + 3, message: 'Дублируется ключ «a»' },
    ]);
  });

  it('reports a duplicate key together with a syntax error', () => {
    const text = '{"a":1 "a":2}';
    const errors = findJsonBodyErrors(text);
    expect(errors.some((e) => e.message === 'Синтаксическая ошибка JSON')).toBe(true);
    expect(errors.some((e) => e.message === 'Дублируется ключ «a»')).toBe(true);
  });

  it('reads keys from the original text when placeholders were rewritten', () => {
    const original = '{ "{{aa}}": 1, "{{bb}}": 2 }';
    const sanitized = sanitizeJsonBodyVars(original);
    expect(sanitized).toHaveLength(original.length);
    expect(findJsonBodyErrors(sanitized, original)).toEqual([]);
    expect(findJsonBodyErrors(sanitized).some((e) => e.message === 'Дублируется ключ «______»')).toBe(true);
  });
});

describe('lintHttpJsonBodies', () => {
  it('reports diagnostics on the correct document line', () => {
    const src = `### Bad
POST https://example.test/a
Content-Type: application/json

{
  "a": 1
  "b": 2
}
`;
    const doc = Text.of(src.split('\n'));
    const diags = lintHttpJsonBodies(src, doc);
    expect(diags.length).toBeGreaterThan(0);
    expect(diags[0].severity).toBe('error');
    const line = doc.lineAt(diags[0].from).number;
    // Body starts after blank line following headers; error is around the second property.
    expect(line).toBeGreaterThanOrEqual(6);
  });

  it('does not flag {{var}} in JSON', () => {
    const src = `POST https://example.test/a
Content-Type: application/json

{ "email": "{{email}}" }
`;
    const doc = Text.of(src.split('\n'));
    expect(lintHttpJsonBodies(src, doc)).toEqual([]);
  });

  it('does not flag a placeholder mixed with text inside a JSON string', () => {
    const src = `### test
GET /dsdsa
Content-Type: application/json

{
  "data": {
    "type": "activities",
    "attributes": {
      "code": "{{ticketCode}}-noprov",
      "name": "CHG0070231 no provider",
      "merchantId": "{{markingMerchantId}}",
      "settings": {},
      "additionalData": {
        "source": "http-client/CHG0070231/status-check-bulk"
      }
    }
  }
}
`;
    const doc = Text.of(src.split('\n'));
    expect(lintHttpJsonBodies(src, doc)).toEqual([]);
  });

  it('still flags a missing comma after a placeholder inside a string', () => {
    const src = `POST https://example.test/a
Content-Type: application/json

{
  "code": "{{ticketCode}}-noprov",
  "name": "ok"
  "merchantId": "{{markingMerchantId}}"
}
`;
    const doc = Text.of(src.split('\n'));
    const diags = lintHttpJsonBodies(src, doc);
    expect(diags.length).toBeGreaterThan(0);
    const lines = diags.map((d) => doc.lineAt(d.from).text);
    expect(lines.some((line) => line.includes('ticketCode'))).toBe(false);
    expect(lines.some((line) => line.includes('merchantId'))).toBe(true);
  });

  it('flags a duplicate key in an application/json body', () => {
    const src = `POST https://example.test/a
Content-Type: application/json

{ "a": 1, "a": 2 }
`;
    const doc = Text.of(src.split('\n'));
    const diags = lintHttpJsonBodies(src, doc);
    const dup = diags.find((d) => d.message === 'Дублируется ключ «a»');
    expect(dup).toBeTruthy();
    expect(doc.sliceString(dup!.from, dup!.to)).toBe('"a"');
    expect(dup!.from).toBe(src.lastIndexOf('"a"'));
  });

  it('does not treat same-length placeholders as duplicate keys', () => {
    const src = `POST https://example.test/a
Content-Type: application/json

{ "{{aa}}": 1, "{{bb}}": 2 }
`;
    const doc = Text.of(src.split('\n'));
    expect(lintHttpJsonBodies(src, doc)).toEqual([]);
  });

  it('ignores non-json text bodies', () => {
    const src = `POST https://example.test/a
Content-Type: text/plain

not json at all
`;
    const doc = Text.of(src.split('\n'));
    expect(lintHttpJsonBodies(src, doc)).toEqual([]);
  });
});

describe('bodyOffsetToDocPos', () => {
  it('maps offsets across newlines', () => {
    const body = '{\n  "a": 1\n}';
    const doc = Text.of(['POST /', '', '{', '  "a": 1', '}']);
    // offset of "a" key quote on second body line
    const offset = body.indexOf('"a"');
    const pos = bodyOffsetToDocPos(doc, 2, body, offset);
    expect(doc.lineAt(pos).number).toBe(4);
  });
});
