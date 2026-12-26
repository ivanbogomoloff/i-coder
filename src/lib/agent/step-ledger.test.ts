import { describe, expect, it } from 'vitest';
import {
  classifyModelStep,
  formatLoopBreakWarning,
  formatLoopRefuse,
  formatStepStop,
  isBrowserOnlyResults,
  isFailedBrowserResult,
  isFailedCommandResult,
  isSelfCorrectionStep,
  loopRefuseAction,
  stepKindFromTools,
  toolCallKey,
  toolStepFingerprint,
} from './step-ledger';

describe('classifyModelStep', () => {
  it('counts one step by the tool that ran, ignoring a skipped extra tag', () => {
    expect(
      stepKindFromTools([
        { toolName: 'read_file', content: 'Error: only one read_file allowed per reply. Skipped.' },
        { toolName: 'edit_file', content: 'RESULT edit_file src/a.ts' },
      ]),
    ).toBe('edit');
    expect(
      classifyModelStep({
        results: [{ toolName: 'search_code', content: 'Error: file not found' }],
        parseErrors: true,
        compacted: true,
      }),
    ).toBe('search');
  });

  it('prefers compaction, then parse errors, when nothing ran', () => {
    expect(classifyModelStep({ results: [], parseErrors: true, compacted: true })).toBe('compact');
    expect(classifyModelStep({ results: [], parseErrors: true, compacted: false })).toBe('parse');
    expect(classifyModelStep({ results: [], parseErrors: false, compacted: false })).toBe('idle');
  });

  it('counts an accepted switch with no tool as a switch, not an idle step', () => {
    expect(
      classifyModelStep({ results: [], parseErrors: false, compacted: false, switched: true }),
    ).toBe('switch');
    expect(
      classifyModelStep({
        results: [{ toolName: 'read_file', content: 'ok' }],
        parseErrors: false,
        compacted: false,
        switched: true,
      }),
    ).toBe('read');
    expect(
      formatStepStop({
        reason: 'budget',
        spent: ['switch', 'switch'],
        limit: 12,
        plan: false,
        ru: true,
      }),
    ).toContain('Переключение — 2');
    expect(
      formatStepStop({
        reason: 'budget',
        spent: ['switch', 'command'],
        limit: 12,
        plan: false,
        ru: true,
      }),
    ).not.toContain('Без действия');
  });
});

describe('self-correction detection', () => {
  it('treats a non-zero exit_code or Error (run_command) as a failed command', () => {
    expect(
      isFailedCommandResult({
        toolName: 'run_command',
        content: '<tool_response>\n  <exit_code>1</exit_code>\n</tool_response>',
      }),
    ).toBe(true);
    expect(
      isFailedCommandResult({
        toolName: 'run_command',
        content: 'Error (run_command): команда доступна только в режиме «Агент (Терминал)».',
      }),
    ).toBe(true);
    expect(
      isFailedCommandResult({
        toolName: 'run_command',
        content: '<tool_response>\n  <exit_code>0</exit_code>\n</tool_response>',
      }),
    ).toBe(false);
    expect(isFailedCommandResult({ toolName: 'edit_file', content: 'Error (edit_file): missing' })).toBe(
      false,
    );
  });

  it('flags parse errors, switch_mode refusals, and failed commands', () => {
    expect(isSelfCorrectionStep({ parseErrors: true })).toBe(true);
    expect(isSelfCorrectionStep({ parseErrors: false, switchModeError: true })).toBe(true);
    expect(
      isSelfCorrectionStep({
        parseErrors: false,
        results: [
          {
            toolName: 'run_command',
            content: '<tool_response>\n  <exit_code>127</exit_code>\n</tool_response>',
          },
        ],
      }),
    ).toBe(true);
    expect(
      isSelfCorrectionStep({
        parseErrors: false,
        results: [{ toolName: 'edit_file', content: 'OK' }],
      }),
    ).toBe(false);
  });

  it('counts a failed browser action as a self-correction', () => {
    expect(
      isFailedBrowserResult({
        toolName: 'browser_click',
        content: 'Error (browser_click): нет элемента',
      }),
    ).toBe(true);
    expect(
      isFailedBrowserResult({ toolName: 'browser_snapshot', content: 'РЕЗУЛЬТАТ browser_snapshot' }),
    ).toBe(false);
    expect(isFailedBrowserResult({ toolName: 'edit_file', content: 'Error (edit_file): missing' })).toBe(
      false,
    );
    expect(
      isSelfCorrectionStep({
        parseErrors: false,
        results: [{ toolName: 'browser_key', content: 'Error (browser_key): key must be Enter' }],
      }),
    ).toBe(true);
    expect(isBrowserOnlyResults([{ toolName: 'browser_snapshot' }, { toolName: 'browser_click' }])).toBe(
      true,
    );
    expect(isBrowserOnlyResults([{ toolName: 'browser_snapshot' }, { toolName: 'edit_file' }])).toBe(
      false,
    );
  });
});

