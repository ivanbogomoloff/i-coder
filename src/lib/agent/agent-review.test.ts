import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../fs/store', () => ({
  fsStore: {
    subscribe: (fn: (value: null) => void) => {
      fn(null);
      return () => {};
    },
  },
}));

import { agentTurnDiff, recordAgentCreate, recordAgentEdit, recordAgentRename, resetAgentReview } from './agent-review';

describe('agent review snapshots', () => {
  beforeEach(() => {
    resetAgentReview();
  });

  it('keeps the first baseline across edits of one file in one turn', () => {
    recordAgentEdit('t1', 'a.ts', 'a\n', 'b\n');
    recordAgentEdit('t1', 'a.ts', 'b\n', 'c\n');
    recordAgentEdit('t2', 'a.ts', 'c\n', 'd\n');
    expect(agentTurnDiff('t1', 'a.ts')).toEqual({ before: 'a\n', after: 'c\n' });
    expect(agentTurnDiff('t2', 'a.ts')).toEqual({ before: 'c\n', after: 'd\n' });
  });

  it('shows an empty left side for a file created in the turn', () => {
    recordAgentCreate('t1', 'new.ts', 'hi\n');
    recordAgentEdit('t1', 'new.ts', 'hi\n', 'hi!\n');
    expect(agentTurnDiff('t1', 'new.ts')).toEqual({ before: '', after: 'hi!\n' });
    expect(agentTurnDiff('t2', 'old.ts')).toBeNull();
  });

  it('follows a rename so a later edit stays on the same snapshot', () => {
    recordAgentEdit('turn', 'a.ts', 'one\n', 'two\n');
    recordAgentRename('turn', 'a.ts', 'b.ts');
    recordAgentEdit('turn', 'b.ts', 'two\n', 'three\n');
    expect(agentTurnDiff('turn', 'a.ts')).toEqual({ before: 'one\n', after: 'three\n' });
    expect(agentTurnDiff('turn', 'b.ts')).toEqual({ before: 'one\n', after: 'three\n' });
  });

  it('returns nothing when the turn did not write that file', () => {
    recordAgentEdit('turn', 'a.ts', 'a\n', 'b\n');
    expect(agentTurnDiff('turn', 'other.ts')).toBeNull();
    expect(agentTurnDiff('', 'a.ts')).toBeNull();
  });
});
