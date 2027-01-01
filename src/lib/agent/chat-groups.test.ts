import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import {
  formatHistoryFromGroups,
  groupMessagesForDisplay,
  isFinalAssistantMessage,
  isRetryableUserTurn,
} from './chat-groups';

function msg(
  partial: Pick<ChatMessage, 'role' | 'content'> &
    Partial<Omit<ChatMessage, 'role' | 'content' | 'id' | 'createdAt'>>,
): ChatMessage {
  return {
    id: partial.id ?? crypto.randomUUID(),
    createdAt: partial.createdAt ?? Date.now(),
    ...partial,
  };
}

describe('isFinalAssistantMessage', () => {
  it('detects final flag and done tag', () => {
    expect(
      isFinalAssistantMessage(msg({ role: 'assistant', content: 'ok', final: true })),
    ).toBe(true);
    expect(
      isFinalAssistantMessage(msg({ role: 'assistant', content: 'Done.\n<done />' })),
    ).toBe(true);
    expect(isFinalAssistantMessage(msg({ role: 'assistant', content: 'working' }))).toBe(
      false,
    );
  });
});

describe('groupMessagesForDisplay', () => {
  it('does not treat a rejected done tag as final while the command is still running', () => {
    const messages = [
      msg({ role: 'user', content: 'Install Laravel' }),
      msg({
        role: 'assistant',
        content: '<run_command command="cloud skills:install"/>',
      }),
      msg({
        role: 'tool',
        toolName: 'poll_command',
        content: '<tool_response>\n  <status>running</status>\n  <exit_code>0</exit_code>\n</tool_response>',
      }),
      msg({
        role: 'assistant',
        content: 'Готово, приложение создано.\n<done />',
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
    }
    expect(
      isRetryableUserTurn(messages.map((message, index) => ({ ...message, id: `m${index}` })), 'm0'),
    ).toBe(true);
  });

  it('keeps the command running when a later loop refuse is stored after the poll', () => {
    const messages = [
      msg({ role: 'user', content: 'Install Laravel' }),
      msg({
        role: 'assistant',
        content: '<run_command>laravel new app</run_command>',
      }),
      msg({
        role: 'tool',
        toolName: 'poll_command',
        content: '<tool_response>\n  <status>running</status>\n  <exit_code>0</exit_code>\n</tool_response>',
      }),
      msg({
        role: 'tool',
        toolName: 'loop_refuse',
        toolPath: 'laravel new app',
        content: 'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop repeating',
      }),
      msg({
        role: 'assistant',
        content: 'Готово.\n<done />',
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
    }
  });

  it('keeps the command running when an old chat stored the loop refuse as poll_command', () => {
    const messages = [
      msg({ role: 'user', content: 'Install Laravel' }),
      msg({
        role: 'assistant',
        content: '<run_command>laravel new app</run_command>',
      }),
      msg({
        role: 'tool',
        toolName: 'poll_command',
        content: '<tool_response>\n  <status>running</status>\n  <exit_code>0</exit_code>\n</tool_response>',
      }),
      msg({
        role: 'tool',
        toolName: 'poll_command',
        content: 'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop repeating',
      }),
      msg({
        role: 'assistant',
        content: 'Готово.\n<done />',
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
    }
  });

  it('keeps a stopped incomplete last turn as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'Add about page' }),
      msg({
        role: 'assistant',
        content: '<thought>Read routes.</thought>\n<read_file path="src/App.php"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT read_file…' }),
      msg({
        role: 'assistant',
        content: '<thought>Edit routes.</thought>\n<edit_file path="src/App.php">…</edit_file>',
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
    }
  });

  it('keeps a stopped turn with tools visible after the user prompt', () => {
    const messages = [
      msg({
        role: 'user',
        content: 'Fetch Laravel agent instructions and install.',
      }),
      msg({
        role: 'assistant',
        content: '<thought>Need the docs.</thought>\n<switch_mode mode="code"/>',
      }),
      msg({
        role: 'assistant',
        content: '<thought>Fetch the page.</thought>\n<fetch_page_text url="https://laravel.com/for/agents"/>',
      }),
      msg({
        role: 'tool',
        toolName: 'fetch_page_text',
        content: 'RESULT fetch_page_text',
      }),
      msg({
        role: 'assistant',
        content: '<thought>Need a shell.</thought>\n<switch_mode mode="terminal"/>',
      }),
      msg({
        role: 'assistant',
        content: '<thought>Install tools.</thought>\n<run_command command="curl -fsSL https://php.new/install/mac/8.5"/>',
      }),
      msg({
        role: 'tool',
        toolName: 'run_command',
        content: '<exit_code>124</exit_code>',
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages).toHaveLength(6);
    }
  });

  it('collapses a finished turn into one answer group including prior tools', () => {
    const messages = [
      msg({ role: 'user', content: 'Add about page' }),
      msg({
        role: 'assistant',
        content: '<thought>Read.</thought>\n<read_file path="src/App.php"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT read_file' }),
      msg({
        role: 'assistant',
        content:
          '<thought>Done.</thought>\nБыла добавлена страница.\n<edit_file path="src/App.php">x</edit_file>\n<done />',
        final: true,
      }),
      msg({ role: 'tool', toolName: 'edit_file', content: 'RESULT edit_file' }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ type: 'single' });
    expect(groups[1].type).toBe('answer');
    if (groups[1].type === 'answer') {
      expect(groups[1].messages.map((m) => m.role)).toEqual([
        'assistant',
        'tool',
        'assistant',
        'tool',
      ]);
      expect(groups[1].messages[3].toolName).toBe('edit_file');
    }
  });

  it('leaves internal tool messages outside the answer group', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({
        role: 'assistant',
        content: '<thought>…</thought>\ntext\n<done />',
        final: true,
      }),
      msg({ role: 'tool', toolName: 'nudge', content: 'Continue with <done />' }),
      msg({ role: 'user', content: 'next' }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].messages).toHaveLength(1);
      expect(groups[1].messages[0].role).toBe('assistant');
    }
    if (groups[2].type === 'single') {
      expect(groups[2].message.toolName).toBe('nudge');
    }
  });

  it('attaches incomplete last turn to answer when stream is final', () => {
    const messages = [
      msg({ role: 'user', content: 'Add about' }),
      msg({
        role: 'assistant',
        content: '<read_file path="src/App.php"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT' }),
    ];

    const without = groupMessagesForDisplay(messages, false);
    expect(without.map((g) => g.type)).toEqual(['single', 'answer']);
    if (without[1].type === 'answer') {
      expect(without[1].unfinished).toBe(true);
      expect(without[1].streamAttached).toBeUndefined();
    }

    const withStream = groupMessagesForDisplay(messages, true);
    expect(withStream).toHaveLength(2);
    expect(withStream[1].type).toBe('answer');
    if (withStream[1].type === 'answer') {
      expect(withStream[1].streamAttached).toBe(true);
      expect(withStream[1].messages).toHaveLength(2);
    }
  });

  it('does not attach earlier completed turns when stream is final', () => {
    const messages = [
      msg({ role: 'user', content: 'first' }),
      msg({
        role: 'assistant',
        content: 'ok\n<done />',
        final: true,
      }),
      msg({ role: 'user', content: 'second' }),
      msg({
        role: 'assistant',
        content: '<read_file path="a"/>',
      }),
    ];

    const groups = groupMessagesForDisplay(messages, true);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single', 'answer']);
    if (groups[3].type === 'answer') {
      expect(groups[3].streamAttached).toBe(true);
    }
  });

  it('starts a new answer after user message', () => {
    const messages = [
      msg({ role: 'user', content: 'a' }),
      msg({ role: 'assistant', content: 'done a\n<done />', final: true }),
      msg({ role: 'user', content: 'b' }),
      msg({ role: 'assistant', content: 'done b\n<done />', final: true }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single', 'answer']);
  });

  it('keeps the unfinished turn before a step-limit error as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'Add about page' }),
      msg({
        role: 'assistant',
        content: '<thought>Read routes.</thought>\n<read_file path="src/App.php"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'Error: missing src/App.php' }),
      msg({
        role: 'error',
        content: '😕 Лимит шагов исчерпан (2 из 12), ответ не завершён.',
        stepLimit: true,
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
    }
  });

  it('keeps a thought-only turn before a step-limit error as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({ role: 'assistant', content: '<thought>Ещё думаю.</thought>' }),
      msg({ role: 'error', content: 'стоп', stepLimit: true }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.role)).toEqual(['assistant']);
    }
  });

  it('keeps one unfinished card when recovery feedback sits before a step-limit error', () => {
    const messages = [
      msg({ role: 'user', content: 'Install Laravel' }),
      msg({
        role: 'assistant',
        content: '<thought>Run installer.</thought>\n<run_command command="php -v"/>',
      }),
      msg({ role: 'tool', toolName: 'run_command', content: 'PHP 8.4' }),
      msg({
        role: 'tool',
        toolName: 'write_fail_recovery',
        content: 'Fix the failed write, then continue.',
      }),
      msg({
        role: 'assistant',
        content: '<thought>Check again.</thought>\n<run_command command="composer -V"/>',
      }),
      msg({ role: 'tool', toolName: 'run_command', content: 'Composer 2' }),
      msg({
        role: 'error',
        content: '😕 Step limit reached (12 of 12); the reply was not finished.',
        stepLimit: true,
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.toolName ?? m.role)).toEqual([
        'assistant',
        'run_command',
        'write_fail_recovery',
        'assistant',
        'run_command',
      ]);
    }
  });

  it('keeps one unfinished card when a nudge sits inside a turn that ends with an error', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({
        role: 'assistant',
        content: '<thought>Read.</thought>\n<read_file path="a.ts"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT' }),
      msg({ role: 'tool', toolName: 'nudge', content: 'Continue with <done />' }),
      msg({
        role: 'assistant',
        content: '<thought>Run.</thought>\n<run_command command="ls"/>',
      }),
      msg({ role: 'tool', toolName: 'run_command', content: 'RESULT' }),
      msg({
        role: 'error',
        content: 'Не удалось отправить запрос.',
        errorRetryable: true,
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.toolName ?? m.role)).toEqual([
        'assistant',
        'read_file',
        'nudge',
        'assistant',
        'run_command',
      ]);
    }
  });

  it('keeps the unfinished turn before a network error as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({ role: 'assistant', content: '<read_file path="a.ts"/>' }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT' }),
      msg({
        role: 'error',
        content: 'Не удалось отправить запрос. Проверьте соединение и повторите.',
        errorRetryable: true,
      }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
    }
    if (groups[2].type === 'single') {
      expect(groups[2].message.errorRetryable).toBe(true);
    }
  });

  it('keeps a plan-execution turn with tools and idle thoughts before a nudge error', () => {
    const messages = [
      msg({ role: 'user', content: 'plan', displayContent: 'Выполни план' }),
      msg({
        role: 'assistant',
        content: '<thought>Read the stub.</thought>\n<read_file path="http-mock/a.json"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT read' }),
      msg({
        role: 'assistant',
        content: '<thought>List the folder.</thought>\n<list_directory path="http-mock"/>',
      }),
      msg({ role: 'tool', toolName: 'list_directory', content: 'a.json' }),
      msg({
        role: 'assistant',
        content: '<thought>Patch the stub.</thought>\n<edit_file path="http-mock/a.json">x</edit_file>',
      }),
      msg({ role: 'tool', toolName: 'edit_file', content: 'RESULT edit' }),
      msg({
        role: 'assistant',
        content: '<thought>Check mocks.</thought>\n<run_command command="ls http-mock"/>',
      }),
      msg({ role: 'tool', toolName: 'run_command', content: 'a.json' }),
      msg({
        role: 'assistant',
        content: '<thought>Need the shell.</thought>\n<switch_mode mode="terminal"/>',
      }),
      msg({ role: 'assistant', content: '<thought>Waiting for the next action.</thought>' }),
      msg({ role: 'assistant', content: '<thought>Still waiting.</thought>' }),
      msg({
        role: 'error',
        content: '😕 Модель несколько раз ответила без действия (10 из 16), ответ не завершён.',
        stepLimit: true,
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.toolName ?? m.role)).toEqual([
        'assistant',
        'read_file',
        'assistant',
        'list_directory',
        'assistant',
        'edit_file',
        'assistant',
        'run_command',
        'assistant',
        'assistant',
        'assistant',
      ]);
    }
  });

  it('keeps steps visible when a turn with <done /> is followed by an error', () => {
    const messages = [
      msg({ role: 'user', content: 'Выполни план' }),
      msg({
        role: 'assistant',
        content: '<thought>Create the missing stub.</thought>\n<create_file path="a.json">{}</create_file>',
      }),
      msg({ role: 'tool', toolName: 'create_file', content: 'RESULT create' }),
      msg({
        role: 'assistant',
        content: 'Файлы на месте.\n<done />',
      }),
      msg({
        role: 'tool',
        toolName: 'plan_create_missing',
        content: 'Create exactly one missing file.',
      }),
      msg({ role: 'assistant', content: '<thought>Need another file.</thought>' }),
      msg({
        role: 'error',
        content: '😕 Модель несколько раз ответила без действия (10 из 16), ответ не завершён.',
        stepLimit: true,
      }),
    ];

    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.toolName ?? m.role)).toEqual([
        'assistant',
        'create_file',
        'assistant',
        'plan_create_missing',
        'assistant',
      ]);
    }
  });

  it('keeps the unfinished turn before an HTTP error as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({ role: 'assistant', content: '<read_file path="a.ts"/>' }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT' }),
      msg({
        role: 'error',
        content: 'Провайдер вернул ошибку.',
        errorStatus: 502,
      }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
    }
  });

  it('keeps a tool-only turn before an error as one activity card', () => {
    const messages = [
      msg({ role: 'user', content: 'task' }),
      msg({ role: 'tool', toolName: 'read_file', toolPath: 'a.ts', content: 'RESULT read_file' }),
      msg({ role: 'tool', toolName: 'list_directory', toolPath: 'src', content: 'a.ts' }),
      msg({
        role: 'error',
        content: 'Не удалось отправить запрос.',
        errorRetryable: true,
      }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(groups.map((g) => g.type)).toEqual(['single', 'answer', 'single']);
    if (groups[1].type === 'answer') {
      expect(groups[1].unfinished).toBe(true);
      expect(groups[1].messages.map((m) => m.toolName)).toEqual(['read_file', 'list_directory']);
    }
  });
});

