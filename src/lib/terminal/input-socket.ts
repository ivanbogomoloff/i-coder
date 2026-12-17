export type TerminalInputMode = 'pending' | 'socket' | 'invoke';

export type TerminalInputGate = {
  mode: TerminalInputMode;
  /** Keystrokes held until the socket opens. Flushed in order, never mixed with invoke. */
  queue: string[];
};

/** No URL means the desktop bridge did not start; keystrokes stay on invoke. */
export function createTerminalInputGate(inputUrl: string): TerminalInputGate {
  return { mode: inputUrl ? 'pending' : 'invoke', queue: [] };
}

/** Where the next chunk must go. Pending chunks stay queued. */
export function routeTerminalInput(gate: TerminalInputGate, data: string): 'queued' | 'socket' | 'invoke' {
  if (gate.mode === 'invoke') return 'invoke';
  if (gate.mode === 'socket') return 'socket';
  gate.queue.push(data);
  return 'queued';
}

/** Socket is open. Later chunks go to the socket; returns what was waiting, in order. */
export function promoteTerminalInput(gate: TerminalInputGate): string[] {
  if (gate.mode !== 'pending') return [];
  gate.mode = 'socket';
  return gate.queue.splice(0, gate.queue.length);
}

/**
 * Handshake failed or the socket dropped. Later chunks use invoke.
 * Returns what was still waiting, in order. A second call returns nothing.
 */
export function demoteTerminalInput(gate: TerminalInputGate): string[] {
  if (gate.mode === 'invoke') return [];
  gate.mode = 'invoke';
  return gate.queue.splice(0, gate.queue.length);
}
