import { describe, expect, it, vi } from 'vitest';

vi.mock('../fs/store', () => ({
  fsStore: {
    subscribe: (fn: (value: null) => void) => {
      fn(null);
      return () => {};
    },
  },
}));

import { recordAgentCreate, recordAgentEdit, resetAgentReview } from '../agent/agent-review';
import type { DisplaySegment } from '../agent/display-segments';
import {
  activityActionTime,
  commandOutput,
  commandRejectedBeforeRun,
  commandStillRunning,
  commandText,
  editPreview,
  formatActivityTime,
  needsBubbleExpand,
  otherActionText,
  actionLang,
} from './activity-bubble';

function action(
  partial: Partial<Extract<DisplaySegment, { kind: 'action' }>> & { name: string },
): Extract<DisplaySegment, { kind: 'action' }> {
  return {
    kind: 'action',
    attrs: '',
    body: '',
    selfClosing: true,
    ...partial,
  };
}

describe('commandText', () => {
  it('returns the decoded one-line command from the path', () => {
    expect(
      commandText(
        action({
          name: 'run_command',
          path: 'php -v 2>&1; echo done',
          attrs: 'command="php -v 2&gt;&amp;1; echo done"',
        }),
      ),
    ).toBe('php -v 2>&1; echo done');
  });

  it('returns the full body of a multiline command', () => {
    expect(
      commandText(
        action({
          name: 'run_command',
          path: 'python3 - << EOF…',
          body: 'python3 - << EOF\nprint(1)\nEOF',
          selfClosing: false,
        }),
      ),
    ).toBe('python3 - << EOF\nprint(1)\nEOF');
  });
});

describe('commandOutput', () => {
  it('reads stdout and stderr from a tool_response', () => {
    const xml = [
      '<tool_response>',
      '  <command>composer -V</command>',
      '  <cwd>/proj</cwd>',
      '  <exit_code>127</exit_code>',
      '  <stdout><![CDATA[zsh: command not found: composer]]></stdout>',
      '</tool_response>',
    ].join('\n');
    expect(commandOutput(xml)).toBe('zsh: command not found: composer\nexit 127');
  });

  it('keeps a plain error result', () => {
    expect(commandOutput('Error (run_command): refused')).toBe('Error (run_command): refused');
  });

  it('hides loop feedback that was stored as a command result', () => {
    expect(
      commandOutput(
        'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] You called "poll_command npm install" with the same arguments 3 times in a row and got the same result.',
      ),
    ).toBe('');
  });

  it('shows partial output and hides the host wait instruction while the command is running', () => {
    const xml = [
      '<tool_response>',
      '  <status>running</status>',
      '  <elapsed_sec>60</elapsed_sec>',
      '  <command>npm install</command>',
      '  <cwd>/proj</cwd>',
      '  <exit_code>0</exit_code>',
      '  <stdout><![CDATA[added 12 packages]]></stdout>',
      '  <stderr><![CDATA[Command is still running after 60 seconds.]]></stderr>',
      '</tool_response>',
    ].join('\n');
    expect(commandStillRunning(xml)).toBe(true);
    expect(commandOutput(xml)).toBe('added 12 packages');
  });
});

function toolResponse(fields: { exit: number; stdout?: string; stderr?: string; status?: string }): string {
  const lines = ['<tool_response>'];
  if (fields.status) lines.push(`  <status>${fields.status}</status>`);
  lines.push(
    '  <command>python3 -c hi</command>',
    '  <cwd>/proj</cwd>',
    `  <exit_code>${fields.exit}</exit_code>`,
    `  <stdout><![CDATA[${fields.stdout ?? ''}]]></stdout>`,
  );
  if (fields.stderr) lines.push(`  <stderr><![CDATA[${fields.stderr}]]></stderr>`);
  lines.push('</tool_response>');
  return lines.join('\n');
}

