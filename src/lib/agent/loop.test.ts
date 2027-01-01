import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { agentStreamPhase, messages, chatMode, models, activeModelId } from '../stores/app';
import {
  activeChatSessionId,
  activeSessionId,
  createChatSession,
  patchSessionRun,
  readSessionMessages,
  readSessionMode,
  readSessionTokenUsage,
  recordSessionTokenUsage,
  resetChatSessions,
  sessionRunOf,
} from '../stores/chat-sessions';
import { cancelPlan, planState } from '../stores/plan';
import { normalizePlan } from '../stores/persist';
import { pendingIndexSearch } from '../stores/index-search';
import {
  advanceEditStreak,
  historyToModelMessages,
  icoderStepHeaders,
  isAgentBusy,
  isAgentRunning,
  isCancelPlanPrompt,
  isSuccessfulWriteOnlyStep,
  messagesNeedImage,
  retryAfterError,
  retryUserMessage,
  runAgent,
  runPlanExecution,
  stopSession,
  COMMAND_WAIT_EXTRA_STEPS,
  WRITE_FINISH_NUDGE_EN,
} from './loop';
import type { ChatMessage, LlmCallUsage, LlmModel } from '../types';
import { COMPACTION_INSTRUCTION_MARKER } from './context-budget';
import {
  advanceRepetition,
  formatLoopBreakWarning,
  formatLoopRefuse,
  LOOP_WARN_EN,
  repetitionAction,
  toolCallKey,
  toolStepFingerprint,
} from './step-ledger';
import { createProxyModel } from '../llm/provider';
import { describeImages } from '../llm/vision';
import { refreshTree, revealTreePath } from '../fs/store';
import { openFileTab } from '../fs/editor';
import { PHASE1_PLAN_SYSTEM_NOTE, PHASE2_EXECUTION_SYSTEM_NOTE } from './system-prompt';

const desktopEnv = vi.hoisted(() => ({ on: false }));
const pendingAgent = vi.hoisted(() => ({ command: '', polls: 0, varyOutput: false }));

vi.mock('../platform/detect', () => ({
  isDesktop: () => desktopEnv.on,
}));

vi.mock('../terminal/agent-run', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../terminal/agent-run')>();
  return {
    ...actual,
    peekPendingAgentCommand: () => pendingAgent.command,
    pendingAgentCommand: async () => pendingAgent.command || 'poll_command',
    cancelPendingAgentCommand: async () => {
      const command = pendingAgent.command;
      if (!command) return null;
      pendingAgent.command = '';
      return { command, cwd: '/proj' };
    },
    agentTerminalCwd: async () => '/proj',
    pollAgentCommand: async () => {
      pendingAgent.polls += 1;
      return {
        output: pendingAgent.varyOutput ? `tick ${pendingAgent.polls}` : '',
        stderr: `Command is still running after ${pendingAgent.polls * 30} seconds.`,
        cwd: '/proj',
        exitCode: 0,
        timedOut: false,
        truncated: false,
        stillRunning: true,
        elapsedSec: pendingAgent.polls * 30,
      };
    },
  };
});

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
}));

const editorState = vi.hoisted(() => ({
  files: [] as { path: string; content: string }[],
}));

vi.mock('../fs/store', () => ({
  getWorkspace: () => ({
    name: 'test-workspace',
    rootPath: '/proj',
    gitignore: null,
    exists: async (path: string) => disk.files.has(path),
    readFile: async (path: string) => {
      const body = disk.files.get(path);
      if (body == null) throw new Error(`missing ${path}`);
      return body;
    },
    writeFile: async (path: string, content: string) => {
      disk.files.set(path, content);
    },
    createFile: async (path: string, content: string) => {
      disk.files.set(path, content);
    },
  }),
  markChanged: vi.fn(),
  unmarkChanged: vi.fn(),
  unmarkChangedUnder: vi.fn(),
  refreshCloudDirtyFlag: vi.fn(),
  refreshTree: vi.fn(),
  revealTreePath: vi.fn(async () => {}),
  refreshTreeDir: vi.fn(async () => {}),
  refreshTreeAfterMove: vi.fn(async () => {}),
  refreshAfterPersistedFile: vi.fn(async () => {}),
  loadTreeBranch: vi.fn(async () => {}),
  dropTreeEntry: vi.fn(),
  captureTreeNode: vi.fn(() => null),
  withFileBusy: vi.fn(async (work: () => Promise<unknown>) => work()),
  withWorkspaceBusy: vi.fn(async (_message: string, work: () => Promise<unknown>) => work()),
  treeStore: { subscribe: (fn: (v: unknown) => void) => { fn([]); return () => {}; } },
  fsStore: { subscribe: (fn: (v: null) => void) => { fn(null); return () => {}; } },
  treeExpandedStore: { subscribe: (fn: (v: unknown) => void) => { fn(new Set()); return () => {}; } },
  projectRulesStore: {
    subscribe: (fn: (v: unknown) => void) => {
      fn({ globals: [], mdcRules: [] });
      return () => {};
    },
  },
}));

vi.mock('../fs/editor', () => ({
  getActiveFilePath: () => editorState.files[0]?.path ?? null,
  getActiveFilePaths: () => editorState.files.map((f) => f.path),
  getAllFileTabPaths: () => editorState.files.map((f) => f.path),
  openFiles: {
    subscribe: (fn: (v: unknown) => void) => {
      fn(editorState.files);
      return () => {};
    },
  },
  setOpenFileContent: (path: string, content: string) => {
    const hit = editorState.files.find((f) => f.path === path);
    if (hit) hit.content = content;
    else editorState.files.push({ path, content });
  },
  closePathsUnder: vi.fn(),
  remapOpenPaths: vi.fn(),
  openFileTab: vi.fn(async () => {}),
  ensurePlanTabOpen: vi.fn(),
  removePlanTab: vi.fn(),
  removeLegacyPlanTab: vi.fn(),
  focusPlanTab: vi.fn(),
  lockPlanSessionTab: vi.fn(),
  unlockPlanSessionTab: vi.fn(),
  isPlanSessionTabLocked: () => false,
  planTabId: (id: string) => `__plan__:${id}`,
  planTabSessionId: (p: string | null) =>
    typeof p === 'string' && p.startsWith('__plan__:') ? p.slice('__plan__:'.length) : null,
  PLAN_TAB: '__plan__',
  isPlanTab: (p: string | null) => typeof p === 'string' && (p === '__plan__' || p.startsWith('__plan__:')),
}));

vi.mock('../llm/provider', () => ({
  createProxyModel: vi.fn(async () => ({})),
}));

const retrieve = vi.hoisted(() => ({
  codeIndex: vi.fn(
    async (_query: string, _model: unknown, _onBusy?: (busy: boolean) => void) =>
      null as null | { block: string; paths: string[] },
  ),
}));

vi.mock('../embedding/retrieve', () => ({
  retrieveCodeIndex: (query: string, model: unknown, onBusy?: (busy: boolean) => void) =>
    retrieve.codeIndex(query, model, onBusy),
}));

const flushIndex = vi.hoisted(() => vi.fn(async (_sessionId: string) => {}));
vi.mock('../embedding/service', () => ({
  flushAgentIndex: (sessionId: string) => flushIndex(sessionId),
}));

const mockStreamText = vi.fn();
const mockGenerateText = vi.fn();
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: (...args: unknown[]) => mockStreamText(...args),
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

function fakeModel(overrides: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'test-model',
    name: 'Test Model',
    provider: 'icoder_lite',
    baseURL: 'https://llm.i-coder.internal/v1',
    modelId: '',
    apiKey: 'icoder',
    proxyUrl: '',
    contextWindow: null,
    ...overrides,
  };
}

async function* asyncChunks(chunks: string[]): AsyncGenerator<string> {
  for (const c of chunks) {
    yield c;
  }
}

describe('historyToModelMessages', () => {
  beforeEach(() => {
    messages.set([]);
  });

  it('filters out system, error, and internal nudge/blocked tool messages', () => {
    messages.set([
      { id: '1', role: 'system', content: 'system prompt', createdAt: 1 },
      { id: '2', role: 'user', content: 'hello', createdAt: 2 },
      { id: '3', role: 'tool', toolName: 'nudge', content: 'Ты не завершил <done />', createdAt: 3 },
      { id: '4', role: 'tool', toolName: 'plan_write_blocked', content: 'Ошибка редактирования', createdAt: 4 },
      { id: '5', role: 'tool', toolName: 'list_directory', content: '["file.txt"]', createdAt: 5 },
      { id: '6', role: 'assistant', content: 'Here is the file', createdAt: 6 },
      { id: '7', role: 'error', content: 'Something failed', createdAt: 7 },
    ] as ChatMessage[]);

    const result = historyToModelMessages();
    expect(result).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'user', content: '["file.txt"]' },
      { role: 'assistant', content: 'Here is the file' },
    ]);
  });

  it('keeps loop refuse and warnings for the next model turn', () => {
    messages.set([
      { id: '1', role: 'user', content: 'install', createdAt: 1 },
      { id: '2', role: 'assistant', content: '<poll_command/>', createdAt: 2 },
      {
        id: '3',
        role: 'tool',
        toolName: 'loop_refuse',
        content: 'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop',
        createdAt: 3,
      },
      {
        id: '4',
        role: 'tool',
        toolName: 'loop_warn',
        content: 'That call returned the same result again.',
        createdAt: 4,
      },
    ] as ChatMessage[]);

    expect(historyToModelMessages()).toEqual([
      { role: 'user', content: 'install' },
      { role: 'assistant', content: '<poll_command/>' },
      { role: 'user', content: 'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop' },
      { role: 'user', content: 'That call returned the same result again.' },
    ]);
  });

  it('replaces history before the latest context tag and keeps the reply after it', () => {
    messages.set([
      { id: '1', role: 'user', content: 'OLD', createdAt: 1 },
      { id: '2', role: 'assistant', content: 'stale summary', createdAt: 2 },
      {
        id: '3',
        role: 'assistant',
        content: '<context_tag>\nKept the auth decision.\n</context_tag>\n<thought>hi</thought>',
        createdAt: 3,
      },
      { id: '4', role: 'user', content: 'next', createdAt: 4 },
    ] as ChatMessage[]);

    expect(historyToModelMessages()).toEqual([
      { role: 'user', content: '<context_tag>\nKept the auth decision.\n</context_tag>' },
      { role: 'assistant', content: '<thought>hi</thought>' },
      { role: 'user', content: 'next' },
    ]);
  });

  it('strips legacy code_index previews from old user messages', () => {
    messages.set([
      { id: '1', role: 'user', content: 'Вопрос\n\n<code_index>\nold\n</code_index>', createdAt: 1 },
      { id: '2', role: 'assistant', content: 'Ответ', createdAt: 2 },
    ] as ChatMessage[]);

    expect(historyToModelMessages()).toEqual([
      { role: 'user', content: 'Вопрос' },
      { role: 'assistant', content: 'Ответ' },
    ]);
  });

  it('sends image parts as OpenAI image content with high detail', () => {
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    messages.set([
      {
        id: '1',
        role: 'user',
        content: 'что на скриншоте',
        parts: [{ type: 'image', url }],
        createdAt: 1,
      },
      {
        id: '2',
        role: 'user',
        content: '',
        parts: [{ type: 'image', url }],
        createdAt: 2,
      },
    ] as ChatMessage[]);

    const result = historyToModelMessages();
    expect(result).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'что на скриншоте' },
          {
            type: 'image',
            image: url,
            providerOptions: { openai: { imageDetail: 'high' } },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'image',
            image: url,
            providerOptions: { openai: { imageDetail: 'high' } },
          },
        ],
      },
    ]);
    expect(messagesNeedImage(result)).toBe(true);
  });

  it('keeps a captioned screenshot out of the main model payload', () => {
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    messages.set([
      {
        id: '1',
        role: 'user',
        content: 'почему кнопка уехала\n\n[Системное дополнение: Кнопка перекрывает поле.]',
        imageDelivery: 'caption',
        parts: [
          { type: 'text', text: 'почему кнопка уехала' },
          { type: 'image', url },
        ],
        createdAt: 1,
      },
    ] as ChatMessage[]);

    const result = historyToModelMessages();
    expect(result).toEqual([
      {
        role: 'user',
        content: 'почему кнопка уехала\n\n[Системное дополнение: Кнопка перекрывает поле.]',
      },
    ]);
    expect(messagesNeedImage(result)).toBe(false);
  });

  it('drops the planning draft once execution already carries the plan', () => {
    const result = historyToModelMessages([
      { id: '1', role: 'user', content: 'Создай блог с нуля', createdAt: 1 },
      { id: '2', role: 'assistant', content: '# План\n- [ ] docker', createdAt: 2 },
      {
        id: '3',
        role: 'user',
        content: 'Исходная задача: блог\n# План\n- [ ] docker',
        displayContent: 'Выполни план',
        createdAt: 3,
      },
      { id: '4', role: 'assistant', content: '<create_file path="main.go"/>', createdAt: 4 },
    ] as ChatMessage[]);

    expect(result.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(result[0].content).toContain('Исходная задача');
    expect(result[0].content).not.toContain('Создай блог');
  });

  it('folds old bulky command output and keeps the latest ones', () => {
    const command = (id: string, body: string): ChatMessage => ({
      id,
      role: 'tool',
      toolName: 'run_command',
      content: [
        '<tool_response>',
        `  <command>docker ${id}</command>`,
        '  <cwd>/proj</cwd>',
        '  <exit_code>1</exit_code>',
        `  <stdout><![CDATA[${body}]]></stdout>`,
        '  <stderr><![CDATA[]]></stderr>',
        '</tool_response>',
      ].join('\n'),
      createdAt: Number(id),
    });
    const bulky = 'Z'.repeat(5_000);
    const result = historyToModelMessages([
      command('1', bulky),
      command('2', bulky),
      command('3', 'short'),
      command('4', bulky),
      command('5', bulky),
      command('6', bulky),
      command('7', bulky),
      command('8', bulky),
    ]);

    expect(result[0].content).toContain('[старый вывод свёрнут]');
    expect(result[0].content).toContain('<command>docker 1</command>');
    expect(result[0].content).toContain('<cwd>/proj</cwd>');
    expect(result[0].content).toContain('<exit_code>1</exit_code>');
    expect(result[0].content).not.toContain('Z'.repeat(5_000));
    expect(result[1].content).toContain('[старый вывод свёрнут]');
    expect(result[2].content).toContain('short');
    expect(result[5].content).toContain('[старый вывод свёрнут]');
    expect(result[6].content).toContain('Z'.repeat(5_000));
    expect(result[7].content).toContain('Z'.repeat(5_000));
  });

  it('keeps six bulky file reads and folds the older ones', () => {
    const read = (id: string): ChatMessage => ({
      id,
      role: 'tool',
      toolName: 'read_file',
      toolPath: `f${id}.ts`,
      content: `РЕЗУЛЬТАТ read_file для f${id}.ts:\n\n${'R'.repeat(5_000)}`,
      createdAt: Number(id),
    });
    const result = historyToModelMessages(['1', '2', '3', '4', '5', '6', '7', '8'].map(read));
    expect(result[0].content).toContain('[старый вывод свёрнут]');
    expect(result[1].content).toContain('[старый вывод свёрнут]');
    expect(result[2].content).toContain('R'.repeat(5_000));
    expect(result[7].content).toContain('R'.repeat(5_000));
  });

  it('folds old create_file and edit_file bodies and keeps the latest four writes', () => {
    const body = 'export const x = 1;\n'.repeat(40);
    const write = (id: string, content: string): ChatMessage => ({
      id,
      role: 'assistant',
      content,
      createdAt: Number(id),
    });
    const big = (id: string, tag: 'create_file' | 'edit_file') =>
      write(id, `<thought>файл</thought>\n<${tag} path="src/${id}.ts">\n${body}</${tag}>`);
    const result = historyToModelMessages([
      write('1', '<create_file path="src/tiny.ts">\nexport {}\n</create_file>'),
      big('2', 'edit_file'),
      big('3', 'create_file'),
      big('4', 'create_file'),
      big('5', 'create_file'),
      big('6', 'create_file'),
    ]);
    expect(result[0].content).toContain('export {}');
    expect(result[0].content).not.toContain('свёрнуто');
    expect(result[1].content).toContain(
      '[содержимое файла src/2.ts (~40 строк) свёрнуто; при необходимости используй read_file]',
    );
    expect(result[1].content).not.toContain('export const x = 1;');
    expect(result[2].content).toContain('export const x = 1;');
    expect(result[5].content).toContain('export const x = 1;');
  });
});