describe('isRetryableUserTurn', () => {
  it('allows retry when stop left the user message last', () => {
    const user = msg({ id: 'u1', role: 'user', content: 'task' });
    expect(isRetryableUserTurn([user], 'u1')).toBe(true);
  });

  it('allows retry when stop left unfinished assistant and tool steps', () => {
    const messages = [
      msg({ id: 'u1', role: 'user', content: 'task' }),
      msg({
        id: 'a1',
        role: 'assistant',
        content: '<thought>Run.</thought>\n<run_command command="ls"/>',
      }),
      msg({ id: 't1', role: 'tool', toolName: 'run_command', content: 'RESULT' }),
    ];
    expect(isRetryableUserTurn(messages, 'u1')).toBe(true);
  });

  it('does not retry a finished turn or an earlier user message', () => {
    const messages = [
      msg({ id: 'u1', role: 'user', content: 'first' }),
      msg({ id: 'a1', role: 'assistant', content: 'ok\n<done />', final: true }),
      msg({ id: 'u2', role: 'user', content: 'second' }),
    ];
    expect(isRetryableUserTurn(messages, 'u1')).toBe(false);
    expect(isRetryableUserTurn(messages, 'u2')).toBe(true);
  });

  it('leaves retry to the error card when the turn ended with an error', () => {
    const messages = [
      msg({ id: 'u1', role: 'user', content: 'task' }),
      msg({ id: 'a1', role: 'assistant', content: '<read_file path="a.ts"/>' }),
      msg({ id: 'e1', role: 'error', content: 'fail', errorRetryable: true }),
    ];
    expect(isRetryableUserTurn(messages, 'u1')).toBe(false);
  });
});

