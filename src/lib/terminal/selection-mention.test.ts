import { describe, expect, it, vi } from 'vitest';
import {
  TERMINAL_MENTION_MAX_CHARS,
  TERMINAL_MENTION_PATH,
  terminalChatMention,
  terminalMenuItems,
} from './selection-mention';

const actions = () => ({ onCopy: vi.fn(), onAddToChat: vi.fn() });

describe('terminalMenuItems', () => {
  it('has exactly two items: copy and add to chat', () => {
    const items = terminalMenuItems('ls', actions());
    expect(items.map((i) => [i.id, i.label])).toEqual([
      ['copy', 'Скопировать'],
      ['add-chat', 'Добавить в чат'],
    ]);
  });

  it('enables both items when there is a selection', () => {
    const items = terminalMenuItems('ls -la', actions());
    expect(items.every((i) => !i.disabled)).toBe(true);
  });

  it('disables both items without a selection', () => {
    expect(terminalMenuItems('', actions()).every((i) => i.disabled)).toBe(true);
    expect(terminalMenuItems('  \n ', actions()).every((i) => i.disabled)).toBe(true);
  });

  it('passes the selection to the matching action', () => {
    const a = actions();
    const items = terminalMenuItems('npm test', a);
    items[0].onclick();
    expect(a.onCopy).toHaveBeenCalledWith('npm test');
    items[1].onclick();
    expect(a.onAddToChat).toHaveBeenCalledWith('npm test');
  });
});

describe('terminalChatMention', () => {
  it('builds a terminal badge with the selected text', () => {
    expect(terminalChatMention('line 1\nline 2')).toEqual({
      kind: 'terminal',
      path: TERMINAL_MENTION_PATH,
      text: 'line 1\nline 2',
    });
  });

  it('keeps a selection at the limit as is', () => {
    const text = 'a'.repeat(TERMINAL_MENTION_MAX_CHARS);
    expect(terminalChatMention(text).text).toBe(text);
  });

  it('cuts a longer selection and marks the cut', () => {
    const text = 'b'.repeat(TERMINAL_MENTION_MAX_CHARS + 500);
    const out = terminalChatMention(text).text ?? '';
    expect(out.startsWith('b'.repeat(TERMINAL_MENTION_MAX_CHARS))).toBe(true);
    expect(out.endsWith('[обрезано]')).toBe(true);
    expect(out.length).toBeLessThan(TERMINAL_MENTION_MAX_CHARS + 50);
  });
});
