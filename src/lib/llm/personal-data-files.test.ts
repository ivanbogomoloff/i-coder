import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { firstProxyPersonalDataLine } from './client-data-masker';
import {
  PERSONAL_DATA_FILE_CAP,
  isPersonalDataChatError,
  personalDataCandidatePaths,
  takePersonalDataHits,
} from './personal-data-files';

function msg(partial: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage {
  return { content: '', createdAt: 1, ...partial };
}

describe('firstProxyPersonalDataLine', () => {
  it('returns the first line and skips fixture emails', () => {
    expect(firstProxyPersonalDataLine('ok\nmail user@test.ru\n')).toBe(2);
    expect(firstProxyPersonalDataLine('hello user@example.com')).toBeNull();
    expect(firstProxyPersonalDataLine('hello user@example.com\n+79991234567')).toBe(2);
    expect(firstProxyPersonalDataLine('пароль в комментарии')).toBeNull();
    expect(firstProxyPersonalDataLine('ИНН 7707083893')).toBeNull();
  });
});

describe('personal data files', () => {
  it('collects file paths before the error and caps unique hits at 10', () => {
    const messages: ChatMessage[] = [
      msg({
        id: 'u',
        role: 'user',
        contextItems: [
          { path: '.', kind: 'tree' },
          { path: 'a.ts', kind: 'file' },
          { path: 'notes', kind: 'directory' },
          { path: 'a.ts', kind: 'file' },
        ],
        parts: [
          { type: 'mention', path: 'b.ts' },
          { type: 'mention', path: 'log', kind: 'terminal' },
          { type: 'mention', path: 'resp', kind: 'http' },
          { type: 'mention', path: 'a.ts', kind: 'file' },
        ],
      }),
      msg({ id: 't', role: 'tool', toolPath: 'c.ts', content: 'body' }),
      msg({ id: 'err', role: 'error', content: 'В запросе найдены персональные данные.' }),
      msg({ id: 'later', role: 'tool', toolPath: 'after.ts' }),
    ];

    expect(personalDataCandidatePaths(messages, 'err')).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(isPersonalDataChatError(messages[2]!)).toBe(true);
    expect(isPersonalDataChatError({ role: 'error', errorCode: 'personal_data_detected' })).toBe(true);
    expect(isPersonalDataChatError({ role: 'error', content: 'Не удалось выполнить запрос' })).toBe(false);

    const paths = Array.from({ length: PERSONAL_DATA_FILE_CAP + 1 }, (_, i) => `f${i}.ts`);
    const { hits, truncated } = takePersonalDataHits(paths, () => 4);
    expect(hits).toHaveLength(PERSONAL_DATA_FILE_CAP);
    expect(hits[0]).toEqual({ path: 'f0.ts', line: 4 });
    expect(hits[9]).toEqual({ path: 'f9.ts', line: 4 });
    expect(truncated).toBe(true);
    expect(takePersonalDataHits(['clean.ts', 'hit.ts'], (path) => (path === 'hit.ts' ? 3 : null))).toEqual({
      hits: [{ path: 'hit.ts', line: 3 }],
      truncated: false,
    });
  });
});