describe('formatStepStop', () => {
  const spent = ['read', 'read', 'search', 'edit', 'edit', 'edit', 'idle', 'idle'] as const;

  it('names the budget and lists only the buckets that were used', () => {
    expect(
      formatStepStop({ reason: 'budget', spent: [...spent], limit: 12, plan: false, ru: true }),
    ).toBe(
      '😕 Лимит шагов исчерпан (8 из 12), ответ не завершён. Попросите модель продолжить.\nЧтение — 2, поиск — 1, правки — 3, без действия — 2',
    );
  });

  it('does not call a no-action streak a step-limit exhaustion', () => {
    const text = formatStepStop({
      reason: 'nudge',
      spent: ['idle', 'idle', 'idle'],
      limit: 24,
      plan: true,
      ru: true,
    });
    expect(text).toBe(
      '😕 Модель несколько раз ответила без действия (3 из 24), план не завершён.\nБез действия — 3',
    );
    expect(text).not.toContain('Лимит шагов исчерпан');
  });

  it('says when replies could not be parsed', () => {
    expect(
      formatStepStop({
        reason: 'parse',
        spent: ['parse', 'read'],
        limit: 12,
        plan: false,
        ru: false,
      }),
    ).toBe(
      '😕 Replies could not be parsed (2 of 12); the reply was not finished. Ask the model to continue.\nReads — 1, parse errors — 1',
    );
  });

  it('names the self-correction cap separately from the step budget', () => {
    expect(
      formatStepStop({
        reason: 'correction',
        spent: ['command', 'parse', 'command'],
        limit: 10,
        used: 10,
        plan: false,
        ru: true,
      }),
    ).toBe(
      '😕 Лимит самокоррекций исчерпан (10 из 10), ответ не завершён. Попросите модель продолжить.\nКоманды — 2, ошибка разбора — 1',
    );
  });

  it('names a loop stop', () => {
    expect(
      formatStepStop({
        reason: 'loop',
        spent: ['browser', 'browser', 'browser'],
        limit: 3,
        used: 3,
        plan: false,
        ru: true,
      }),
    ).toBe(
      '😕 Прогон остановлен: действия зациклились (3 из 3), ответ не завершён. Попросите модель продолжить.\nБраузер — 3',
    );
    expect(
      formatStepStop({
        reason: 'loop',
        spent: ['browser'],
        limit: 8,
        used: 8,
        plan: false,
        ru: false,
      }),
    ).toContain('The run stopped because the actions looped (8 of 8)');
    expect(
      formatStepStop({
        reason: 'loop',
        spent: ['read', 'read', 'read', 'read'],
        limit: 4,
        used: 4,
        plan: false,
        ru: false,
      }),
    ).toContain('The run stopped because the actions looped (4 of 4)');
  });
});

describe('formatLoopBreakWarning', () => {
  it('names the repeated call and asks the model to change approach', () => {
    expect(formatLoopBreakWarning([{ toolName: 'run_command', path: 'composer dump-autoload' }], true)).toBe(
      '[SYSTEM WARNING: LOOP DETECTED] Ты вызвал "run_command composer dump-autoload" с теми же аргументами 3 раза подряд и получил одинаковый результат. Повторять это действие бессмысленно. Остановись, проанализируй причину неудачи и выбери принципиально другой инструмент или подход. Если решения нет — вернись к пользователю и опиши проблему.',
    );
    expect(formatLoopBreakWarning([{ toolName: 'read_file', path: 'a.js' }], false)).toContain(
      '[SYSTEM WARNING: LOOP DETECTED] You called "read_file a.js"',
    );
    expect(formatLoopBreakWarning([{ toolName: 'poll_command' }], false)).toContain('"poll_command"');
    expect(formatLoopRefuse([{ toolName: 'read_file', path: 'a.js' }], false)).toMatch(
      /^Error \(read_file\): \[SYSTEM WARNING: LOOP DETECTED\]/,
    );
  });
});

describe('toolCallKey', () => {
  it('ignores the result body so a refuse still matches the blocked call', () => {
    expect(toolCallKey([{ toolName: 'run_command', path: 'pwd' }])).toBe('run_command|pwd');
    expect(toolCallKey([{ toolName: 'poll_command', path: 'npm install' }])).toBe(
      'poll_command|npm install',
    );
    expect(loopRefuseAction(1)).toBe('refuse');
    expect(loopRefuseAction(2)).toBe('stop');
  });
});

describe('toolStepFingerprint', () => {
  it('treats still-running polls as the same step when only elapsed seconds change', () => {
    const poll = (elapsed: number) => ({
      toolName: 'poll_command',
      path: 'npm install',
      content: `<tool_response>\n  <status>running</status>\n  <elapsed_sec>${elapsed}</elapsed_sec>\n  <command>npm install</command>\n  <stdout><![CDATA[partial]]></stdout>\n  <stderr><![CDATA[Command is still running after ${elapsed} seconds.]]></stderr>\n</tool_response>`,
    });
    expect(toolStepFingerprint([poll(60)])).toBe(toolStepFingerprint([poll(90)]));
  });
});
