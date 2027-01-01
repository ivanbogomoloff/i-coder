import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { buildAnswerDisplayItems } from './answer-display';
import { parseDisplaySegments } from './display-segments';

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

function segmentsFor(m: ChatMessage) {
  return parseDisplaySegments(m.content).filter((s) => s.kind !== 'done');
}

describe('buildAnswerDisplayItems', () => {
  it('pulls tool result next to matching create_file before trailing text', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      final: true,
      content:
        '<create_file path="main.go">package main</create_file>\nГотово к запуску.\n<done />',
    });
    const tool = msg({
      id: 't1',
      role: 'tool',
      toolName: 'create_file',
      content: 'РЕЗУЛЬТАТ create_file для main.go:\n\npackage main',
    });

    const items = buildAnswerDisplayItems([assistant, tool], segmentsFor);

    expect(items.map((i) => i.kind)).toEqual(['action', 'text']);
    expect(items[0]).toMatchObject({
      kind: 'action',
      result: { id: 't1' },
    });
    if (items[0].kind === 'action') {
      expect(items[0].seg.name).toBe('create_file');
      expect(items[0].seg.path).toBe('main.go');
      expect(items[0].createdAt).toBe(assistant.createdAt);
    }
    expect(items[1].kind).toBe('text');
    if (items[1].kind === 'text') {
      expect(items[1].body.trim()).toBe('Готово к запуску.');
      expect(items[1].finalBody).toBe(true);
    }
  });

  it('pairs two actions with two tools FIFO by toolName', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      final: true,
      content:
        '<read_file path="a.ts"/>\n' +
        '<edit_file path="b.ts">x</edit_file>\n' +
        'Done.\n<done />',
    });
    const tRead = msg({
      id: 'tr',
      role: 'tool',
      toolName: 'read_file',
      content: 'РЕЗУЛЬТАТ read_file для a.ts:\n\na',
    });
    const tEdit = msg({
      id: 'te',
      role: 'tool',
      toolName: 'edit_file',
      content: 'РЕЗУЛЬТАТ edit_file для b.ts:\n\nb',
    });

    const items = buildAnswerDisplayItems([assistant, tRead, tEdit], segmentsFor);

    expect(items.map((i) => i.kind)).toEqual(['action', 'action', 'text']);
    expect(items[0]).toMatchObject({ kind: 'action', result: { id: 'tr' } });
    expect(items[1]).toMatchObject({ kind: 'action', result: { id: 'te' } });
  });

  it('prefers path match when tools arrive out of order', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      final: true,
      content:
        '<create_file path="one.go">1</create_file>\n' +
        '<create_file path="two.go">2</create_file>\n' +
        '<done />',
    });
    // Results intentionally reversed vs action order
    const tTwo = msg({
      id: 't2',
      role: 'tool',
      toolName: 'create_file',
      content: 'РЕЗУЛЬТАТ create_file для two.go:\n\n2',
    });
    const tOne = msg({
      id: 't1',
      role: 'tool',
      toolName: 'create_file',
      content: 'РЕЗУЛЬТАТ create_file для one.go:\n\n1',
    });

    const items = buildAnswerDisplayItems([assistant, tTwo, tOne], segmentsFor);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: 'action',
      result: { id: 't1' },
    });
    expect(items[1]).toMatchObject({
      kind: 'action',
      result: { id: 't2' },
    });
    if (items[0].kind === 'action' && items[1].kind === 'action') {
      expect(items[0].seg.path).toBe('one.go');
      expect(items[1].seg.path).toBe('two.go');
    }
  });

  it('keeps orphan tool without a matching action', () => {
    const tool = msg({
      id: 't1',
      role: 'tool',
      toolName: 'create_file',
      content: 'РЕЗУЛЬТАТ create_file для x.go:\n\nx',
    });
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      final: true,
      content: 'Только текст.\n<done />',
    });

    const items = buildAnswerDisplayItems([tool, assistant], segmentsFor);

    expect(items.map((i) => i.kind)).toEqual(['tool', 'text']);
    expect(items[0]).toMatchObject({ kind: 'tool', message: { id: 't1' } });
  });

  it('ignores internal tool messages', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      final: true,
      content: '<create_file path="f.go">x</create_file>\nОк.\n<done />',
    });
    const nudge = msg({
      id: 'n1',
      role: 'tool',
      toolName: 'nudge',
      content: 'Continue',
    });
    const result = msg({
      id: 't1',
      role: 'tool',
      toolName: 'create_file',
      content: 'РЕЗУЛЬТАТ create_file для f.go:\n\nx',
    });

    const items = buildAnswerDisplayItems([assistant, nudge, result], segmentsFor);

    expect(items.map((i) => i.kind)).toEqual(['action', 'text']);
    expect(items[0]).toMatchObject({ kind: 'action', result: { id: 't1' } });
    expect(items.every((i) => i.kind !== 'tool' || i.message.id !== 'n1')).toBe(
      true,
    );
  });

  it('ignores loop refuse messages so they cannot replace a command result', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      content: '<run_command>npm install</run_command>',
    });
    const command = msg({
      id: 't1',
      role: 'tool',
      toolName: 'run_command',
      content: '<tool_response>\n  <status>running</status>\n  <stdout><![CDATA[ok]]></stdout>\n</tool_response>',
    });
    const refuse = msg({
      id: 'r1',
      role: 'tool',
      toolName: 'loop_refuse',
      content: 'Error (poll_command): [SYSTEM WARNING: LOOP DETECTED] stop',
    });

    const items = buildAnswerDisplayItems([assistant, command, refuse], segmentsFor);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'action', result: { id: 't1' } });
  });

  it('leaves action without result when tool missing', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      content: '<create_file path="f.go">x</create_file>',
    });

    const items = buildAnswerDisplayItems([assistant], segmentsFor);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'action', result: undefined });
  });
});
