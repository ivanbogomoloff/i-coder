import type { ChatMode } from '../types';

export type PublicAgentMode = 'code' | 'terminal' | 'browser';

const PUBLIC_MODES = new Set<PublicAgentMode>(['code', 'terminal', 'browser']);

export function isPublicAgentMode(value: string): value is PublicAgentMode {
  return PUBLIC_MODES.has(value as PublicAgentMode);
}

export function chatModeOfSwitch(target: PublicAgentMode): 'agent' | 'terminal' | 'browser' {
  return target === 'code' ? 'agent' : target;
}

export function modeSwitchedAck(target: PublicAgentMode): string {
  return `<mode_switched mode="${target}"/>\nMode is now ${target}. Use it or finish. Do not switch again before you use this mode.`;
}

const SPECIALIST_MARK =
  /<(mode_switched|switch_mode)\b[^>]*\bmode="(code|terminal|browser)"/gi;

/**
 * Last specialist mode that the client accepted. A refused `<switch_mode>`
 * (the next message is `Error (switch_mode)`) does not count. A new general
 * run uses this so a continuation does not start back in `general`.
 */
export function lastSpecialistMode(
  messages: { role: string; content: unknown }[],
): 'agent' | 'terminal' | 'browser' | null {
  let found: 'agent' | 'terminal' | 'browser' | null = null;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (typeof message?.content !== 'string') continue;
    if (message.role !== 'assistant' && message.role !== 'user') continue;
    SPECIALIST_MARK.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SPECIALIST_MARK.exec(message.content)) !== null) {
      const kind = match[1].toLowerCase();
      if (kind === 'switch_mode' && message.role !== 'assistant') continue;
      const next = messages[i + 1];
      const nextText = typeof next?.content === 'string' ? next.content : '';
      if (kind === 'switch_mode' && /Error \(switch_mode\)/i.test(nextText)) continue;
      const target = match[2];
      if (!isPublicAgentMode(target)) continue;
      found = chatModeOfSwitch(target);
    }
  }
  return found;
}

export type SwitchDecision =
  | { ok: true; mode: 'agent' | 'terminal' | 'browser'; ack: string }
  | { ok: false; error: string; refuse?: PublicAgentMode };

/** Accept or reject one switch turn. Does not look at the stored history. */
export function resolveModeSwitch(input: {
  target: PublicAgentMode;
  previousWasSwitch: boolean;
  refused: ReadonlySet<PublicAgentMode>;
  terminalAvailable: boolean;
}): SwitchDecision {
  if (input.previousWasSwitch) {
    return {
      ok: false,
      error: 'Error (switch_mode): use the current mode or finish before switching again.',
    };
  }
  if (input.refused.has(input.target)) {
    return {
      ok: false,
      error: `Error (switch_mode): ${input.target} was refused. Do not switch to it again.`,
    };
  }
  if (input.target === 'terminal' && !input.terminalAvailable) {
    return {
      ok: false,
      error:
        'Error (switch_mode): terminal is not available without a local project folder. Do not switch to terminal again.',
      refuse: 'terminal',
    };
  }
  return { ok: true, mode: chatModeOfSwitch(input.target), ack: modeSwitchedAck(input.target) };
}

type TextMessage = { role: string; content: unknown };

/** Attach the current specialist protocol to an outgoing copy. History is not modified. */
export function attachModeProtocol<T extends TextMessage>(messages: T[], block: string): T[] {
  if (!block) return messages;
  const last = messages.at(-1);
  if (last && last.role === 'user' && typeof last.content === 'string') {
    if (last.content.includes('<mode_protocol ')) return messages;
    return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${block}` }];
  }
  return [...messages, { role: 'user', content: block } as T];
}

/** Drop a protocol that was merged into the outgoing copy before that copy is stored. */
export function stripModeProtocol<T extends TextMessage>(messages: T[]): T[] {
  const last = messages.at(-1);
  if (!last || last.role !== 'user' || typeof last.content !== 'string') return messages;
  if (last.content.startsWith('<mode_protocol ')) return messages.slice(0, -1);
  const idx = last.content.lastIndexOf('\n\n<mode_protocol ');
  if (idx < 0) return messages;
  return [...messages.slice(0, -1), { ...last, content: last.content.slice(0, idx) }];
}

export function activeSpecialistMode(mode: ChatMode): 'agent' | 'terminal' | 'browser' | null {
  if (mode === 'agent' || mode === 'terminal' || mode === 'browser') return mode;
  return null;
}
