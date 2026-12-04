import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { editorReveal, revealEditorLine } from './reveal';

describe('revealEditorLine', () => {
  it('asks a history return to keep scroll when the line is already visible', () => {
    revealEditorLine('a.ts', 12, 12, 3, undefined, { preserveVisible: true });
    expect(get(editorReveal)).toMatchObject({
      path: 'a.ts',
      line: 12,
      column: 3,
      preserveVisible: true,
    });
  });
});