describe('identical tool steps', () => {
  it('warns on the second identical result, asks to break on the third, and stops on the fourth', () => {
    const snap = [
      {
        toolName: 'browser_snapshot',
        content:
          'РЕЗУЛЬТАТ browser_snapshot url="http://localhost:3001/":\n\nинтерактивных элементов не видно\n\nlogs: новых записей нет',
      },
    ];
    const key = toolStepFingerprint(snap);
    const first = advanceRepetition(null, key);
    const second = advanceRepetition(first, key);
    const third = advanceRepetition(second, key);
    const fourth = advanceRepetition(third, key);
    expect(repetitionAction(first?.streak ?? 0)).toBe('ok');
    expect(repetitionAction(second?.streak ?? 0)).toBe('warn');
    expect(repetitionAction(third?.streak ?? 0)).toBe('break');
    expect(repetitionAction(fourth?.streak ?? 0)).toBe('stop');
    expect(advanceRepetition(fourth, '')).toBeNull();
    expect(
      advanceRepetition(fourth, toolStepFingerprint([{ toolName: 'read_file', path: 'a.ts', content: 'other' }]))
        ?.streak,
    ).toBe(1);
    expect(toolCallKey([{ toolName: 'read_file', path: 'a.js' }])).toBe(
      toolCallKey([{ toolName: 'read_file', path: 'a.js' }]),
    );
    expect(toolCallKey([{ toolName: 'read_file', path: 'a.js' }])).not.toBe(
      toolCallKey([{ toolName: 'read_file', path: 'b.js' }]),
    );
  });
});

describe('icoderStepHeaders', () => {
  it('sets X-ICoder-Need-Image when the request contains an image', () => {
    expect(icoderStepHeaders({ icoder: true, needImage: true })).toEqual({
      'X-ICoder-Need-Image': '1',
    });
    expect(icoderStepHeaders({ icoder: true, needImage: false })).toBeUndefined();
    expect(icoderStepHeaders({ icoder: false, needImage: true })).toBeUndefined();
  });
});

describe('write-only finish nudge', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
  });

  it('treats successful writes without reads as a finish step', () => {
    expect(
      isSuccessfulWriteOnlyStep(
        [{ type: 'edit_file' }],
        [{ toolName: 'edit_file', content: 'РЕЗУЛЬТАТ edit_file для a.js: OK, применено 1 hunk(s), файл ~1 строк.' }],
      ),
    ).toBe(true);
    expect(
      isSuccessfulWriteOnlyStep(
        [{ type: 'edit_file' }, { type: 'read_file' }],
        [{ toolName: 'edit_file', content: 'OK' }],
      ),
    ).toBe(false);
  });

  it('sends a full file view on the sixth consecutive edit, then returns to hunks', () => {
    const ok = (n: number) => ({
      toolName: 'edit_file',
      path: 'js/level.js',
      content: `<tool_output>\nChanges: +${n}, -0\n</tool_output>`,
    });
    let streak: { path: string; count: number } | null = null;
    const kinds: string[] = [];
    for (let i = 1; i <= 7; i++) {
      const step = advanceEditStreak(streak, [ok(i)]);
      streak = step.streak;
      kinds.push(step.fullViewIndexes.length ? 'full' : 'hunk');
    }
    expect(kinds).toEqual(['hunk', 'hunk', 'hunk', 'hunk', 'hunk', 'full', 'hunk']);
    expect(advanceEditStreak({ path: 'js/level.js', count: 3 }, [])).toEqual({
      streak: null,
      fullViewIndexes: [],
    });
  });

  it('feeds a short ack and finish nudge instead of the rewritten file', async () => {
    const path = 'js/level.js';
    const original = 'UNIQUE_BODY_TOKEN = 1;\n';
    disk.files.set(path, original);
    editorState.files.push({ path, content: original });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Правлю коллизии.</thought>\n',
        `<edit_file path="${path}">\n`,
        '<<<<<<< SEARCH\n',
        'UNIQUE_BODY_TOKEN = 1;\n',
        '=======\n',
        'UNIQUE_BODY_TOKEN = 2;\n',
        '>>>>>>> REPLACE\n',
        '</edit_file>',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('почини тряску', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const next = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    const lastUser = [...next].reverse().find((m) => m.role === 'user');
    expect(lastUser?.content).toContain('Applied Diff Hunk:');
    expect(lastUser?.content).toContain(WRITE_FINISH_NUDGE_EN);
    const ide = next.find((m) => m.role === 'user' && m.content.includes('<ide_context>'));
    expect(ide?.content).toContain('js/level.js');
    expect(ide?.content).not.toContain('UNIQUE_BODY_TOKEN');
  });

  it('does not finish on done with writes and feeds the write result to the next step', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Создам hello.php.</thought>\n',
        '<create_file path="hello.php">',
        '<?php\necho "Hello";\n',
        '</create_file>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Отчёт.</thought>\nСоздан hello.php с выводом Hello.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('создай hello.php', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const next = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    const lastUser = [...next].reverse().find((m) => m.role === 'user');
    expect(lastUser?.content).toContain('hello.php');
    const ui = get(messages).filter((m) => m.role === 'assistant');
    expect(ui[0]?.final).toBeUndefined();
    expect(ui[1]?.final).toBe(true);
    expect(ui[1]?.content).toContain('Создан hello.php');
  });

  it('drops an invented tool_response before the reply is stored or parsed', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Проверяю.</thought>\n<run_command>ls</run_command>\n',
        '<tool_response><exit_code>0</exit_code></tool_response>\n<run_command>pwd</run_command>',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Дальше.</thought>\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('проверь каталог', { onError: vi.fn(), onStreaming: vi.fn() });

    const stored = get(messages).filter((m) => m.role === 'assistant');
    expect(stored[0]?.content).toContain('<run_command>ls</run_command>');
    expect(stored[0]?.content).not.toContain('<tool_response>');
    expect(stored[0]?.content).not.toContain('pwd');
    const tools = get(messages).filter((m) => m.role === 'tool' && m.toolName === 'run_command');
    expect(tools).toHaveLength(1);
  });
});

describe('file tree refresh after an agent run', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    vi.mocked(refreshTree).mockClear();
    vi.mocked(revealTreePath).mockClear();
    vi.mocked(openFileTab).mockClear();
  });

  it('refreshes the whole tree once after a run that created a file', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Создам файл в новой папке.</thought>\n',
        '<create_file path="newdir/file.ts">',
        'export const a = 1;\n',
        '</create_file>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nСоздан newdir/file.ts.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('создай newdir/file.ts', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(refreshTree).toHaveBeenCalledTimes(1);
    expect(revealTreePath).not.toHaveBeenCalled();
    expect(openFileTab).not.toHaveBeenCalled();
  });

  it('does not reveal anything after a run that only edited an existing file', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    editorState.files.push({ path: 'a.js', content: 'const a = 1;\n' });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Правлю.</thought>\n',
        '<edit_file path="a.js">\n',
        '<<<<<<< SEARCH\n',
        'const a = 1;\n',
        '=======\n',
        'const a = 2;\n',
        '>>>>>>> REPLACE\n',
        '</edit_file>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nГотово.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('поменяй a.js', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(refreshTree).toHaveBeenCalledTimes(1);
    expect(revealTreePath).not.toHaveBeenCalled();
  });

  it('does not refresh the whole tree after a read-only run', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Ответ без правок.</thought>\nГотово.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('что в a.js', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(refreshTree).not.toHaveBeenCalled();
  });
});

