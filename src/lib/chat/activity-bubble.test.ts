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
  commandStillRunning,
  commandText,
  editPreview,
  formatActivityTime,
  needsBubbleExpand,
  otherActionText,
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
});

describe('otherActionText', () => {
  it('joins a search query with the tool result and skips XML tags', () => {
    const text = otherActionText(
      action({
        name: 'search_code',
        path: 'agent',
        attrs: 'query="agent" path_filter="src"',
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
