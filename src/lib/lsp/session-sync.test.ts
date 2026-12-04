import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { lspSyncMode } from './session';

function doc(text: string): Text {
  return Text.of(text.split('\n'));
}

describe('lspSyncMode', () => {
  it('sends the plugin diff when its base is the server document', () => {
    const server = doc('function findLatest() {}');
    const view = doc('function findPosts() {}');
    expect(lspSyncMode(server, view, server, false)).toBe('incremental');
  });

  it('sends the whole document when the view moved and the diff is empty or based elsewhere', () => {
    const server = doc('function findLatest() {}');
    const view = doc('function findPosts() {}');
    expect(lspSyncMode(server, view, view, true)).toBe('full');
    expect(lspSyncMode(server, view, doc('function other() {}'), false)).toBe('full');
  });

  it('does nothing when the server already has this view', () => {
    const text = doc('function findPosts() {}');
    expect(lspSyncMode(text, text, text, true)).toBe('idle');
  });
});
