import { describe, expect, it } from 'vitest';
import { LOOP_WARN_EN } from './step-ledger';
import {
  isAppliedCommandContent,
  isLoopModelFeedback,
  loopRefusedAction,
} from './loop-feedback';

describe('loop feedback visibility', () => {
  it('detects loop warnings and refuses', () => {
    expect(isLoopModelFeedback(LOOP_WARN_EN)).toBe(true);
    expect(
      isLoopModelFeedback(
        'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] You called "poll_command npm install"',
      ),
    ).toBe(true);
    expect(isLoopModelFeedback('<tool_response><exit_code>0</exit_code></tool_response>')).toBe(false);
  });

  it('treats only a host tool_response as an applied command result', () => {
    expect(
      isAppliedCommandContent(
        '<tool_response>\n  <status>running</status>\n  <exit_code>0</exit_code>\n</tool_response>',
      ),
    ).toBe(true);
    expect(
      isAppliedCommandContent(
        'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop repeating',
      ),
    ).toBe(false);
  });

  it('hides an edit or command that the loop refused before the host ran it', () => {
    const refuse = {
      role: 'tool',
      toolName: 'loop_refuse',
      toolPath: 'src/a.ts',
      content: 'Error (edit_file): [SYSTEM WARNING: LOOP DETECTED] stop',
    };
    expect(loopRefusedAction('edit_file', 'src/a.ts', undefined, [refuse])).toBe(true);
    expect(
      loopRefusedAction('edit_file', 'src/a.ts', 'РЕЗУЛЬТАТ edit_file для src/a.ts: OK', [refuse]),
    ).toBe(false);
    expect(
      loopRefusedAction(
        'run_command',
        'npm install',
        'Error (run_command): [SYSTEM WARNING: LOOP DETECTED] stop',
        [],
      ),
    ).toBe(true);
    expect(
      loopRefusedAction('run_command', 'npm test', undefined, [
        {
          role: 'tool',
          toolName: 'loop_refuse',
          toolPath: 'npm install',
          content: 'Error (run_command): [SYSTEM WARNING: LOOP DETECTED] You called "run_command npm install"',
        },
      ]),
    ).toBe(false);
  });
});
