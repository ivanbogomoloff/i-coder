import type { ChatMention } from '../stores/composer';

/** Longest terminal selection that goes into the chat. Longer text is cut and marked. */
export const TERMINAL_MENTION_MAX_CHARS = 20_000;

/** Path of a terminal badge. The terminal has no file, so the path is a fixed label. */
export const TERMINAL_MENTION_PATH = 'терминал';

const CUT_MARK = '\n…[обрезано]';

/** Badge for a terminal selection. The text is cut here so the composer and history stay bounded. */
export function terminalChatMention(selection: string): ChatMention {
  const text =
    selection.length > TERMINAL_MENTION_MAX_CHARS
      ? `${selection.slice(0, TERMINAL_MENTION_MAX_CHARS)}${CUT_MARK}`
      : selection;
  return { kind: 'terminal', path: TERMINAL_MENTION_PATH, text };
}

export type TerminalMenuItem = {
  id: 'copy' | 'add-chat';
  label: string;
  disabled: boolean;
  onclick: () => void;
};

/** Context menu of the terminal: exactly two actions, both need a non-empty selection. */
export function terminalMenuItems(
  selection: string,
  actions: { onCopy(text: string): void; onAddToChat(text: string): void },
): TerminalMenuItem[] {
  const disabled = selection.trim().length === 0;
  return [
    {
      id: 'copy',
      label: 'Скопировать',
      disabled,
      onclick: () => actions.onCopy(selection),
    },
    {
      id: 'add-chat',
      label: 'Добавить в чат',
      disabled,
      onclick: () => actions.onAddToChat(selection),
    },
  ];
}
