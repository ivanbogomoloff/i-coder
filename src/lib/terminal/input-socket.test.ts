import { describe, expect, it } from 'vitest';
import {
  createTerminalInputGate,
  demoteTerminalInput,
  promoteTerminalInput,
  routeTerminalInput,
} from './input-socket';

describe('terminal input gate', () => {
  it('stays on invoke when there is no socket url', () => {
    const gate = createTerminalInputGate('');
    expect(routeTerminalInput(gate, 'a')).toBe('invoke');
    expect(gate.queue).toEqual([]);
    expect(demoteTerminalInput(gate)).toEqual([]);
  });

  it('queues until the socket opens, then sends in order', () => {
    const gate = createTerminalInputGate('ws://127.0.0.1:1/t/s?token=ab');
    expect(routeTerminalInput(gate, 'a')).toBe('queued');
    expect(routeTerminalInput(gate, 'b')).toBe('queued');
    expect(promoteTerminalInput(gate)).toEqual(['a', 'b']);
    expect(routeTerminalInput(gate, 'c')).toBe('socket');
    expect(gate.queue).toEqual([]);
    expect(promoteTerminalInput(gate)).toEqual([]);
  });

  it('flushes a pending queue through invoke once, without mixing later socket writes', () => {
    const gate = createTerminalInputGate('ws://127.0.0.1:1/t/s?token=ab');
    routeTerminalInput(gate, 'a');
    routeTerminalInput(gate, 'b');
    expect(demoteTerminalInput(gate)).toEqual(['a', 'b']);
    expect(routeTerminalInput(gate, 'c')).toBe('invoke');
    expect(demoteTerminalInput(gate)).toEqual([]);
  });

  it('drops back to invoke after the socket was already open', () => {
    const gate = createTerminalInputGate('ws://127.0.0.1:1/t/s?token=ab');
    promoteTerminalInput(gate);
    expect(demoteTerminalInput(gate)).toEqual([]);
    expect(routeTerminalInput(gate, 'z')).toBe('invoke');
  });
});
