import { describe, expect, it } from 'vitest';
import {
  mergePayloadIntoBody,
  mergePayloadIntoBodyJson,
  resolveModelHeaders,
  rowsToHeaderMap,
  rowsToPayloadMap,
} from './extra';

describe('resolveModelHeaders', () => {
  it('substitutes {api_key} and skips empty keys/values', () => {
    expect(
      resolveModelHeaders(
        {
          Authorization: 'Bearer {api_key}',
          'X-Empty': '  ',
          '': 'nope',
          'X-Ok': 'v',
        },
        'sk-abc',
      ),
    ).toEqual({
      Authorization: 'Bearer sk-abc',
      'X-Ok': 'v',
    });
  });
});

describe('mergePayloadIntoBody', () => {
  it('merges extras and protects model/messages/stream', () => {
    const out = mergePayloadIntoBody(
      { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }], stream: true },
      {
        temperature: 0.5,
        model: 'hijack',
        messages: [],
        stream: false,
        top_p: 0.9,
      },
    );
    expect(out).toEqual({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      temperature: 0.5,
      top_p: 0.9,
    });
  });

  it('keeps Gemini contents when payload tries to replace them', () => {
    const out = mergePayloadIntoBody(
      { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
      { contents: [], temperature: 0.2 },
    );
    expect(out).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      temperature: 0.2,
    });
  });

  it('parses JSON body and preserves it on failure', () => {
    expect(
      mergePayloadIntoBodyJson('{"model":"a","stream":true}', { temperature: 1 }),
    ).toBe('{"model":"a","stream":true,"temperature":1}');
    expect(mergePayloadIntoBodyJson('not-json', { temperature: 1 })).toBe('not-json');
  });
});

describe('rowsTo maps', () => {
  it('converts header and payload rows', () => {
    expect(rowsToHeaderMap([{ key: ' A ', value: '1' }, { key: '', value: 'x' }])).toEqual({
      A: '1',
    });
    expect(
      rowsToPayloadMap([
        { key: 'flag', value: 'true' },
        { key: 'n', value: '3.5' },
        { key: 'obj', value: '{"a":1}' },
        { key: 's', value: 'hello' },
      ]),
    ).toEqual({
      flag: true,
      n: 3.5,
      obj: { a: 1 },
      s: 'hello',
    });
  });
});