describe('agent run with done and code index preview', () => {
  const hooks = () => ({ onError: vi.fn(), onStreaming: vi.fn() });
  const reply = (text: string) => ({
    textStream: asyncChunks([text]),
    response: Promise.resolve(null),
    finishReason: Promise.resolve('stop'),
  });

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    retrieve.codeIndex.mockReset();
    retrieve.codeIndex.mockResolvedValue(null);
  });

  it('continues after read_file with done and returns the read result to the model', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    mockStreamText.mockReturnValueOnce(
      reply('<thought>Читаю файл.</thought>\n<read_file path="a.js"/>\n<done />'),
    );
    mockStreamText.mockReturnValueOnce(reply('<thought>Готово.</thought>\nФайл a.js прочитан.\n<done />'));

    await runAgent('что в a.js', hooks());

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const next = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    const lastUser = [...next].reverse().find((m) => m.role === 'user');
    expect(lastUser?.content).toContain('РЕЗУЛЬТАТ read_file для a.js');
    expect(lastUser?.content).toContain('const a = 1;');
    const ui = get(messages).filter((m) => m.role === 'assistant');
    expect(ui[0]?.final).toBeUndefined();
    expect(ui[1]?.final).toBe(true);
  });

  it('warns on the second identical read, refuses the fourth, and stops if the model repeats', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    const read = '<thought>Снова.</thought>\n<read_file path="a.js"/>';
    mockStreamText.mockImplementation(() => reply(read));

    await runAgent('что в a.js', hooks());

    expect(mockStreamText).toHaveBeenCalledTimes(5);
    const third = mockStreamText.mock.calls[2][0].messages as { role: string; content: string }[];
    const warned = [...third].reverse().find((m) => m.role === 'user');
    expect(warned?.content).toContain(LOOP_WARN_EN);
    const fourth = mockStreamText.mock.calls[3][0].messages as { role: string; content: string }[];
    const broken = [...fourth].reverse().find((m) => m.role === 'user');
    expect(broken?.content).toContain(
      formatLoopBreakWarning([{ toolName: 'read_file', path: 'a.js' }], false),
    );
    const fifth = mockStreamText.mock.calls[4][0].messages as { role: string; content: string }[];
    const refused = [...fifth].reverse().find((m) => m.role === 'user');
    expect(refused?.content).toContain(
      formatLoopRefuse([{ toolName: 'read_file', path: 'a.js' }], false),
    );
    const tools = get(messages).filter((m) => m.role === 'tool' && m.toolName === 'read_file');
    expect(tools).toHaveLength(3);
    expect(tools.every((m) => !m.content.startsWith('Error'))).toBe(true);
    expect(get(messages).filter((m) => m.role === 'tool' && m.toolName === 'loop_warn').length).toBeGreaterThan(0);
    expect(get(messages).filter((m) => m.role === 'tool' && m.toolName === 'loop_refuse')).toHaveLength(2);
    const errors = get(messages).filter((m) => m.role === 'error');
    expect(errors.at(-1)?.content).toContain('actions looped (2 of 2)');
  });

  it('executes a different call after the loop warning instead of stopping', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    disk.files.set('b.js', 'const b = 2;\n');
    const readA = '<thought>Снова.</thought>\n<read_file path="a.js"/>';
    mockStreamText
      .mockReturnValueOnce(reply(readA))
      .mockReturnValueOnce(reply(readA))
      .mockReturnValueOnce(reply(readA))
      .mockReturnValueOnce(reply('<thought>Другой файл.</thought>\n<read_file path="b.js"/>'))
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nПрочитал b.js.\n<done />'));

    await runAgent('что в файлах', hooks());

    expect(mockStreamText).toHaveBeenCalledTimes(5);
    const tools = get(messages).filter((m) => m.role === 'tool' && m.toolName === 'read_file');
    expect(tools.map((m) => m.toolPath)).toEqual(['a.js', 'a.js', 'a.js', 'b.js']);
    expect(tools.every((m) => !m.content.startsWith('Error'))).toBe(true);
    expect(get(messages).some((m) => m.role === 'error' && m.stepLimit)).toBe(false);
    expect(get(messages).some((m) => m.role === 'assistant' && m.final)).toBe(true);
  });

  it('sends the code index only in the current request, not in session content or the next turn', async () => {
    retrieve.codeIndex.mockResolvedValueOnce({
      block: '<code_index>\nThese are file outlines.\na.js#0\nL1 const a\n</code_index>',
      paths: ['a.js'],
    });
    mockStreamText.mockImplementationOnce(() => {
      expect(sessionRunOf(activeSessionId()).codeIndexBlock).toContain('<code_index>');
      return reply('<thought>Ок.</thought>\n<done />');
    });
    await runAgent('вопрос про a', hooks());

    const first = mockStreamText.mock.calls[0][0].messages as { role: string; content: string }[];
    expect(first.some((m) => m.role === 'user' && m.content.includes('<code_index>'))).toBe(true);

    const stored = readSessionMessages(activeSessionId()).filter((m) => m.role === 'user');
    expect(stored[0]?.content).toBe('вопрос про a');
    expect(stored[0]).not.toHaveProperty('codeIndexBlock');
    expect(stored.some((m) => m.content.includes('<code_index>'))).toBe(false);
    expect(sessionRunOf(activeSessionId()).codeIndexBlock ?? null).toBeNull();

    mockStreamText.mockReturnValueOnce(reply('<thought>Ок.</thought>\n<done />'));
    await runAgent('второй вопрос', hooks());

    const second = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    expect(second.some((m) => m.content.includes('<code_index>'))).toBe(false);
    expect(historyToModelMessages().some((m) => m.content.includes('<code_index>'))).toBe(false);
  });

  it('shows the user message and the search indicator while the code index search is pending', async () => {
    let finishSearch!: (value: null) => void;
    retrieve.codeIndex.mockImplementationOnce(
      (_query, _model, onBusy) =>
        new Promise<null>((resolve) => {
          // Mirrors searchCodeIndex: busy goes on before the first request and off after it settles.
          onBusy?.(true);
          finishSearch = (value) => {
            onBusy?.(false);
            resolve(value);
          };
        }),
    );
    mockStreamText.mockReturnValueOnce(reply('<thought>Ок.</thought>\n<done />'));

    const run = runAgent('пока ищем', hooks());
    await vi.waitFor(() => expect(retrieve.codeIndex).toHaveBeenCalled());

    const pending = readSessionMessages(activeSessionId()).filter((m) => m.role === 'user');
    expect(pending.map((m) => m.content)).toEqual(['пока ищем']);
    expect(Object.keys(get(pendingIndexSearch))).toEqual([pending[0]?.id]);

    finishSearch(null);
    await run;
    const done = readSessionMessages(activeSessionId()).filter((m) => m.role === 'user');
    expect(done).toHaveLength(1);
    expect(done[0]?.content).toBe('пока ищем');
    expect(get(pendingIndexSearch)).toEqual({});
  });
});

