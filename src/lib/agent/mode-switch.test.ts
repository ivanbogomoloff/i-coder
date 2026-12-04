import { describe, expect, it } from 'vitest';
import { compactModelMessages } from './context-budget';
import { maskData } from '../llm/client-data-masker';
import { buildModeProtocolBlock } from './system-prompt';
import { attachModeProtocol, lastSpecialistMode, resolveModeSwitch, stripModeProtocol } from './mode-switch';

describe('mode switch', () => {
  const block = (mode: 'agent' | 'terminal' | 'browser') =>
    buildModeProtocolBlock({ mode, webTools: false, mcpTools: false, terminalAvailable: true });

  it('rejects a second switch until the mode is used, then accepts a return to code', () => {
    const refused = new Set<'code' | 'terminal' | 'browser'>();
    const first = resolveModeSwitch({
      target: 'code',
      previousWasSwitch: false,
      refused,
      terminalAvailable: true,
    });
    expect(first.ok).toBe(true);
    const ping = resolveModeSwitch({
      target: 'terminal',
      previousWasSwitch: true,
      refused,
      terminalAvailable: true,
    });
    expect(ping.ok).toBe(false);
    if (!ping.ok) expect(ping.error).toContain('use the current mode');
    const back = resolveModeSwitch({
      target: 'code',
      previousWasSwitch: false,
      refused,
      terminalAvailable: true,
    });
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.mode).toBe('agent');
  });

  it('refuses terminal without a local folder and remembers the refusal', () => {
    const refused = new Set<'code' | 'terminal' | 'browser'>();
    const first = resolveModeSwitch({
      target: 'terminal',
      previousWasSwitch: false,
      refused,
      terminalAvailable: false,
    });
    expect(first.ok).toBe(false);
    if (!first.ok && first.refuse) refused.add(first.refuse);
    const again = resolveModeSwitch({
      target: 'terminal',
      previousWasSwitch: false,
      refused,
      terminalAvailable: false,
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toContain('was refused');
  });

  it('puts only the latest protocol on the outgoing copy and keeps it after compaction', () => {
    const code = block('agent');
    const terminal = block('terminal');
    const history = [
      { role: 'user', content: '<mode_switched mode="code"/>\nMode is now code.' },
      { role: 'assistant', content: '<switch_mode mode="terminal"/>' },
      { role: 'user', content: '<mode_switched mode="terminal"/>\nMode is now terminal.' },
    ];
    const stale = attachModeProtocol(history, terminal);
    const back = attachModeProtocol(stripModeProtocol(stale), code);
    const last = String(back.at(-1)?.content);
    expect(last).toContain('<mode_protocol mode="code">');
    expect(last).not.toContain('<mode_protocol mode="terminal">');
    expect(history.at(-1)?.content).not.toContain('<mode_protocol');

    const compacted = compactModelMessages(
      history.map((message) => ({ ...message })),
      'цель: починить тест',
    );
    const outgoing = attachModeProtocol(compacted, code);
    expect(String(outgoing.at(-1)?.content)).toContain('<mode_protocol mode="code">');
    expect(compacted.some((message) => String(message.content).includes('<mode_protocol'))).toBe(false);
  });

  it('does not mask a personal address inside the injected protocol', () => {
    const secret = 'reach ivan.petrov@gmail.com';
    expect(maskData(secret).text).not.toContain('ivan.petrov@gmail.com');
    const attached = attachModeProtocol(
      [{ role: 'user', content: 'ack' }],
      `<mode_protocol mode="code">\n${secret}\n</mode_protocol>`,
    );
    expect(String(attached[0]?.content)).toContain('ivan.petrov@gmail.com');
    expect(block('browser')).toContain('user@example.com');
  });

  it('restores the last accepted specialist mode and skips a refused switch', () => {
    expect(
      lastSpecialistMode([
        { role: 'assistant', content: '<thought>Код.</thought>\n<switch_mode mode="code"/>' },
        { role: 'user', content: '<mode_switched mode="code"/>\nMode is now code.' },
        { role: 'assistant', content: '<thought>Терминал.</thought>\n<switch_mode mode="terminal"/>' },
        { role: 'user', content: 'Error (switch_mode): terminal was refused. Do not switch to it again.' },
      ]),
    ).toBe('agent');
    expect(
      lastSpecialistMode([
        { role: 'assistant', content: '<switch_mode mode="terminal"/>' },
        { role: 'tool', content: '<tool_response><exit_code>0</exit_code></tool_response>' },
      ]),
    ).toBe('terminal');
  });
});
