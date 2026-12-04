import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import { ui } from './app';
import {
  appendMention,
  badgeLabel,
  chatComposer,
  mentionTitle,
  normalizeMention,
  setComposerDraft,
} from './composer';

describe('appendMention', () => {
  beforeEach(() => {
    ui.update((u) => ({ ...u, rightVisible: false }));
    chatComposer.update((c) => ({
      ...c,
      pendingInserts: [],
      focusRequest: 0,
    }));
  });

  it('opens a collapsed chat and queues the mention', () => {
    appendMention({ path: 'src/a.ts', startLine: 2, endLine: 4 });
    expect(get(ui).rightVisible).toBe(true);
    expect(get(chatComposer).pendingInserts).toEqual([
      { path: 'src/a.ts', startLine: 2, endLine: 4 },
    ]);
  });

  it('keeps an open chat open', () => {
    ui.update((u) => ({ ...u, rightVisible: true }));
    appendMention('src/b.ts');
    expect(get(ui).rightVisible).toBe(true);
    expect(get(chatComposer).pendingInserts).toEqual([{ path: 'src/b.ts' }]);
  });
});

describe('terminal mention', () => {
  const terminal = { kind: 'terminal' as const, path: 'терминал', text: 'ls\nREADME.md\nsrc' };

  it('shows the number of selected lines in the badge', () => {
    expect(badgeLabel(terminal)).toBe('Terminal · 3 lines');
  });

  it('ignores trailing newlines when counting lines', () => {
    expect(badgeLabel({ ...terminal, text: 'one\n\n' })).toBe('Terminal · 1 lines');
  });

  it('titles the badge with the first non-empty line', () => {
    expect(mentionTitle({ ...terminal, text: '\n  npm test\nrest' })).toBe(
      'Terminal selection: npm test',
    );
  });

  it('keeps the selected text when normalizing', () => {
    expect(normalizeMention(terminal)).toEqual(terminal);
  });

  it('keeps the selected text through appendMention', () => {
    appendMention(terminal);
    expect(get(chatComposer).pendingInserts.at(-1)).toEqual(terminal);
  });

  it('treats a different selection as a different draft mention', () => {
    setComposerDraft('', [terminal]);
    setComposerDraft('', [{ ...terminal, text: 'other' }]);
    expect(get(chatComposer).mentions[0].text).toBe('other');
  });
});

describe('http response mention', () => {
  const http = { kind: 'http' as const, path: 'ответ', text: '{\n  "a": 1\n}' };

  it('shows the number of lines in the badge', () => {
    expect(badgeLabel(http)).toBe('Response · 3 lines');
  });

  it('titles the badge with the first non-empty line', () => {
    expect(mentionTitle(http)).toBe('Response excerpt: {');
  });
});

describe('plan mention', () => {
  it('labels a line range like a file selection', () => {
    const mention = { kind: 'plan' as const, path: 'план', startLine: 12, endLine: 18 };
    expect(badgeLabel(mention)).toBe('plan L12:18');
    expect(mentionTitle(mention)).toBe('plan:12-18');
  });

  it('labels a text snapshot by the number of lines', () => {
    const mention = { kind: 'plan' as const, path: 'план', text: 'curl a\ncurl b' };
    expect(badgeLabel(mention)).toBe('Plan · 2 lines');
    expect(mentionTitle(mention)).toBe('Plan excerpt: curl a');
  });

  it('labels the whole plan without a range', () => {
    const mention = { kind: 'plan' as const, path: 'план' };
    expect(badgeLabel(mention)).toBe('plan');
    expect(mentionTitle(mention)).toBe('Plan');
  });
});