describe('formatHistoryFromGroups', () => {
  it('labels answer group as ответ and includes tool results inside', () => {
    const messages = [
      msg({ role: 'user', content: 'Add about' }),
      msg({
        role: 'assistant',
        content: 'Report\n<done />',
        final: true,
      }),
      msg({ role: 'tool', toolName: 'edit_file', content: 'RESULT edit' }),
    ];
    const groups = groupMessagesForDisplay(messages);
    const text = formatHistoryFromGroups(groups, (name) =>
      name === 'edit_file' ? 'Изменил файл' : name ?? 'tool',
    );
    expect(text).toContain('Вы:\nAdd about');
    expect(text).toContain('ответ:\nReport\n<done />');
    expect(text).toContain('Изменил файл:\nRESULT edit');
    expect(text).not.toMatch(/ИИ кодер/);
  });

  it('puts the error code under the error heading', () => {
    const groups = groupMessagesForDisplay([
      msg({
        role: 'error',
        content: '⏳ Слишком много запросов. Подождите немного и попробуйте снова.',
        errorStatus: 429,
        errorTraceId: 'tid-429',
      }),
    ]);
    const text = formatHistoryFromGroups(groups, (name) => name ?? 'tool');
    expect(text).toBe(
      'Ошибка:\nError code: tid-429\n⏳ Слишком много запросов. Подождите немного и попробуйте снова.',
    );
  });
});