describe('runAgent in plan mode', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('plan');
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
  });

  it('prefixes the plan request with the phase 1 note and merges the ide snapshot', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Составляю план.</thought>\n',
        '- [ ] CREATE (Файл: `auth.ts`): Создать авторизацию\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Создай авторизацию', { onError: vi.fn(), onStreaming: vi.fn() });

    const sent = mockStreamText.mock.calls[0][0].messages as { role: string; content: string }[];
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i - 1].role === 'user' && sent[i].role === 'user').toBe(false);
    }
    const user = sent.find((msg) => msg.content.includes('Создай авторизацию'));
    expect(user?.content).toContain(PHASE1_PLAN_SYSTEM_NOTE);
    expect(user?.content).toContain('<ide_context>');
    const ui = get(messages).find((msg) => msg.role === 'user');
    expect(ui?.displayContent).toBe('Создай авторизацию');
    expect(ui?.content).toContain(PHASE1_PLAN_SYSTEM_NOTE);
    expect(ui?.content).not.toContain('[CURRENT PLAN]');
  });

  it('sends the current plan on a follow-up and hides it from the chat bubble', async () => {
    planState.set({
      markdown: '### Админка\n- [ ] Описать GET /api/admin/users',
      tasks: [],
      status: 'ready',
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Дополняю план.</thought>\n',
        '### Админка\n',
        '- [ ] Описать GET /api/admin/users\n',
        '- [ ] Описать POST /api/admin/users\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('В план добавь создание пользователя', { onError: vi.fn(), onStreaming: vi.fn() });

    const sent = mockStreamText.mock.calls[0][0].messages as { role: string; content: string }[];
    const user = sent.find((msg) => msg.content.includes('В план добавь создание пользователя'));
    expect(user?.content).toContain('[CURRENT PLAN]');
    expect(user?.content).toContain('GET /api/admin/users');
    expect(user?.content).toContain('FULL updated plan');
    const ui = get(messages).find((msg) => msg.role === 'user');
    expect(ui?.displayContent).toBe('В план добавь создание пользователя');
    expect(ui?.displayContent ?? '').not.toContain('[CURRENT PLAN]');
    expect(ui?.content).toContain('[CURRENT PLAN]');
    expect(get(planState)?.markdown).toContain('POST /api/admin/users');
    expect(get(planState)?.status).toBe('ready');
  });

  it('merges a follow-up nudge into the previous user turn', async () => {
    chatMode.set('agent');
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Смотрю корень.</thought>\n<list_directory path=""/>']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('создай игру', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const second = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    for (let i = 1; i < second.length; i++) {
      expect(second[i - 1].role === 'user' && second[i].role === 'user').toBe(false);
    }
    const task = second.find((msg) => msg.content.includes('создай игру'));
    expect(task?.content).toContain('<ide_context>');
    expect(second.at(-1)?.content).toContain('list_directory');
  });

  it('halts immediately on write actions without re-prompting the model', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Writing code.</thought>\n',
        '<create_file path="src/index.php">echo 1;</create_file>',
      ]),
      response: Promise.resolve(null),
    });

    const hooks = {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    };

    await runAgent('Create index.php', hooks);

    // Should only have called streamText once (no re-prompt)
    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(mockStreamText).toHaveBeenCalledTimes(1);

    const msgs = get(messages);
    const lastMsg = msgs[msgs.length - 1];
    expect(lastMsg.role).toBe('error');
    expect(lastMsg.content).toContain('Editing is unavailable in plan mode');
  });

  it('sends continue prompt for incomplete checklist and completes when done is emitted', async () => {
    // Step 1: Model outputs part of the checklist without <done />
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '### Этап 1\n',
        '- [ ] CREATE (Файл: `src/bootstrap.php`): Init app\n',
        '- [ ] CREATE (Файл: `public/index.php`): Front controller\n',
      ]),
      response: Promise.resolve(null),
    });

    // Step 2: Model continues the checklist and emits <done />
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '### Этап 2\n',
        '- [ ] CREATE (Файл: `src/User.php`): User model\n\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
    });

    const hooks = {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    };

    await runAgent('Write PHP API service', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(2);

    // Second call should have included the continue nudge
    const secondCallMessages = mockStreamText.mock.calls[1][0].messages;
    const lastUserMsg = secondCallMessages[secondCallMessages.length - 1];
    expect(lastUserMsg.content).toContain('The plan is incomplete (no <done />). Continue the checklist');

    // Continue nudge stays in history for copy, as internal loop feedback.
    const chatMsgs = get(messages);
    expect(
      chatMsgs.some((m) => m.role === 'tool' && m.toolName === 'nudge' && m.content.includes('plan is incomplete')),
    ).toBe(true);

    // Plan state must contain combined tasks from both steps
    const plan = get(planState);
    expect(plan?.status).toBe('ready');
    expect(plan?.tasks.length).toBe(3);
  });

  it('retries a done reply that has no checklist and then accepts the plan', async () => {
    vi.mocked(createProxyModel).mockClear();
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Корень пустой. Планирую создать игру.</thought>\n<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План.</thought>\n',
        '- [ ] CREATE (`index.html`): Страница с canvas.\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Сделай игру', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(createProxyModel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createProxyModel).mock.calls[0][1]).toBe('plan');
    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const retryMessages = mockStreamText.mock.calls[1][0].messages;
    expect(retryMessages[retryMessages.length - 1].content).toContain('plain text after </thought>');
    expect(get(messages).some((m) => m.content.includes('Плана нету'))).toBe(false);

    const assistants = get(messages).filter((m) => m.role === 'assistant');
    expect(assistants[0]?.final).toBeUndefined();
    expect(assistants[1]?.final).toBe(true);

    const plan = get(planState);
    expect(plan?.status).toBe('ready');
    expect(plan?.tasks).toHaveLength(1);
    expect(plan?.tasks[0].filePath).toBe('index.html');
  });

  it('stops on clarifying questions without nudging for a checklist', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Выбор нельзя вычитать из проекта.</thought>\n',
        '<plan_questions>\n',
        '  <question id="q1">\n',
        '    <prompt>Какой объём нужен: прототип или полная версия?</prompt>\n',
        '    <option>Прототип</option>\n',
        '    <option>Полная версия</option>\n',
        '  </question>\n',
        '</plan_questions>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Сделай игру', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(1);
    const sent = mockStreamText.mock.calls.flatMap((call) => call[0].messages as { content: string }[]);
    expect(sent.some((m) => String(m.content).includes('Плана нету'))).toBe(false);

    const assistants = get(messages).filter((m) => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.final).toBe(true);

    const plan = get(planState);
    expect(plan?.status).toBe('drafting');
    expect(plan?.tasks ?? []).toEqual([]);
    expect(plan?.questions).toEqual([
      {
        id: 'q1',
        prompt: 'Какой объём нужен: прототип или полная версия?',
        options: ['Прототип', 'Полная версия'],
      },
    ]);
  });

  it('does not mark a checklist ready while plan questions are present', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План.</thought>\n',
        '- [ ] CREATE (`index.html`): Страница.\n',
        '<plan_questions>\n',
        '  <question id="q1"><prompt>Нужен ли холст?</prompt><option>Да</option><option>Нет</option></question>\n',
        '</plan_questions>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Сделай игру', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    const plan = get(planState);
    expect(plan?.status).toBe('drafting');
    expect(plan?.tasks).toHaveLength(1);
    expect(plan?.questions?.[0]?.prompt).toBe('Нужен ли холст?');
  });

  it('sends survey answers back so the model can complete the plan', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План.</thought>\n',
        '- [ ] CREATE (`index.html`): Страница.\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent(
      'Ответы на уточняющие вопросы. Дополни план после этих уточнений и выдай полный обновлённый план.\n\n1. Нужен ли холст?\nДа',
      {
        onError: vi.fn(),
        onStreaming: vi.fn(),
      },
    );

    const sent = mockStreamText.mock.calls[0][0].messages as { content: string }[];
    expect(sent.some((m) => String(m.content).includes('Дополни план после этих уточнений'))).toBe(
      true,
    );
    expect(get(planState)?.status).toBe('ready');
  });

  it('still asks for a checklist when done prose has no question', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План.</thought>\nЗадача — страница с холстом.\n<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План.</thought>\n- [ ] CREATE (`index.html`): Страница.\n<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Сделай игру', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    expect(mockStreamText.mock.calls[1][0].messages.at(-1).content).toContain(
      'plain text after </thought>',
    );
  });

  it('stops with an error when a done reply stays empty after retries', async () => {
    const emptyDone = () => ({
      textStream: asyncChunks(['<thought>Корень пустой.</thought>\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText
      .mockReturnValueOnce(emptyDone())
      .mockReturnValueOnce(emptyDone())
      .mockReturnValueOnce(emptyDone());

    await runAgent('Сделай игру', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(3);
    expect(mockStreamText.mock.calls[1][0].messages.at(-1).content).toContain(
      'plain text after </thought>',
    );
    expect(mockStreamText.mock.calls[2][0].messages.at(-1).content).toContain(
      'plain text after </thought>',
    );

    const msgs = get(messages);
    expect(msgs.some((m) => m.role === 'assistant' && m.final)).toBe(false);
    expect(msgs.at(-1)?.role).toBe('error');
    expect(msgs.at(-1)?.content).toContain('the plan was not finished');
    expect(get(planState)?.status).not.toBe('ready');
    expect(get(planState)?.tasks ?? []).toEqual([]);
  });

  it('continues instead of accepting a length-truncated protocol response', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '### Этап 1\n',
        '- [ ] CREATE (Файл: `main.go`): Create app\n',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('length'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>План завершён.</thought>\n',
        '- [ ] CREATE (`main.go`): Create app\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Write plan', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const retryMessages = mockStreamText.mock.calls[1][0].messages;
    expect(retryMessages[retryMessages.length - 1].content).toContain(
      'hit the model token limit and was truncated',
    );
  });

  it('retries an empty length response without disable-thinking headers', async () => {
    const m = fakeModel({ provider: 'icoder_lite' });
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('length'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<thought>Готово.</thought>\n',
        '- [ ] CREATE (`main.go`): Create app\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('Write plan', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    expect(mockStreamText.mock.calls[0][0].headers).toBeUndefined();
    expect(mockStreamText.mock.calls[1][0].headers).toBeUndefined();
  });

  it('does not disable thinking for a short abstract request', async () => {
    const m = fakeModel({ provider: 'icoder_lite' });
    models.set([m]);
    activeModelId.set(m.id);
    chatMode.set('agent');
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Уточню запрос.</thought>\nЧто именно правим?\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('сделай хорошо и без ошибок', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(mockStreamText.mock.calls[0][0].headers).toBeUndefined();
  });

  it('retries an empty completed response and breaks with 502 on limit', async () => {
    // Return empty completed responses (the model emitted no final content).
    mockStreamText.mockReturnValue({
      textStream: asyncChunks(['']),
      response: Promise.resolve(null),
    });

    const hooks = {
      onError: vi.fn(),
      onStreaming: vi.fn(),
    };

    await runAgent('Write plan', hooks);

    // Initial attempt + 2 retries = 3 calls
    expect(mockStreamText).toHaveBeenCalledTimes(3);
    const retryMessages = mockStreamText.mock.calls[1][0].messages;
    expect(retryMessages[retryMessages.length - 1].content).toContain(
      'contained only internal reasoning',
    );

    // Should stop with a model/upstream empty-response error, not a timeout.
    const msgs = get(messages);
    const lastMsg = msgs[msgs.length - 1];
    expect(lastMsg.role).toBe('error');
    expect(lastMsg.errorStatus).toBe(502);

    // Nudge stays in history for copy, but it is loop feedback rather than a tool result.
    expect(msgs.some((m) => m.role === 'tool' && m.toolName === 'nudge')).toBe(true);
  });

  it('executes a plan with the original user request, without assistant dumps or failed copies', async () => {
    messages.set([
      { id: 'old-user', role: 'user', content: 'old question', createdAt: 1 },
      { id: 'old-assistant', role: 'assistant', content: 'old answer', createdAt: 2 },
      {
        id: 'failed-execution',
        role: 'user',
        content: 'Выполни следующий план изменений\n\nold plan copy',
        createdAt: 3,
      },
    ] as ChatMessage[]);
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\n<done />']),
      response: Promise.resolve(null),
    });

    await runPlanExecution('- [ ] CREATE (Файл: `main.go`): Create app.', {
      onError: vi.fn(),
      onStreaming: vi.fn(),
      confirmDangerous: vi.fn(async () => true),
      openFile: vi.fn(),
    });

    expect(mockStreamText).toHaveBeenCalledTimes(1);
    const sent = mockStreamText.mock.calls[0][0].messages;
    const serialized = JSON.stringify(sent);
    expect(serialized).toContain(PHASE2_EXECUTION_SYSTEM_NOTE);
    expect(serialized).toContain('CREATE (Файл: `main.go`)');
    expect(serialized).toContain('old question');
    expect(serialized).toContain('Исходная задача пользователя');
    expect(serialized).not.toContain('old answer');
    expect(serialized).not.toContain('old plan copy');
    const system = mockStreamText.mock.calls[0][0].system as string;
    expect(system).toContain('start_stage');
    expect(system).toContain('<complete_stage');
  });

  it('marks stage tasks in progress on start_stage and done on complete_stage', async () => {
    const markdown = [
      '### Этап 1: Подготовка',
      '- [ ] MODIFY (Файл: `src/App.php`): Подключить Foo.',
      '- [ ] MODIFY (Файл: `src/Foo.php`): Добавить метод.',
    ].join('\n');
    const { parsePlanTasks } = await import('./plan-checklist');
    planState.set({
      markdown,
      tasks: parsePlanTasks(markdown),
      status: 'ready',
    });
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<start_stage name="Этап 1: Подготовка"/>\n',
        '<thought>Начинаю этап.</thought>\n',
        '<complete_stage name="Этап 1: Подготовка"/>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
    });

    let sawInProgress = false;
    await runPlanExecution(markdown, {
      onError: vi.fn(),
      onStreaming: () => {
        const tasks = get(planState)?.tasks ?? [];
        if (tasks.some((t) => t.progress === 'in_progress')) sawInProgress = true;
      },
      confirmDangerous: vi.fn(async () => true),
      openFile: vi.fn(),
    });

    expect(sawInProgress).toBe(true);
    const plan = get(planState);
    expect(plan?.status).toBe('completed');
    expect(plan?.tasks.every((t) => t.progress === 'completed' && t.completed)).toBe(true);
  });
});

describe('plan execution stays active after a pause', () => {
  const hooks = {
    onError: vi.fn(),
    onStreaming: vi.fn(),
    confirmDangerous: vi.fn(async () => true),
    openFile: vi.fn(),
  };

  const markdown = [
    '### Этап 1: Подготовка',
    '- [ ] MODIFY (Файл: `src/App.php`): Подключить Foo.',
  ].join('\n');

  beforeEach(async () => {
    messages.set([]);
    chatMode.set('agent');
    isAgentBusy.set(false);
    disk.files.clear();
    editorState.files.length = 0;
    const { parsePlanTasks } = await import('./plan-checklist');
    planState.set({
      markdown,
      tasks: parsePlanTasks(markdown),
      status: 'ready',
    });
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    hooks.onError.mockReset();
  });

  it('keeps executing after the step limit instead of dropping back to ready', async () => {
    mockStreamText.mockImplementation(() => ({
      textStream: asyncChunks(['<thought>Ещё работаю.</thought>']),
      response: Promise.resolve(null),
    }));

    await runPlanExecution(markdown, hooks);

    expect(get(planState)?.status).toBe('executing');
    expect(get(isAgentBusy)).toBe(false);
    const msgs = get(messages);
    const stop = msgs.find((m) => m.role === 'error' && m.stepLimit);
    expect(stop?.content).toContain('without an action');
    expect(stop?.content).not.toContain('Step limit reached');
  });

  it('continues the approved plan when the user says to go on', async () => {
    messages.set([
      { id: 'old-user', role: 'user', content: 'old question', createdAt: 1 },
      {
        id: 'exec',
        role: 'user',
        content: `Выполни утверждённый план\n\n${markdown}`,
        displayContent: 'Выполни план',
        createdAt: 2,
      },
      {
        id: 'partial',
        role: 'assistant',
        content: '<thought>Сделал часть.</thought>',
        createdAt: 3,
      },
    ] as ChatMessage[]);
    planState.update((p) => (p ? { ...p, status: 'executing' } : p));
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks([
        '<start_stage name="Этап 1: Подготовка"/>\n',
        '<thought>Продолжаю.</thought>\n',
        '<complete_stage name="Этап 1: Подготовка"/>\n',
        '<done />',
      ]),
      response: Promise.resolve(null),
    });

    await runAgent('Продолжай', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(1);
    const system = mockStreamText.mock.calls[0][0].system as string;
    expect(system).toContain('PLAN EXECUTION');
    const serialized = JSON.stringify(mockStreamText.mock.calls[0][0].messages);
    expect(serialized).toContain('Продолжай');
    expect(serialized).toContain('src/App.php');
    expect(serialized).toContain('Сделал часть');
    expect(serialized).not.toContain('old question');
    const plan = get(planState);
    expect(plan?.status).toBe('completed');
    expect(plan?.tasks.every((t) => t.completed)).toBe(true);
  });

  it('stops a one-task plan at 11 steps instead of 24', async () => {
    let n = 0;
    mockStreamText.mockImplementation(() => {
      n += 1;
      disk.files.set('src/App.php', `<?php\n// ${n}\n`);
      return {
        textStream: asyncChunks(['<thought>Читаю.</thought>\n<read_file path="src/App.php"/>']),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      };
    });

    await runPlanExecution(markdown, hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(11);
    const stop = get(messages).find((m) => m.role === 'error' && m.stepLimit);
    expect(stop?.content).toContain('11 of 11');
    expect(stop?.content).not.toContain('24 of 24');
  }, 20_000);

  it('starts plan execution in the general agent on desktop', async () => {
    desktopEnv.on = true;
    try {
      mockStreamText.mockReturnValueOnce({
        textStream: asyncChunks(['<thought>Готово.</thought>\n<done />']),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      });

      await runPlanExecution('- [ ] CREATE (Файл: `main.go`): Create app.', hooks);

      expect(readSessionMode(activeSessionId())).toBe('general');
      const sent = mockStreamText.mock.calls[0][0] as {
        system: string;
        messages: { role: string; content: string }[];
      };
      expect(sent.system).toContain('general agent');
      expect(sent.system).toContain('start_stage');
      expect(sent.system).toContain('<switch_mode>');
      expect(JSON.stringify(sent.messages)).not.toContain('<mode_protocol');
    } finally {
      desktopEnv.on = false;
    }
  });

  it('retries an execution error without leaving the plan', async () => {
    messages.set([
      { id: 'old-user', role: 'user', content: 'old question', createdAt: 1 },
      {
        id: 'exec',
        role: 'user',
        content: `Выполни утверждённый план\n\n${markdown}`,
        displayContent: 'Выполни план',
        createdAt: 2,
      },
      { id: 'err', role: 'error', content: 'Сбой сети', createdAt: 3 },
    ] as ChatMessage[]);
    planState.update((p) => (p ? { ...p, status: 'executing' } : p));
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\n<done />']),
      response: Promise.resolve(null),
    });

    await retryAfterError('err', hooks);

    const system = mockStreamText.mock.calls[0][0].system as string;
    expect(system).toContain('PLAN EXECUTION');
    const serialized = JSON.stringify(mockStreamText.mock.calls[0][0].messages);
    expect(serialized).toContain('src/App.php');
    expect(serialized).not.toContain('old question');
    expect(get(messages).some((m) => m.id === 'err')).toBe(false);
    expect(get(planState)?.status).toBe('completed');
  });

  it('drops execution only when the user asks not to run the plan', async () => {
    planState.update((p) => (p ? { ...p, status: 'executing' } : p));
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Ок.</thought>\n<done />']),
      response: Promise.resolve(null),
    });

    await runAgent('не выполняй план', hooks);

    expect(get(planState)?.status).toBe('ready');
    const system = mockStreamText.mock.calls[0][0].system as string;
    expect(system).not.toContain('PLAN EXECUTION');
  });

  it('clears the plan when the user cancels it', () => {
    planState.update((p) => (p ? { ...p, status: 'executing' } : p));
    cancelPlan();
    expect(get(planState)).toBeNull();
  });

  it('recognizes explicit refusals and leaves ordinary follow-ups alone', () => {
    expect(isCancelPlanPrompt('не выполняй план')).toBe(true);
    expect(isCancelPlanPrompt('Пожалуйста, отмени план')).toBe(true);
    expect(isCancelPlanPrompt('хватит плана')).toBe(true);
    expect(isCancelPlanPrompt('stop the plan')).toBe(true);
    expect(isCancelPlanPrompt("don't execute the plan")).toBe(true);
    expect(isCancelPlanPrompt('Продолжай')).toBe(false);
    expect(isCancelPlanPrompt('выполни следующий шаг плана')).toBe(false);
    expect(isCancelPlanPrompt('не выполняй планирование заново')).toBe(false);
  });

  it('keeps a paused execution when the plan is restored from storage', () => {
    const stored = normalizePlan({
      markdown,
      tasks: [
        {
          id: 't1',
          action: 'MODIFY',
          filePath: 'src/App.php',
          description: 'Подключить Foo.',
          completed: false,
          progress: 'pending',
        },
      ],
      status: 'executing',
    });
    expect(stored?.status).toBe('executing');
  });
});

