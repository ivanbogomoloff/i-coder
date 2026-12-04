import type { ChatMention } from '../stores/composer';

/** Longest HTTP response fragment that goes into the chat. Longer text is cut and marked. */
export const HTTP_MENTION_MAX_CHARS = 20_000;

/** Path of an HTTP response badge. The response has no file, so the path is a fixed label. */
export const HTTP_MENTION_PATH = 'ответ';

const CUT_MARK = '\n…[обрезано]';

/** Badge for a pretty-response fragment. The text is cut here so the composer and history stay bounded. */
export function httpChatMention(text: string): ChatMention {
  const body =
    text.length > HTTP_MENTION_MAX_CHARS
      ? `${text.slice(0, HTTP_MENTION_MAX_CHARS)}${CUT_MARK}`
      : text;
  return { kind: 'http', path: HTTP_MENTION_PATH, text: body };
}
