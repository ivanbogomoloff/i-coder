import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { json } from '@codemirror/lang-json';
import {
  HTTP_MENTION_MAX_CHARS,
  HTTP_MENTION_PATH,
  httpChatMention,
  jsonTargetAt,
  responseMenuEntries,
} from './response-menu';

function jsonState(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [json()] });
}

function at(doc: string, needle: string): number {
  const index = doc.indexOf(needle);
  if (index < 0) throw new Error(`missing ${needle}`);
  return index + Math.min(1, needle.length - 1);
}

describe('jsonTargetAt', () => {
  const value = 'line1\nline2"quote\\end';
  const doc = JSON.stringify({ token: value, n: 1, ok: true, z: null }, null, 2);
  const state = jsonState(doc);

  it('decodes a long string and keeps the key when the click is on the value', () => {
    const hit = jsonTargetAt(state, at(doc, 'line1'));
    expect(hit.value).toBe(value);
    expect(hit.key).toBe('token');
    expect(hit.line).toContain('"token"');
  });

  it('reads the key and the value from a click on the key', () => {
    const hit = jsonTargetAt(state, at(doc, 'token'));
    expect(hit.key).toBe('token');
    expect(hit.value).toBe(value);
  });

  it('decodes an escaped key', () => {
    const escaped = JSON.stringify({ 'a"b': 'v' }, null, 2);
    const hit = jsonTargetAt(jsonState(escaped), at(escaped, 'a'));
    expect(hit.key).toBe('a"b');
    expect(hit.value).toBe('v');
  });

  it('treats a click in the indent as the property on that line', () => {
    const line = state.doc.line(2);
    expect(line.text.startsWith('  ')).toBe(true);
    const hit = jsonTargetAt(state, line.from);
    expect(hit.key).toBe('token');
    expect(hit.value).toBe(value);
    expect(hit.line).toBe(line.text);
  });

  it('copies number, bool and null as their literal text', () => {
    expect(jsonTargetAt(state, at(doc, ': 1')).value).toBe('1');
    expect(jsonTargetAt(state, at(doc, 'true')).value).toBe('true');
    expect(jsonTargetAt(state, at(doc, 'null')).value).toBe('null');
    expect(jsonTargetAt(state, at(doc, 'null')).key).toBe('z');
  });

  it('has no key on an array element and returns that element', () => {
    const list = JSON.stringify({ items: ['a', { inner: 'x' }] }, null, 2);
    const listState = jsonState(list);
    const element = jsonTargetAt(listState, at(list, '"a"'));
    expect(element.key).toBeNull();
    expect(element.value).toBe('a');

    const inner = jsonTargetAt(listState, at(list, 'inner'));
    expect(inner.key).toBe('inner');
    expect(inner.value).toBe('x');
  });

  it('uses the object as the value when the click is on its brace', () => {
    const nested = JSON.stringify({ obj: { a: 1 } }, null, 2);
    const nestedState = jsonState(nested);
    const open = nested.indexOf('{', 1);
    const hit = jsonTargetAt(nestedState, open);
    expect(hit.key).toBe('obj');
    expect(hit.value?.startsWith('{')).toBe(true);
    expect(hit.value).toContain('"a"');
    const root = jsonTargetAt(nestedState, 0);
    expect(root.key).toBeNull();
    expect(root.value?.startsWith('{')).toBe(true);
  });
});

describe('responseMenuEntries', () => {
  const hit = { line: '  "token": "abc"', key: 'token', value: 'abc' };

  it('offers chat and copy for a non-JSON body', () => {
    const entries = responseMenuEntries({
      asJson: false,
      docText: '<html>',
      selection: '',
      hit,
    });
    expect(entries.map((entry) => entry.id)).toEqual(['add-chat', 'copy']);
    expect(entries[0]).toMatchObject({ disabled: false, text: '<html>' });
    expect(entries[1]).toMatchObject({ disabled: true, text: null });
  });

  it('adds the selection when there is one, and enables copy', () => {
    const entries = responseMenuEntries({
      asJson: true,
      docText: '{\n  "a": 1\n}',
      selection: '"a": 1',
      hit,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      'add-chat',
      'copy',
      'copy-line',
      'copy-value',
      'copy-key',
    ]);
    expect(entries[0].text).toBe('"a": 1');
    expect(entries[1]).toMatchObject({ disabled: false, text: '"a": 1' });
    expect(entries[2]).toMatchObject({ disabled: false, text: hit.line });
    expect(entries[3]).toMatchObject({ disabled: false, text: 'abc' });
    expect(entries[4]).toMatchObject({ disabled: false, text: 'token' });
  });

  it('disables value and key when the click is not on them', () => {
    const entries = responseMenuEntries({
      asJson: true,
      docText: '[1]',
      selection: '',
      hit: { line: '  1', key: null, value: null },
    });
    expect(entries.find((entry) => entry.id === 'copy-value')?.disabled).toBe(true);
    expect(entries.find((entry) => entry.id === 'copy-key')?.disabled).toBe(true);
    expect(entries.find((entry) => entry.id === 'copy-line')).toMatchObject({
      disabled: false,
      text: '  1',
    });
    expect(entries[0].text).toBe('[1]');
  });
});

describe('httpChatMention', () => {
  it('stores the fragment on an http badge', () => {
    expect(httpChatMention('{"a":1}')).toEqual({
      kind: 'http',
      path: HTTP_MENTION_PATH,
      text: '{"a":1}',
    });
  });

  it('cuts text past the chat limit and marks the cut', () => {
    const out = httpChatMention('x'.repeat(HTTP_MENTION_MAX_CHARS + 50));
    expect(out.text?.endsWith('[обрезано]')).toBe(true);
    expect(out.text?.length).toBeLessThan(HTTP_MENTION_MAX_CHARS + 50);
  });
});