describe('context compaction', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel({ contextWindow: 8_000 });
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
  });

  it('asks for a summary before the last user message and keeps the UI history', async () => {
    const bulky = 'H'.repeat(20_000);
    messages.set([
      { id: 'old', role: 'user', content: bulky, createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'noted', createdAt: 2 },
      { id: 'u2', role: 'user', content: 'continue the work', createdAt: 3 },
      { id: 'a2', role: 'assistant', content: 'ok', createdAt: 4 },
    ] as ChatMessage[]);

    mockStreamText
      .mockReturnValueOnce({
        textStream: asyncChunks([
          '<context_tag>\nKept the auth decision.\n</context_tag>\n',
          '<thought>Need another step.</thought>',
        ]),
        response: Promise.resolve(null),
      })
      .mockReturnValueOnce({
        textStream: asyncChunks(['<thought>Done now.</thought>\nReady.\n<done />']),
        response: Promise.resolve(null),
      });

    await runAgent('finish the task', { onError: vi.fn(), onStreaming: vi.fn() });

    const first = mockStreamText.mock.calls[0][0].messages as { role: string; content: string }[];
    const instr = first.findIndex((msg) => msg.content.includes(COMPACTION_INSTRUCTION_MARKER));
    expect(instr).toBeGreaterThan(0);
    expect(first[instr + 1].role).toBe('user');
    expect(first[instr - 1].content).not.toContain(COMPACTION_INSTRUCTION_MARKER);

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    const second = mockStreamText.mock.calls[1][0].messages as { role: string; content: string }[];
    const joined = second.map((msg) => msg.content).join('\n');
    expect(joined).not.toContain(bulky);
    expect(joined).toContain('<context_tag>');
    expect(joined).toContain('Kept the auth decision.');
    expect(joined).toContain('finish the task');

    const ui = get(messages);
    expect(ui.some((msg) => msg.id === 'old' && msg.content === bulky)).toBe(true);
    expect(ui.some((msg) => msg.content.includes('Kept the auth decision.'))).toBe(true);
    expect(ui.every((msg) => !msg.content.includes(COMPACTION_INSTRUCTION_MARKER))).toBe(true);
  });
});

describe('ask sessions keep separate step limits', () => {
  const hooks = {
    onError: vi.fn(),
    onStreaming: vi.fn(),
    confirmDangerous: vi.fn(async () => true),
    openFile: vi.fn(),
  };

  beforeEach(() => {
    resetChatSessions();
    messages.set([]);
    planState.set(null);
    chatMode.set('ask');
    disk.files.clear();
    disk.files.set('a.txt', 'hello');
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    mockStreamText.mockImplementation(() => ({
      textStream: asyncChunks(['<read_file path="a.txt"/>']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    }));
  });

  it('gives each session its own 6 steps', async () => {
    const first = activeSessionId();
    const second = createChatSession();

    await Promise.all([
      runAgent('задача альфа', hooks, [], undefined, first),
      runAgent('задача бета', hooks, [], undefined, second),
    ]);

    const calls = mockStreamText.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(calls.filter((body) => body.includes('задача альфа'))).toHaveLength(6);
    expect(calls.filter((body) => body.includes('задача бета'))).toHaveLength(6);
    expect(readSessionMessages(first).some((m) => m.role === 'error' && m.stepLimit && m.content.includes('Step limit reached (6 of 6)'))).toBe(true);
    expect(readSessionMessages(first).some((m) => m.content.includes('Reads — 6'))).toBe(true);
    expect(readSessionMessages(second).some((m) => m.role === 'error' && m.stepLimit && m.content.includes('Step limit reached (6 of 6)'))).toBe(true);
    expect(readSessionMessages(second).some((m) => m.content.includes('Reads — 6'))).toBe(true);
  }, 20_000);
});

describe('image pre-recognition', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    mockStreamText.mockReset();
    mockGenerateText.mockReset();
    vi.mocked(createProxyModel).mockClear();
  });

  function doneStream() {
    return {
      textStream: asyncChunks(['<thought>Смотрю.</thought>\nВижу кнопку.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    };
  }

  it('describes an i-coder screenshot before the main request', async () => {
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    mockGenerateText.mockResolvedValueOnce({ text: 'Кнопка Submit перекрывает поле.' });
    mockStreamText.mockReturnValueOnce(doneStream());

    await runAgent('почему кнопка уехала', { onError: vi.fn(), onStreaming: vi.fn() }, [], [
      { type: 'text', text: 'почему кнопка уехала' },
      { type: 'image', url },
    ]);

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    const vision = mockGenerateText.mock.calls[0][0] as {
      messages: { role: string; content: unknown }[];
    };
    expect(vision.messages).toHaveLength(1);
    expect(JSON.stringify(vision.messages)).toContain(url);
    expect(JSON.stringify(vision.messages)).not.toContain('ide_context');
    expect(createProxyModel).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'icoder_lite' }),
      'ask',
      expect.any(String),
      undefined,
      undefined,
      expect.objectContaining({ imageRequest: true }),
    );

    const sent = JSON.stringify(mockStreamText.mock.calls[0][0].messages);
    expect(sent).toContain('Факты с картинки:\\nКнопка Submit перекрывает поле.');
    expect(sent).toContain('Пользователь этот текст не писал');
    expect(sent).not.toContain(url);
    const ui = get(messages).find((msg) => msg.role === 'user');
    expect(ui?.imageDelivery).toBe('caption');
    expect(ui?.imageCaption).toBe('Кнопка Submit перекрывает поле.');
    expect(ui?.displayContent).toBe('почему кнопка уехала');
    expect(ui?.parts?.some((part) => part.type === 'image')).toBe(true);
    expect(ui?.content).toContain('почему кнопка уехала');
  });

  it('sends the image inline when the selected model supports it', async () => {
    const m = fakeModel({ provider: 'openai', modelId: 'gpt-4o', imageSupport: true });
    models.set([m]);
    activeModelId.set(m.id);
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    mockStreamText.mockReturnValueOnce(doneStream());

    await runAgent('что на скрине', { onError: vi.fn(), onStreaming: vi.fn() }, [], [
      { type: 'image', url },
    ]);

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(JSON.stringify(mockStreamText.mock.calls[0][0].messages)).toContain(url);
    expect(get(messages).find((msg) => msg.role === 'user')?.imageDelivery).toBe('inline');
  });

  it('uses another configured vision model when the selected one cannot see images', async () => {
    const main = fakeModel({ id: 'main', provider: 'openai', modelId: 'qwen' });
    const vision = fakeModel({
      id: 'flash',
      provider: 'openai',
      modelId: 'gpt-4o-mini',
      imageSupport: true,
    });
    models.set([main, vision]);
    activeModelId.set(main.id);
    mockGenerateText.mockResolvedValueOnce({ text: 'Форма входа.' });
    mockStreamText.mockReturnValueOnce(doneStream());

    await runAgent('что здесь', { onError: vi.fn(), onStreaming: vi.fn() }, [], [
      { type: 'image', url: 'data:image/webp;base64,AAA' },
    ]);

    expect(createProxyModel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'flash' }),
      'ask',
      expect.any(String),
      undefined,
      undefined,
      expect.objectContaining({ imageRequest: false }),
    );
    expect(JSON.stringify(mockStreamText.mock.calls[0][0].messages)).toContain('Форма входа.');
    expect(JSON.stringify(mockStreamText.mock.calls[0][0].messages)).not.toContain('data:image/webp');
  });

  it('writes a chat error when no vision model is configured', async () => {
    const m = fakeModel({ id: 'byok', provider: 'openai', modelId: 'qwen' });
    models.set([m]);
    activeModelId.set(m.id);

    await runAgent('посмотри', { onError: vi.fn(), onStreaming: vi.fn() }, [], [
      { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' },
    ]);

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(mockStreamText).not.toHaveBeenCalled();
    const list = get(messages);
    expect(list.some((msg) => msg.role === 'user' && msg.imageDelivery === 'caption')).toBe(true);
    expect(list.some((msg) => msg.role === 'error' && msg.content.includes('Не настроено моделей'))).toBe(
      true,
    );
  });
});

