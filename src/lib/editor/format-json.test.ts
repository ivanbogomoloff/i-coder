/**
 * @vitest-environment happy-dom
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { parseHttpFile } from '../http-client/parse';
import {
  formatJsonRange,
  resolveHttpJsonFormatRange,
  tryFormatJsonText,
} from './format-json';

function makeView(doc: string, anchor = 0, head = anchor): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
    }),
  });
}

describe('tryFormatJsonText', () => {
  it('pretty-prints compact JSON', () => {
    expect(tryFormatJsonText('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it('returns null for invalid JSON', () => {
    expect(tryFormatJsonText('{a:1}')).toBeNull();
  });

  it('keeps quoted placeholders', () => {
    const formatted = tryFormatJsonText('{ "email": "{{email}}" }');
    expect(formatted).toContain('"{{email}}"');
  });
});

describe('formatJsonRange', () => {
  it('replaces a range in the document', () => {
    const view = makeView('x={"a":1};');
    expect(formatJsonRange(view, 2, 9)).toBe(true);
    expect(view.state.doc.toString()).toBe('x={\n  "a": 1\n};');
    view.destroy();
  });
});

describe('resolveHttpJsonFormatRange', () => {
  const src = `### A
POST https://example.test/a
Content-Type: application/json

{"a":1,"b":2}
`;

  it('uses a JSON selection', () => {
    const view = makeView(src, src.indexOf('{'), src.indexOf('}') + 1);
    const blocks = parseHttpFile(src);
    const range = resolveHttpJsonFormatRange(view, blocks);
    expect(range).toEqual({ from: src.indexOf('{'), to: src.indexOf('}') + 1 });
    view.destroy();
  });

  it('uses the JSON body under the caret', () => {
    const bodyStart = src.indexOf('{');
    const view = makeView(src, bodyStart + 2);
    const blocks = parseHttpFile(src);
    const range = resolveHttpJsonFormatRange(view, blocks);
    expect(range).not.toBeNull();
    expect(view.state.sliceDoc(range!.from, range!.to)).toBe('{"a":1,"b":2}');
    view.destroy();
  });

  it('rejects bare {{ placeholders', () => {
    const bad = `POST /x
Content-Type: application/json

{ "a": {{token}} }
`;
    const view = makeView(bad, bad.indexOf('{') + 1);
    const blocks = parseHttpFile(bad);
    expect(resolveHttpJsonFormatRange(view, blocks)).toBeNull();
    view.destroy();
  });

  it('rejects a non-JSON selection', () => {
    const view = makeView(src, 0, 3);
    const blocks = parseHttpFile(src);
    expect(resolveHttpJsonFormatRange(view, blocks)).toBeNull();
    view.destroy();
  });
});