describe('commandRejectedBeforeRun', () => {
  it('hides a tag the client could not parse', () => {
    expect(
      commandRejectedBeforeRun(
        'Error (run_command): tag could not be parsed. Use <run_command>command</run_command>.',
      ),
    ).toBe(true);
  });

  it('hides a command that failed bash -n before the shell started it', () => {
    expect(
      commandRejectedBeforeRun(
        toolResponse({
          exit: 2,
          stderr:
            'Syntax check failed (bash -n). The command was not run. Fix the command and send a corrected <run_command>.',
        }),
      ),
    ).toBe(true);
  });

  it('hides a command sent before the mode switch', () => {
    expect(
      commandRejectedBeforeRun(
        'Error (run_command): сначала переключи режим тегом <switch_mode mode="code|terminal|browser"/>.',
      ),
    ).toBe(true);
  });

  it('hides a security refusal and a skipped follow-up', () => {
    expect(
      commandRejectedBeforeRun(
        toolResponse({
          exit: 1,
          stderr: 'Путь «/etc/hosts» вне корня проекта «/proj». Команда не выполнена.',
        }),
      ),
    ).toBe(true);
    expect(commandRejectedBeforeRun('Skipped: previous run_command failed.')).toBe(true);
  });

  it('keeps a command that actually ran, a running command, and a pending one', () => {
    expect(
      commandRejectedBeforeRun(
        toolResponse({ exit: 127, stdout: 'zsh: command not found: composer' }),
      ),
    ).toBe(false);
    expect(commandRejectedBeforeRun(toolResponse({ exit: 0, stdout: 'ok' }))).toBe(false);
    expect(
      commandRejectedBeforeRun(toolResponse({ exit: 0, stdout: 'added 12 packages', status: 'running' })),
    ).toBe(false);
    expect(commandRejectedBeforeRun('')).toBe(false);
    expect(commandRejectedBeforeRun(undefined)).toBe(false);
  });
});

describe('editPreview', () => {
  it('uses the in-memory turn snapshot for counts and rows', () => {
    resetAgentReview();
    recordAgentEdit('turn-1', 'src/a.ts', 'const a = 1;\n', 'const a = 2;\n');
    const preview = editPreview(action({ name: 'edit_file', path: 'src/a.ts' }), 'turn-1');
    expect(preview.added).toBe(1);
    expect(preview.deleted).toBe(1);
    expect(preview.rows.some((row) => row.kind === 'add' && row.text.includes('const a = 2'))).toBe(
      true,
    );
  });

  it('falls back to create_file body after the snapshot is gone', () => {
    resetAgentReview();
    const preview = editPreview(
      action({
        name: 'create_file',
        path: 'hello.ts',
        body: 'export const n = 1;\n',
        selfClosing: false,
      }),
      'missing',
    );
    expect(preview.added).toBe(1);
    expect(preview.rows[0]?.text).toBe('export const n = 1;');
  });

  it('counts a created file from the turn snapshot', () => {
    resetAgentReview();
    recordAgentCreate('turn-2', 'new.ts', 'hi\n');
    const preview = editPreview(action({ name: 'create_file', path: 'new.ts' }), 'turn-2');
    expect(preview.added).toBe(1);
    expect(preview.deleted).toBe(0);
  });

  it('turns a SEARCH/REPLACE hunk into a diff when the snapshot is gone', () => {
    resetAgentReview();
    const body = [
      '<<<<<<< SEARCH',
      '    web: __DIR__.\'/../routes/web.php\',',
      '    commands: __DIR__.\'/../routes/console.php\',',
      '    health: \'/up\',',
      '=======',
      '    web: __DIR__.\'/../routes/web.php\',',
      '    api: __DIR__.\'/../routes/api.php\',',
      '    commands: __DIR__.\'/../routes/console.php\',',
      '    health: \'/up\',',
      '>>>>>>> REPLACE',
    ].join('\n');
    const preview = editPreview(
      action({
        name: 'edit_file',
        path: 'app/bootstrap/app.php',
        body,
        selfClosing: false,
      }),
      'missing',
    );
    expect(preview.added).toBe(1);
    expect(preview.deleted).toBe(0);
    expect(preview.fallback).toBe('');
    expect(preview.rows.some((row) => row.kind === 'add' && row.text.includes('api.php'))).toBe(true);
    expect(JSON.stringify(preview)).not.toContain('SEARCH');
    expect(JSON.stringify(preview)).not.toContain('REPLACE');
  });

  it('hides an unparsed edit body instead of showing protocol text', () => {
    resetAgentReview();
    const preview = editPreview(
      action({
        name: 'edit_file',
        path: 'app/bootstrap/app.php',
        body: '<<<<<<< SEARCH\nnot a hunk',
        selfClosing: false,
      }),
      'missing',
    );
    expect(preview.rows).toEqual([]);
    expect(preview.fallback).toBe('');
  });
});