describe('stopSession', () => {
  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('ask');
    resetChatSessions();
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    retrieve.codeIndex.mockReset();
    retrieve.codeIndex.mockResolvedValue(null);
    flushIndex.mockReset();
    flushIndex.mockResolvedValue(undefined);
  });

  it('clears busy immediately and does not await a hanging finishReason', async () => {
    let finishReasonAccessed = false;
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>x</thought>\n';
        await new Promise(() => {});
      })(),
      response: Promise.resolve(null),
      get finishReason() {
        finishReasonAccessed = true;
        return new Promise<string>(() => {});
      },
    });

    const runPromise = runAgent('hello', { onError: vi.fn(), onStreaming: vi.fn() });
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalled());
    await Promise.resolve();
    await Promise.resolve();

    const sessionId = activeSessionId();
    expect(get(isAgentBusy)).toBe(true);
    expect(isAgentRunning()).toBe(true);

    stopSession(sessionId);

    expect(get(isAgentBusy)).toBe(false);
    expect(sessionRunOf(sessionId).status).toBe('idle');
    expect(isAgentRunning()).toBe(false);

    await runPromise;
    expect(finishReasonAccessed).toBe(false);
  });

  it('does not keep the UI busy while a background index flush is pending', async () => {
    let resolveFlush!: () => void;
    flushIndex.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFlush = resolve;
        }),
    );
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>ok</thought>\nОтвет.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await runAgent('hi', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(get(isAgentBusy)).toBe(false);
    await vi.waitFor(() => expect(flushIndex).toHaveBeenCalled());
    resolveFlush();
  });

  it('allows a new run after stop without the old finally clearing the new controller', async () => {
    chatMode.set('agent');
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>first</thought>\n';
        await new Promise(() => {});
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    const first = runAgent('first', { onError: vi.fn(), onStreaming: vi.fn() });
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();

    const sessionId = activeSessionId();
    stopSession(sessionId);
    expect(get(isAgentBusy)).toBe(false);

    let finishSecond!: () => void;
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>second</thought>\n';
        await new Promise<void>((resolve) => {
          finishSecond = resolve;
        });
        yield 'Готово.\n<done />';
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    const second = runAgent('second', { onError: vi.fn(), onStreaming: vi.fn() });
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(2));
    expect(isAgentRunning()).toBe(true);

    await first;
    expect(isAgentRunning()).toBe(true);

    await vi.waitFor(() => expect(finishSecond).toBeTypeOf('function'));
    finishSecond();
    await second;
    expect(get(isAgentBusy)).toBe(false);
    expect(isAgentRunning()).toBe(false);
  });

  it('clears the index-search indicator on stop and lets the next run start', async () => {
    let finishSearch!: () => void;
    retrieve.codeIndex.mockImplementationOnce(
      (_query, _model, onBusy) =>
        new Promise<null>((resolve) => {
          onBusy?.(true);
          finishSearch = () => {
            onBusy?.(true);
            onBusy?.(false);
            resolve(null);
          };
        }),
    );
    const first = runAgent('пока ищем', { onError: vi.fn(), onStreaming: vi.fn() });
    await vi.waitFor(() => expect(Object.keys(get(pendingIndexSearch))).toHaveLength(1));

    const sessionId = activeSessionId();
    expect(get(isAgentBusy)).toBe(true);
    stopSession(sessionId);

    expect(get(pendingIndexSearch)).toEqual({});
    expect(get(isAgentBusy)).toBe(false);
    expect(sessionRunOf(sessionId).status).toBe('idle');

    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>ok</thought>\nОтвет.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    const onError = vi.fn();
    const second = runAgent('снова', { onError, onStreaming: vi.fn() });
    finishSearch();
    await first;
    await second;
    expect(onError).not.toHaveBeenCalled();
    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(get(isAgentBusy)).toBe(false);
    expect(get(pendingIndexSearch)).toEqual({});
    expect(sessionRunOf(sessionId).status).toBe('idle');
  });

  it('drops a late phase and stream update from a stopped run', async () => {
    let emitPhase: ((phase: { phase: 'thinking'; message: string } | null) => void) | undefined;
    let releaseFirst!: () => void;
    vi.mocked(createProxyModel).mockImplementationOnce(async (_model, _mode, _runId, onPhase) => {
      emitPhase = onPhase;
      return {};
    });
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>x</thought>\n';
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        yield 'SHOULD-NOT-STICK';
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    const onPhase = vi.fn();
    const onStreaming = vi.fn();
    const first = runAgent('hello', { onError: vi.fn(), onStreaming, onPhase });
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf('function'));

    const sessionId = activeSessionId();
    stopSession(sessionId);
    expect(get(agentStreamPhase)).toBeNull();

    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>second</thought>\n';
        await new Promise(() => {});
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    const second = runAgent('second', { onError: vi.fn(), onStreaming: vi.fn() });
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(2));
    expect(sessionRunOf(sessionId).status).toBe('running');
    expect(get(agentStreamPhase)?.message).toBe('Analyzing the task...');

    emitPhase?.({ phase: 'thinking', message: 'LATE' });
    releaseFirst();
    await first;

    expect(get(agentStreamPhase)?.message).toBe('Analyzing the task...');
    expect(sessionRunOf(sessionId).streaming).not.toContain('SHOULD-NOT-STICK');
    expect(sessionRunOf(sessionId).status).toBe('running');
    expect(onPhase).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'LATE' }));
    expect(onStreaming).not.toHaveBeenCalledWith(expect.stringContaining('SHOULD-NOT-STICK'));

    stopSession(sessionId);
    await second;
    expect(get(isAgentBusy)).toBe(false);
    expect(get(agentStreamPhase)).toBeNull();
  });

  it('clears a stuck session run when no controller is left', () => {
    const sessionId = activeSessionId();
    patchSessionRun(sessionId, {
      status: 'running',
      streaming: '',
      phase: { phase: 'thinking', message: 'Analyzing the task...' },
      toolLine: null,
    });
    expect(sessionRunOf(sessionId).status).toBe('running');

    stopSession(sessionId);

    expect(sessionRunOf(sessionId).status).toBe('idle');
    expect(sessionRunOf(sessionId).phase).toBeNull();
    expect(get(isAgentBusy)).toBe(false);
  });
});

