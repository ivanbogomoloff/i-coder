import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../types';

vi.mock('../stores/chat-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/chat-sessions')>();
  return { ...actual, readSessionMessages: vi.fn(() => []) };
});

import { readSessionMessages } from '../stores/chat-sessions';
import { terminalChangedFiles } from './loop';

const readMock = vi.mocked(readSessionMessages);

function tool(toolName: string, toolPath: string, content: string): ChatMessage {
  return { id: `${toolName}-${toolPath}`, role: 'tool', toolName, toolPath, content, createdAt: 0 };
}

describe('terminalChangedFiles', () => {
  it('lists created and edited files once, most recent last', () => {
    readMock.mockReturnValueOnce([
      tool('create_file', 'src/a.ts', 'РЕЗУЛЬТАТ create_file для src/a.ts: OK'),
      tool('edit_file', 'src/b.ts', '<tool_output>File "src/b.ts" updated successfully.</tool_output>'),
      tool('edit_file', 'src/a.ts', '<tool_output>File "src/a.ts" updated successfully.</tool_output>'),
    ]);
    expect(terminalChangedFiles('s1')).toEqual(['src/b.ts', 'src/a.ts']);
  });

  it('skips failed edits, reads and run_command results', () => {
    readMock.mockReturnValueOnce([
      tool('edit_file', 'src/c.ts', 'Error (edit_file src/c.ts): SEARCH block not found'),
      tool('read_file', 'src/d.ts', 'file body'),
      tool('run_command', 'npm test', '<tool_response>...</tool_response>'),
    ]);
    expect(terminalChangedFiles('s2')).toEqual([]);
  });
});