describe('otherActionText', () => {
  it('joins a search query with the tool result and skips XML tags', () => {
    const text = otherActionText(
      action({
        name: 'search_code',
        path: 'src',
        attrs: 'path_filter="src"',
        body: 'agent',
        selfClosing: false,
      }),
      {
        id: 't1',
        role: 'tool',
        content: 'src/a.ts:1: agent',
        createdAt: 1,
      },
    );
    expect(text).toContain('agent');
    expect(text).toContain('src/a.ts:1: agent');
    expect(text).not.toContain('<search_code');
  });

  it('still reads a legacy search_code query attribute', () => {
    const text = otherActionText(
      action({
        name: 'search_code',
        path: 'agent',
        attrs: 'query="agent" path_filter="src"',
      }),
    );
    expect(text).toContain('agent');
  });

  it('keeps the fetched page body and does not repeat the URL', () => {
    const text = otherActionText(
      action({
        name: 'fetch_page_text',
        path: 'https://laravel.com/for/agents',
        attrs: 'url="https://laravel.com/for/agents"',
      }),
      {
        id: 't2',
        role: 'tool',
        content: 'РЕЗУЛЬТАТ fetch_page_text url="https://laravel.com/for/agents":\n\n# Laravel for Agents',
        createdAt: 1,
      },
    );
    expect(text).toContain('# Laravel for Agents');
    expect(text.startsWith('https://laravel.com/for/agents')).toBe(false);
  });
});

describe('activityActionTime', () => {
  it('prefers the tool result time over the assistant message time', () => {
    expect(activityActionTime(200, 100)).toBe(200);
  });

  it('falls back to the assistant time when the tool has not answered yet', () => {
    expect(activityActionTime(undefined, 100)).toBe(100);
  });

  it('ignores the live-stream placeholder and missing stamps', () => {
    expect(activityActionTime(0, 0)).toBeUndefined();
    expect(activityActionTime(undefined, undefined)).toBeUndefined();
    expect(activityActionTime(0, 150)).toBe(150);
  });
});

describe('formatActivityTime', () => {
  it('always includes the date and seconds', () => {
    const ts = new Date(2026, 11, 20, 22, 30, 15).getTime();
    expect(formatActivityTime(ts)).toBe('20.12 22:30:15');
  });

  it('hides a missing stamp and the live-stream placeholder', () => {
    expect(formatActivityTime(undefined)).toBeNull();
    expect(formatActivityTime(0)).toBeNull();
  });
});

describe('needsBubbleExpand', () => {
  it('asks for the bottom chevron only when the preview overflows', () => {
    expect(needsBubbleExpand(['one line'])).toBe(false);
    expect(needsBubbleExpand(['a\nb\nc\nd\ne\nf\ng'])).toBe(true);
  });

  it('asks for the chevron when a long page reply wraps past the preview', () => {
    const page = [
      'РЕЗУЛЬТАТ fetch_page_text url="https://laravel.com/for/agents":',
      '',
      '# Laravel for Agents This page is for AI coding agents that are helping a developer start a new Laravel application. ## How to Proceed - First, check whether the current directory already contains a Laravel application. - If it does, skip installation and move straight to the user requested task.',
    ].join('\n');
    expect(needsBubbleExpand([page])).toBe(true);
  });
});

describe('actionLang', () => {
  it('highlights run_command as bash on this host', () => {
    expect(actionLang(action({ name: 'run_command', path: 'ls' }))).toBe('bash');
  });

  it('highlights run_command as powershell on Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'Windows' });
    try {
      expect(actionLang(action({ name: 'run_command', path: 'Get-ChildItem' }))).toBe('powershell');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