describe('general agent switch', () => {
  function reply(text: string) {
    return {
      textStream: asyncChunks([text]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    };
  }

  function sent(call: number) {
    return mockStreamText.mock.calls[call][0] as {
      system: string;
      messages: { role: string; content: string }[];
    };
  }

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('general');
    resetChatSessions();
    disk.files.clear();
    editorState.files.length = 0;
    const model = fakeModel();
    models.set([model]);
    activeModelId.set(model.id);
    mockStreamText.mockReset();
  });

  it('keeps one system prompt and injects only the active mode protocol', async () => {
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Сначала код.</thought>\n<switch_mode mode="code"/>'))
      .mockReturnValueOnce(reply('<thought>Читаю.</thought>\n<read_file path="missing.ts"/>'))
      .mockReturnValueOnce(reply('<thought>Теперь терминал.</thought>\n<switch_mode mode="terminal"/>'))
      .mockReturnValueOnce(reply('<thought>Смотрю лог.</thought>\n<read_file path="missing.ts"/>'))
      .mockReturnValueOnce(reply('<thought>Снова код.</thought>\n<switch_mode mode="code"/>'))
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nГотово.\n<done />'));

    await runAgent('почини и проверь', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(mockStreamText).toHaveBeenCalledTimes(6);
    const first = sent(0);
    const afterCode = sent(1);
    const afterReturn = sent(5);
    expect(afterCode.system).toBe(first.system);
    expect(afterReturn.system).toBe(first.system);
    expect(first.system).toContain('one of three kinds');
    expect(JSON.stringify(first.messages)).not.toContain('<mode_protocol');

    const codeBody = afterCode.messages.at(-1)?.content ?? '';
    expect(codeBody).toContain('<mode_switched mode="code"/>');
    expect(codeBody).toContain('<mode_protocol mode="code">');
    expect(codeBody).not.toContain('<mode_protocol mode="terminal">');

    const back = afterReturn.messages.at(-1)?.content ?? '';
    expect(back).toContain('<mode_protocol mode="code">');
    expect(back.match(/<mode_protocol /g)?.length).toBe(1);
    expect(back).toContain('code mode of the general desktop agent');

    const visible = readSessionMessages(activeSessionId())
      .map((message) => message.content)
      .join('\n');
    expect(visible).not.toContain('<mode_protocol');
    expect(visible).not.toContain('<mode_switched');
  });

  it('resumes a later general run in the specialist mode already switched to', async () => {
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Терминал.</thought>\n<switch_mode mode="terminal"/>'))
      .mockReturnValueOnce(reply('<thought>Смотрю.</thought>\n<read_file path="missing.ts"/>'))
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nГотово.\n<done />'));

    await runAgent('проверь', { onError: vi.fn(), onStreaming: vi.fn() });

    mockStreamText.mockReset();
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Ещё раз.</thought>\n<read_file path="missing.ts"/>'))
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nГотово.\n<done />'));

    await runAgent('ещё раз', { onError: vi.fn(), onStreaming: vi.fn() });

    const resumed = sent(0);
    expect(resumed.messages.at(-1)?.content).toContain('<mode_protocol mode="terminal">');
    const reads = readSessionMessages(activeSessionId()).filter((message) => message.toolName === 'read_file');
    expect(reads.at(-1)?.content ?? '').not.toContain('сначала переключи режим');
  });

  it('stops after three refused switches in a row', async () => {
    mockStreamText.mockImplementation(() =>
      reply('<thought>Ещё раз.</thought>\n<switch_mode mode="terminal"/>'),
    );

    await runAgent('проверь сборку', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(mockStreamText).toHaveBeenCalledTimes(4);
    const stop = get(messages).find((message) => message.role === 'error' && message.stepLimit);
    expect(stop?.content).toContain('Self-correction limit reached (3 of 3)');
  });

  it('rejects two switches in a row and does not nudge a write to finish', async () => {
    const path = 'js/level.js';
    disk.files.set(path, 'UNIQUE_BODY_TOKEN = 1;\n');
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Код.</thought>\n<switch_mode mode="code"/>'))
      .mockReturnValueOnce(reply('<thought>Сразу терминал.</thought>\n<switch_mode mode="terminal"/>'))
      .mockReturnValueOnce(
        reply(
          `<thought>Правлю.</thought>\n<edit_file path="${path}">\n<<<<<<< SEARCH\nUNIQUE_BODY_TOKEN = 1;\n=======\nUNIQUE_BODY_TOKEN = 2;\n>>>>>>> REPLACE\n</edit_file>`,
        ),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nПоправил level.js.\n<done />'));

    await runAgent('поправь', { onError: vi.fn(), onStreaming: vi.fn() });

    const rejected = sent(2);
    const joined = rejected.messages.map((message) => message.content).join('\n');
    expect(joined).toContain('use the current mode or finish');
    expect(joined).toContain('<mode_protocol mode="code">');
    expect(joined).not.toContain('<mode_protocol mode="terminal">');
    const afterEdit = sent(3).messages.map((message) => message.content).join('\n');
    expect(afterEdit).not.toContain(WRITE_FINISH_NUDGE_EN);
  });

  it('applies an edit and a following switch in one reply', async () => {
    const path = 'js/level.js';
    disk.files.set(path, 'UNIQUE_BODY_TOKEN = 1;\n');
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Код.</thought>\n<switch_mode mode="code"/>'))
      .mockReturnValueOnce(
        reply(
          `<thought>Правлю и переключаюсь.</thought>\n<edit_file path="${path}">\n<<<<<<< SEARCH\nUNIQUE_BODY_TOKEN = 1;\n=======\nUNIQUE_BODY_TOKEN = 2;\n>>>>>>> REPLACE\n</edit_file>\n<switch_mode mode="terminal"/>`,
        ),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nПоправил level.js.\n<done />'));

    await runAgent('поправь и проверь', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(disk.files.get(path)).toContain('UNIQUE_BODY_TOKEN = 2;');
    const after = sent(2).messages.map((message) => message.content).join('\n');
    expect(after).toContain('<mode_protocol mode="terminal">');
    expect(after).toContain('UNIQUE_BODY_TOKEN = 2;');
    expect(after).not.toContain('a switch turn is exactly one');
  });

  it('runs a create_file that follows switch_mode in the same reply', async () => {
    mockStreamText
      .mockReturnValueOnce(
        reply('<thought>Код.</thought>\n<switch_mode mode="code"/>\n<create_file path="a.ts">hi</create_file>'),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nСоздал a.ts.\n<done />'));

    await runAgent('создай', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(disk.files.get('a.ts')).toBe('hi');
    const after = sent(1).messages.map((message) => message.content).join('\n');
    expect(after).toContain('<mode_protocol mode="code">');
    expect(after).toContain('a.ts');
  });

  it('refuses a second switch in the same reply before the new mode is used', async () => {
    mockStreamText
      .mockReturnValueOnce(
        reply('<thought>Код.</thought>\n<switch_mode mode="code"/>\n<switch_mode mode="terminal"/>'),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nОстановился.\n<done />'));

    await runAgent('переключись', { onError: vi.fn(), onStreaming: vi.fn() });

    const after = sent(1).messages.map((message) => message.content).join('\n');
    expect(after).toContain('use the current mode');
    expect(after).toContain('<mode_protocol mode="code">');
    expect(after).not.toContain('<mode_protocol mode="terminal">');
  });

  it('creates several files from one agent reply', async () => {
    chatMode.set('agent');
    mockStreamText
      .mockReturnValueOnce(
        reply('<create_file path="a.ts">a</create_file>\n<create_file path="b.ts">b</create_file>'),
      )
      .mockReturnValueOnce(reply('Создал a.ts и b.ts.\n<done />'));

    await runAgent('создай два файла', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(disk.files.get('a.ts')).toBe('a');
    expect(disk.files.get('b.ts')).toBe('b');
  });
});

describe('self-correction limit', () => {
  const hooks = {
    onError: vi.fn(),
    onStreaming: vi.fn(),
    confirmDangerous: vi.fn(async () => true),
    openFile: vi.fn(),
  };

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    resetChatSessions();
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    hooks.onError.mockReset();
  });

  it('stops after 10 failed-command self-corrections', async () => {
    // Agent (code) refuses run_command with Error (run_command) — counts as a self-correction.
    // The command changes each step so the identical-call guard does not stop the run first.
    let n = 0;
    mockStreamText.mockImplementation(() => {
      n += 1;
      return {
        textStream: asyncChunks([`<thought>Запускаю.</thought>\n<run_command>ls ${n}</run_command>`]),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      };
    });

    await runAgent('запусти ls', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(11);
    const stop = get(messages).find((m) => m.role === 'error' && m.stepLimit);
    expect(stop?.content).toContain('Self-correction limit reached (10 of 10)');
    expect(stop?.content).toMatch(/Commands — 11/);
    expect(stop?.content).not.toContain('Step limit reached');
  }, 20_000);

  it('does not count a successful write toward the self-correction cap', async () => {
    mockStreamText
      .mockReturnValueOnce({
        textStream: asyncChunks([
          '<thought>Создам.</thought>\n<create_file path="ok.ts">export const ok = 1;\n</create_file>',
        ]),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      })
      .mockReturnValueOnce({
        textStream: asyncChunks(['<thought>Готово.</thought>\nФайл создан.\n<done />']),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      });

    await runAgent('создай ok.ts', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    expect(get(messages).some((m) => m.role === 'error' && m.content.includes('самокоррекций'))).toBe(
      false,
    );
    expect(disk.files.get('ok.ts')).toContain('ok = 1');
  });

  it('does not resend the project tree when only the editor list changes', async () => {
    let calls = 0;
    mockStreamText.mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        editorState.files.push({ path: 'extra.ts', content: 'x' });
        return {
          textStream: asyncChunks([
            '<thought>Создаю.</thought>\n<create_file path="a.ts">hi\n</create_file>',
          ]),
          response: Promise.resolve(null),
          finishReason: Promise.resolve('stop'),
        };
      }
      return {
        textStream: asyncChunks(['<thought>Готово.</thought>\nСоздал a.ts.\n<done />']),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      };
    });

    await runAgent('создай a.ts', hooks);

    const second = mockStreamText.mock.calls[1][0] as { messages: { content: string }[] };
    const joined = second.messages.map((message) => String(message.content)).join('\n');
    expect(joined.match(/<project_structure>/g)).toHaveLength(1);
    expect(joined).toContain('File @extra.ts');
  });
});

describe('token usage recording', () => {
  const usage = (prompt: number, completion: number, billable?: number): LlmCallUsage => ({
    promptTokens: prompt,
    completionTokens: completion,
    precachedTokens: 0,
    reasoningTokens: 0,
    ...(billable != null ? { billableTokens: billable } : {}),
  });

  function restoreModel() {
    vi.mocked(createProxyModel).mockReset();
    vi.mocked(createProxyModel).mockImplementation(async () => ({}) as never);
  }

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('ask');
    resetChatSessions();
    disk.files.clear();
    editorState.files.length = 0;
    mockStreamText.mockReset();
    mockGenerateText.mockReset();
    retrieve.codeIndex.mockReset();
    retrieve.codeIndex.mockResolvedValue(null);
    restoreModel();
  });

  it('records BYOK usage from the stream on the answer', async () => {
    const model = fakeModel({ provider: 'openai', modelId: 'gpt-4o', apiKey: 'sk-test' });
    models.set([model]);
    activeModelId.set(model.id);
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>ok</thought>\nОтвет.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
      usage: Promise.resolve({
        inputTokens: 1000,
        outputTokens: 40,
        inputTokenDetails: { cacheReadTokens: 100 },
        outputTokenDetails: { reasoningTokens: 8 },
      }),
    });

    await runAgent('вопрос', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(readSessionTokenUsage(get(activeChatSessionId))).toEqual({
      requests: 1,
      promptTokens: 1000,
      completionTokens: 40,
      precachedTokens: 100,
      reasoningTokens: 8,
      billableTokens: 0,
      hasBilling: false,
    });
    expect(get(messages).find((message) => message.role === 'assistant')?.completionTokens).toBe(40);
  });

  it('adds an i-coder debit for every model step', async () => {
    chatMode.set('agent');
    const model = fakeModel();
    models.set([model]);
    activeModelId.set(model.id);
    disk.files.set('a.js', 'const a = 1;\n');
    let report: ((call: LlmCallUsage) => void) | undefined;
    vi.mocked(createProxyModel).mockImplementation(async (...args) => {
      report = (args[5] as { onUsage?: (call: LlmCallUsage) => void } | undefined)?.onUsage;
      return {} as never;
    });
    const step = (text: string) => () => {
      report?.({
        promptTokens: 100,
        completionTokens: 10,
        precachedTokens: 40,
        reasoningTokens: 2,
        billableTokens: 90,
      });
      return {
        textStream: asyncChunks([text]),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      };
    };
    mockStreamText.mockImplementationOnce(
      step('<thought>Читаю файл.</thought>\n<read_file path="a.js"/>\n<done />'),
    );
    mockStreamText.mockImplementationOnce(step('<thought>Готово.</thought>\nФайл прочитан.\n<done />'));

    await runAgent('что в a.js', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    expect(readSessionTokenUsage(get(activeChatSessionId))).toEqual({
      requests: 2,
      promptTokens: 200,
      completionTokens: 20,
      precachedTokens: 80,
      reasoningTokens: 4,
      billableTokens: 180,
      hasBilling: true,
    });
    const answers = get(messages).filter((message) => message.role === 'assistant');
    expect(answers.map((message) => message.completionTokens)).toEqual([10, 10]);
  });

  it('records a BYOK vision call from generateText and ignores that usage for i-coder', async () => {
    const sessionId = get(activeChatSessionId);
    mockGenerateText.mockResolvedValue({
      text: 'кнопка слева',
      usage: { inputTokens: 30, outputTokens: 5 },
    });
    await describeImages({
      model: fakeModel({ provider: 'openai', modelId: 'gpt-4o', apiKey: 'sk-test' }),
      userText: 'что тут',
      images: [{ url: 'data:image/png;base64,aa' }],
      runId: 'run',
      onUsage: (call) => recordSessionTokenUsage(sessionId, call),
    });
    expect(readSessionTokenUsage(sessionId)).toMatchObject({ promptTokens: 30, completionTokens: 5, requests: 1 });

    vi.mocked(createProxyModel).mockImplementation(async (...args) => {
      const opts = args[5] as { imageRequest?: boolean; onUsage?: (call: LlmCallUsage) => void };
      expect(opts.imageRequest).toBe(true);
      opts.onUsage?.(usage(12, 3, 15));
      return {} as never;
    });
    mockGenerateText.mockResolvedValue({
      text: 'описание',
      usage: { inputTokens: 999, outputTokens: 999 },
    });
    await describeImages({
      model: fakeModel(),
      userText: 'что тут',
      images: [{ url: 'data:image/png;base64,aa' }],
      runId: 'run',
      onUsage: (call) => recordSessionTokenUsage(sessionId, call),
    });
    expect(readSessionTokenUsage(sessionId)).toMatchObject({
      requests: 2,
      promptTokens: 42,
      completionTokens: 8,
      billableTokens: 15,
      hasBilling: true,
    });
  });
});

describe('stack hints on the outgoing request', () => {
  function reply(text: string) {
    return {
      textStream: asyncChunks([text]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    };
  }

  function sent(call: number) {
    return mockStreamText.mock.calls[call][0] as {
      system: string;
      messages: { role: string; content: string }[];
    };
  }

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    resetChatSessions();
    disk.files.clear();
    editorState.files.length = 0;
    const model = fakeModel();
    models.set([model]);
    activeModelId.set(model.id);
    mockStreamText.mockReset();
    vi.mocked(createProxyModel).mockReset();
    vi.mocked(createProxyModel).mockImplementation(async () => ({}) as never);
  });

  it('adds Go file rules after go.mod is created and does not store the block', async () => {
    chatMode.set('agent');
    mockStreamText
      .mockReturnValueOnce(
        reply('<thought>Модуль.</thought>\n<create_file path="backend/go.mod">\nmodule blog\n\ngo 1.22\n</create_file>'),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nСоздал модуль.\n<done />'));

    await runAgent('блог', { onError: vi.fn(), onStreaming: vi.fn() });

    expect(sent(0).system).not.toContain('<stack_hints>');
    expect(sent(0).messages.at(-1)?.content ?? '').not.toContain('<stack_hints>');
    const next = sent(1).messages.at(-1)?.content ?? '';
    expect(next).toContain('<stack_hints>');
    expect(next).toContain('go.sum');
    expect(next).not.toContain('go build');
    const visible = readSessionMessages(activeSessionId())
      .map((message) => message.content)
      .join('\n');
    expect(visible).not.toContain('<stack_hints>');
  });

  it('includes the shell check once the run is in terminal mode', async () => {
    chatMode.set('terminal');
    mockStreamText
      .mockReturnValueOnce(
        reply('<thought>Модуль.</thought>\n<create_file path="backend/go.mod">\nmodule blog\n\ngo 1.22\n</create_file>'),
      )
      .mockReturnValueOnce(reply('<thought>Готово.</thought>\nСоздал модуль.\n<done />'));

    await runAgent('блог', { onError: vi.fn(), onStreaming: vi.fn() });

    const next = sent(1).messages.at(-1)?.content ?? '';
    expect(next).toContain('go mod tidy');
    expect(next).toContain('go build ./...');
  });
});

describe('run interruptions stay in the chat', () => {
  const hooks = {
    onError: vi.fn(),
    onStreaming: vi.fn(),
  };

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    isAgentBusy.set(false);
    disk.files.clear();
    editorState.files.length = 0;
    const m = fakeModel();
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    hooks.onError.mockReset();
    retrieve.codeIndex.mockReset();
    retrieve.codeIndex.mockResolvedValue(null);
  });

  function failingStream(error: Error) {
    return {
      textStream: (async function* () {
        throw error;
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    };
  }

  it('records a fetch failure in the chat after transport retries', async () => {
    mockStreamText.mockImplementation(() => failingStream(new TypeError('Load failed')));

    await runAgent('проверь сборку', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(3);
    expect(hooks.onError).not.toHaveBeenCalled();
    const errs = get(messages).filter((m) => m.role === 'error');
    expect(errs).toHaveLength(1);
    expect(errs[0]?.content).toBe('The request could not be sent. Check the connection and try again.');
    expect(errs[0]?.errorRetryable).toBe(true);
    expect(errs[0]?.errorStatus).toBeUndefined();
    expect(get(messages).some((m) => m.role === 'user')).toBe(true);
  });

  it('shows a Codex stream failure after transport retries', async () => {
    const model = fakeModel({
      provider: 'codex',
      modelId: 'gpt-5.4',
      apiKey: '',
      baseURL: 'http://127.0.0.1:10531/v1',
    });
    models.set([model]);
    activeModelId.set(model.id);
    mockStreamText.mockImplementation(() => failingStream(new TypeError('Load failed')));

    await runAgent('проверь сборку', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(3);
    const errs = get(messages).filter((m) => m.role === 'error');
    expect(errs).toHaveLength(1);
    expect(errs[0]?.content).toBe(
      'The Codex proxy stream was interrupted. Check the openai-oauth logs and try again.',
    );
  });

  it('records an unexpected run error in the chat', async () => {
    mockStreamText.mockImplementation(() => failingStream(new Error('disk exploded')));

    await runAgent('проверь сборку', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(1);
    expect(hooks.onError).not.toHaveBeenCalled();
    const err = get(messages).find((m) => m.role === 'error');
    expect(err?.content).toBe('disk exploded');
    expect(err?.errorRetryable).toBe(true);
  });

  it('retries a recorded interruption without duplicating the user message', async () => {
    mockStreamText.mockImplementation(() => failingStream(new TypeError('Load failed')));
    await runAgent('проверь сборку', hooks);
    const errorId = get(messages).find((m) => m.role === 'error')?.id;
    expect(errorId).toBeTruthy();

    mockStreamText.mockReset();
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nСборка в порядке.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await retryAfterError(errorId!, hooks);

    expect(hooks.onError).not.toHaveBeenCalled();
    const msgs = get(messages);
    expect(msgs.some((m) => m.role === 'error')).toBe(false);
    expect(msgs.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(msgs.some((m) => m.role === 'assistant' && m.content.includes('Сборка в порядке.'))).toBe(
      true,
    );
  });

  it('continues after a step-limit error without duplicating the user message', async () => {
    chatMode.set('ask');
    disk.files.set('a.txt', 'hello');
    mockStreamText.mockImplementation(() => ({
      textStream: asyncChunks(['<read_file path="a.txt"/>']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    }));

    await runAgent('проверь файл', hooks);

    const stopped = get(messages);
    const errorId = stopped.find((m) => m.role === 'error' && m.stepLimit)?.id;
    expect(errorId).toBeTruthy();
    const readsBefore = stopped.filter((m) => m.role === 'tool' && m.toolName === 'read_file').length;
    expect(readsBefore).toBeGreaterThan(0);

    mockStreamText.mockReset();
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nФайл на месте.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await retryAfterError(errorId!, hooks);

    expect(hooks.onError).not.toHaveBeenCalled();
    const msgs = get(messages);
    expect(msgs.some((m) => m.role === 'error')).toBe(false);
    expect(msgs.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(msgs.filter((m) => m.role === 'tool' && m.toolName === 'read_file')).toHaveLength(readsBefore);
    expect(msgs.some((m) => m.role === 'assistant' && m.content.includes('Файл на месте.'))).toBe(true);
  });

  it('retries the last user message after stop without duplicating it', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>x</thought>\n';
        await new Promise(() => {});
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    const runPromise = runAgent('проверь сборку', hooks);
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();

    stopSession(activeSessionId());
    await runPromise;

    const before = get(messages);
    expect(before.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(before.some((m) => m.role === 'assistant' && m.content.includes('<thought>x</thought>'))).toBe(
      true,
    );
    expect(before.some((m) => m.role === 'error')).toBe(false);
    const userId = before.find((m) => m.role === 'user')?.id;
    expect(userId).toBeTruthy();

    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nСборка в порядке.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    await retryUserMessage(userId!, hooks);

    expect(hooks.onError).not.toHaveBeenCalled();
    const msgs = get(messages);
    expect(msgs.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(msgs.find((m) => m.role === 'user')?.id).toBe(userId);
    expect(msgs.some((m) => m.role === 'assistant' && m.content.includes('Сборка в порядке.'))).toBe(
      true,
    );
  });

  it('keeps completed agent steps after stop', async () => {
    disk.files.set('a.js', 'const a = 1;\n');
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Читаю файл.</thought>\n<read_file path="a.js"/>']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    mockStreamText.mockReturnValueOnce({
      textStream: (async function* () {
        yield '<thought>Ещё думаю.</thought>\n';
        await new Promise(() => {});
      })(),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });

    const runPromise = runAgent('что в a.js', hooks);
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    await Promise.resolve();

    stopSession(activeSessionId());
    await runPromise;

    const kept = get(messages);
    expect(kept.some((m) => m.role === 'user')).toBe(true);
    expect(kept.some((m) => m.role === 'assistant' && m.content.includes('read_file'))).toBe(true);
    expect(kept.some((m) => m.role === 'tool' && m.toolName === 'read_file')).toBe(true);
    expect(kept.some((m) => m.role === 'assistant' && m.content.includes('Ещё думаю'))).toBe(true);
  });

  it('does not retry a user turn that already has a reply', async () => {
    mockStreamText.mockReturnValueOnce({
      textStream: asyncChunks(['<thought>Готово.</thought>\nОтвет.\n<done />']),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    });
    await runAgent('проверь сборку', hooks);
    const userId = get(messages).find((m) => m.role === 'user')?.id;
    expect(userId).toBeTruthy();
    hooks.onError.mockReset();
    mockStreamText.mockClear();

    await retryUserMessage(userId!, hooks);

    expect(hooks.onError).toHaveBeenCalledWith('There is no message to retry');
    expect(mockStreamText).not.toHaveBeenCalled();
    expect(get(messages).filter((m) => m.role === 'user')).toHaveLength(1);
  });
});

describe('running agent command wait', () => {
  const hooks = {
    onError: vi.fn(),
    onStreaming: vi.fn(),
  };

  function reply(text: string) {
    return {
      textStream: asyncChunks([text]),
      response: Promise.resolve(null),
      finishReason: Promise.resolve('stop'),
    };
  }

  function customModel(limit: number): LlmModel {
    return fakeModel({
      id: 'custom-wait',
      provider: 'openai',
      modelId: 'gpt-test',
      apiKey: 'k',
      agentStepLimit: limit,
      replyLanguage: 'en',
    });
  }

  function lastUserContent(call: number): string {
    const sent = mockStreamText.mock.calls[call][0] as {
      messages: { role: string; content: string }[];
    };
    return [...sent.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  }

  beforeEach(() => {
    messages.set([]);
    planState.set(null);
    chatMode.set('agent');
    disk.files.clear();
    editorState.files.length = 0;
    desktopEnv.on = true;
    pendingAgent.command = 'laravel new _tmpapp';
    pendingAgent.polls = 0;
    pendingAgent.varyOutput = false;
    const m = fakeModel({ replyLanguage: 'en' });
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockReset();
    hooks.onError.mockReset();
  });

  afterEach(() => {
    desktopEnv.on = false;
    pendingAgent.command = '';
    pendingAgent.polls = 0;
    pendingAgent.varyOutput = false;
  });

  it('does not finish on done while the agent command is still running', async () => {
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Too early.</thought>\nStill installing.\n<done />'))
      .mockImplementationOnce(() => {
        pendingAgent.command = '';
        return reply('<thought>Ready.</thought>\nThe app is installed.\n<done />');
      });

    await runAgent('install laravel', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(2);
    expect(lastUserContent(1)).toContain('<poll_command/>');
    expect(lastUserContent(1)).toContain('still running');
    const assistants = get(messages).filter((m) => m.role === 'assistant');
    expect(assistants[0]?.final).toBeUndefined();
    expect(assistants[1]?.final).toBe(true);
  });

  it('does not forbid poll on the last step while the command is running', async () => {
    const m = customModel(2);
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText
      .mockReturnValueOnce(reply('<thought>Waiting.</thought>\nStill running, 60 seconds.\n<poll_command/>'))
      .mockImplementationOnce(() => {
        pendingAgent.command = '';
        return reply('<thought>Ready.</thought>\nThe app is installed.\n<done />');
      });

    await runAgent('install laravel', hooks);

    expect(mockStreamText.mock.calls.length).toBeGreaterThanOrEqual(2);
    const second = JSON.stringify(mockStreamText.mock.calls[1][0]);
    expect(second).not.toContain('step limit for this run has been reached');
    expect(second).toContain('<poll_command/>');
  });

  it('closes a still-running command card when stop happens between polls', async () => {
    chatMode.set('terminal');
    pendingAgent.command = 'cloud skills:install';
    mockStreamText
      .mockReturnValueOnce(
        reply('<thought>Waiting.</thought>\nStill running, 60 seconds.\n<poll_command/>'),
      )
      .mockReturnValueOnce({
        textStream: (async function* () {
          yield '<thought>Still waiting.</thought>\n';
          await new Promise(() => {});
        })(),
        response: Promise.resolve(null),
        finishReason: Promise.resolve('stop'),
      });

    const runPromise = runAgent('install laravel', hooks);
    await vi.waitFor(() => expect(mockStreamText).toHaveBeenCalledTimes(2));

    stopSession(activeSessionId());
    await runPromise;

    const tools = get(messages).filter(
      (message) =>
        message.role === 'tool' &&
        (message.toolName === 'run_command' || message.toolName === 'poll_command'),
    );
    const last = tools.at(-1);
    expect(last?.content).toContain('<exit_code>130</exit_code>');
    expect(last?.content).toContain('Command cancelled by the user.');
    expect(last?.content).not.toContain('<status>running</status>');
    expect(pendingAgent.command).toBe('');
  });

  it('stops a still-running poll loop even when elapsed seconds change', async () => {
    desktopEnv.on = true;
    chatMode.set('terminal');
    pendingAgent.command = 'npm install';
    const m = customModel(12);
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockImplementation(() =>
      reply('<thought>Waiting.</thought>\nStill running.\n<poll_command/>'),
    );

    await runAgent('install laravel', hooks);

    expect(mockStreamText.mock.calls.length).toBe(5);
    expect(pendingAgent.polls).toBe(3);
    const refused = get(messages).filter(
      (msg) => msg.role === 'tool' && msg.toolName === 'loop_refuse',
    );
    expect(refused.length).toBeGreaterThan(0);
    expect(
      get(messages).some(
        (msg) => msg.role === 'tool' && msg.toolName === 'poll_command' && msg.content.startsWith('Error'),
      ),
    ).toBe(false);
    const lastPoll = [...get(messages)]
      .reverse()
      .find((msg) => msg.role === 'tool' && msg.toolName === 'poll_command');
    expect(lastPoll?.content).toContain('<status>running</status>');
    const stop = get(messages).find((msg) => msg.role === 'error' && msg.stepLimit);
    expect(stop?.content).toContain('looped');
  });

  it('stops a poll loop even when a rejected done sits between identical polls', async () => {
    chatMode.set('terminal');
    pendingAgent.command = 'cloud skills:install';
    const m = customModel(12);
    models.set([m]);
    activeModelId.set(m.id);
    let step = 0;
    mockStreamText.mockImplementation(() => {
      step += 1;
      if (step % 2 === 1) {
        return reply('<thought>Waiting.</thought>\nStill running.\n<poll_command/>');
      }
      return reply('<thought>Reporting.</thought>\nThe app is ready.\n<done />');
    });

    await runAgent('install laravel', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(9);
    expect(pendingAgent.polls).toBe(3);
    const stop = get(messages).find((msg) => msg.role === 'error' && msg.stepLimit);
    expect(stop?.content).toContain('looped');
    expect(get(messages).filter((msg) => msg.role === 'assistant' && msg.final)).toHaveLength(0);
  });

  it('stops after the extra wait budget if the command is still running', async () => {
    chatMode.set('terminal');
    pendingAgent.varyOutput = true;
    const m = customModel(1);
    models.set([m]);
    activeModelId.set(m.id);
    mockStreamText.mockImplementation(() =>
      reply('<thought>Waiting.</thought>\nStill running.\n<poll_command/>'),
    );

    await runAgent('install laravel', hooks);

    expect(mockStreamText).toHaveBeenCalledTimes(1 + COMMAND_WAIT_EXTRA_STEPS);
    const stop = get(messages).find((msg) => msg.role === 'error' && msg.stepLimit);
    expect(stop?.content).toContain(`Step limit reached (${1 + COMMAND_WAIT_EXTRA_STEPS} of ${1 + COMMAND_WAIT_EXTRA_STEPS})`);
  }, 30_000);
});
