import type { ChatMessage } from '../types';

/** How many files the personal-data error button opens. */
export const PERSONAL_DATA_FILE_CAP = 10;

export type PersonalDataFileHit = {
  path: string;
  line: number;
};

const PERSONAL_DATA_ERROR_MARKERS = [
  'В запросе найден адрес электронной почты',
  'В запросе найден номер телефона',
  'В запросе найдены паспортные данные',
  'В запросе найдено имя с инициалами',
  'В запросе найден приватный ключ',
  'В запросе найдены персональные данные',
];

/** Error bubble for a proxy personal-data rejection, including older messages without errorCode. */
export function isPersonalDataChatError(message: {
  role?: string;
  errorCode?: string;
  content?: string;
}): boolean {
  if (message.role && message.role !== 'error') return false;
  if (message.errorCode === 'personal_data_detected') return true;
  const text = message.content ?? '';
  return PERSONAL_DATA_ERROR_MARKERS.some((marker) => text.includes(marker));
}

function pushPath(out: string[], seen: Set<string>, path: string | undefined) {
  const trimmed = path?.trim() ?? '';
  if (!trimmed || trimmed === '.' || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push(trimmed);
}

/**
 * Project files that were part of the chat before this error, in first-seen order.
 * Skips the tree, terminal, HTTP, diffs and directories.
 */
export function personalDataCandidatePaths(messages: ChatMessage[], errorId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (message.id === errorId) break;
    if (message.role === 'user') {
      for (const item of message.contextItems ?? []) {
        if (item.kind === 'file') pushPath(out, seen, item.path);
      }
      for (const part of message.parts ?? []) {
        if (part.type !== 'mention') continue;
        if (part.kind && part.kind !== 'file') continue;
        pushPath(out, seen, part.path);
      }
    }
    if (message.role === 'tool') pushPath(out, seen, message.toolPath);
  }
  return out;
}

/** First matching lines, at most `cap` files. `truncated` means another file after the cap also matched. */
export function takePersonalDataHits(
  paths: string[],
  lineOf: (path: string) => number | null,
  cap = PERSONAL_DATA_FILE_CAP,
): { hits: PersonalDataFileHit[]; truncated: boolean } {
  const hits: PersonalDataFileHit[] = [];
  let truncated = false;
  for (const path of paths) {
    const line = lineOf(path);
    if (line == null || !Number.isFinite(line) || line < 1) continue;
    if (hits.length >= cap) {
      truncated = true;
      break;
    }
    hits.push({ path, line: Math.floor(line) });
  }
  return { hits, truncated };
}
