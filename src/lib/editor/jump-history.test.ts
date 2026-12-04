import { describe, expect, it } from 'vitest';
import {
  acceptTabChange,
  emptyJumpStack,
  historyEntriesForJump,
  moveJump,
  popJumpAction,
  pushJump,
  type JumpLocation,
} from './jump-history';

function loc(path: string, line: number, column = 0): JumpLocation {
  return { path, line, column };
}

function atLine1(path: string): JumpLocation {
  return loc(path, 1);
}

describe('jump history', () => {
  it('returns to the caret that was left behind', () => {
    let stack = emptyJumpStack();
    stack = pushJump(stack, loc('a.ts', 45, 3), loc('b.ts', 2, 1));
    const destinationId = stack.entries[1]?.id;
    const back = moveJump(stack, -1, loc('b.ts', 9, 0));
    expect(back?.entries[back.index]).toMatchObject(loc('a.ts', 45, 3));
    const forward = moveJump(back!, 1, loc('a.ts', 45, 3));
    expect(forward?.entries[forward.index]).toMatchObject(loc('b.ts', 9, 0));
    expect(forward?.entries[forward.index]?.id).toBe(destinationId);
  });

  it('drops the forward tail when a new jump starts', () => {
    let stack = pushJump(emptyJumpStack(), loc('a.ts', 1), loc('b.ts', 2));
    const originId = stack.entries[0]?.id;
    stack = moveJump(stack, -1, loc('b.ts', 2))!;
    stack = pushJump(stack, loc('a.ts', 1), loc('c.ts', 8));
    expect(stack.entries.map((item) => item.path)).toEqual(['a.ts', 'c.ts']);
    expect(stack.index).toBe(1);
    expect(stack.entries[0]?.id).toBe(originId);
  });

  it('keeps at most 30 positions', () => {
    let stack = emptyJumpStack();
    for (let i = 0; i < 40; i += 1) {
      stack = pushJump(stack, loc('a.ts', i + 1), loc('b.ts', i + 1));
    }
    expect(stack.entries).toHaveLength(30);
    expect(stack.index).toBe(29);
    expect(stack.entries[0]?.line).toBe(26);
  });

  it('pushes the origin and the destination on the first jump, then only the destination', () => {
    const empty = emptyJumpStack();
    const first = pushJump(empty, loc('a.ts', 10), loc('b.ts', 2));
    expect(first.entries.map((entry) => entry.id)).toEqual([1, 2]);
    expect(historyEntriesForJump(empty, first)).toEqual([1, 2]);
    expect(historyEntriesForJump(first, first)).toEqual([]);

    const second = pushJump(first, loc('b.ts', 2), loc('c.ts', 4));
    expect(historyEntriesForJump(first, second)).toEqual([3]);
  });

  it('ignores browser navigation when the jump stack is empty', () => {
    expect(popJumpAction(emptyJumpStack(), null)).toEqual({ action: 'ignore' });
    expect(popJumpAction(emptyJumpStack(), { icoderJump: 0 })).toEqual({ action: 'ignore' });
  });

  it('moves to the entry whose id is stored in the browser state', () => {
    const stack = pushJump(emptyJumpStack(), loc('a.ts', 10), loc('b.ts', 2));
    expect(popJumpAction(stack, { icoderJump: stack.entries[0]?.id })).toEqual({ action: 'move', index: 0 });
    expect(popJumpAction(stack, { icoderJump: stack.entries[1]?.id })).toEqual({ action: 'ignore' });
  });

  it('stays put when the browser leaves the jump entries', () => {
    const stack = pushJump(emptyJumpStack(), loc('a.ts', 10), loc('b.ts', 2));
    expect(popJumpAction(stack, null)).toEqual({ action: 'stay' });
    expect(popJumpAction(stack, { icoderJump: 9 })).toEqual({ action: 'stay' });
  });

  it('keeps a stable id after the stack is full', () => {
    let stack = pushJump(emptyJumpStack(), loc('a.ts', 1), loc('b.ts', 1));
    const lostId = stack.entries[0]?.id ?? 0;
    for (let i = 0; i < 40; i += 1) {
      const from = stack.entries[stack.index];
      stack = pushJump(stack, from, loc(`f${i}.ts`, 1));
    }
    expect(stack.entries).toHaveLength(30);
    expect(stack.entries.some((entry) => entry.id === lostId)).toBe(false);
    const previous = stack.entries[stack.index - 1];
    const newest = stack.entries[stack.index];
    expect(newest?.id).not.toBe(previous?.id);
    expect(popJumpAction(stack, { icoderJump: previous?.id })).toEqual({
      action: 'move',
      index: stack.index - 1,
    });
    expect(popJumpAction(stack, { icoderJump: lostId })).toEqual({ action: 'stay' });

    const again = pushJump(stack, newest, loc('z.ts', 1));
    const pushed = historyEntriesForJump(stack, again);
    expect(pushed).toEqual([again.entries[again.index]?.id]);
    expect(pushed[0]).not.toBe(newest?.id);
  });

  it('records tab visits and walks back to a tab that was left', () => {
    let previous: string | null = null;
    let stack = emptyJumpStack();
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'a.ts', atLine1));
    expect(stack.entries).toHaveLength(0);

    ({ stack, previous } = acceptTabChange(false, stack, previous, 'b.ts', atLine1));
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'c.ts', atLine1));
    expect(stack.entries.map((entry) => entry.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);

    const back = moveJump(stack, -1, loc('c.ts', 4));
    expect(back?.entries[back.index]).toMatchObject(loc('b.ts', 1));
    const backAgain = moveJump(back!, -1, loc('b.ts', 1));
    expect(backAgain?.entries[backAgain.index]).toMatchObject(loc('a.ts', 1));
  });

  it('keeps a closed tab behind the cursor so back returns to it', () => {
    let previous: string | null = null;
    let stack = emptyJumpStack();
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'a.ts', atLine1));
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'b.ts', atLine1));
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'a.ts', atLine1));
    expect(stack.entries.map((entry) => entry.path)).toEqual(['a.ts', 'b.ts', 'a.ts']);
    const back = moveJump(stack, -1, loc('a.ts', 1));
    expect(back?.entries[back.index]?.path).toBe('b.ts');
  });

  it('does not record a second point when a definition jump already landed on the tab', () => {
    const stack = pushJump(emptyJumpStack(), loc('a.ts', 10, 2), loc('b.ts', 4, 1));
    const next = acceptTabChange(false, stack, 'a.ts', 'b.ts', atLine1);
    expect(next.stack).toBe(stack);
    expect(next.previous).toBe('b.ts');
    expect(next.stack.entries[next.stack.index]).toMatchObject(loc('b.ts', 4, 1));
  });

  it('does not record a tab change while history is being applied', () => {
    const stack = pushJump(emptyJumpStack(), loc('a.ts', 1), loc('b.ts', 2));
    const next = acceptTabChange(true, stack, 'b.ts', 'a.ts', atLine1);
    expect(next.stack).toBe(stack);
    expect(next.previous).toBe('a.ts');
  });

  it('keeps the implicit flag when a tab is focused before its caret is known', () => {
    const implicit = (path: string): JumpLocation => ({ path, line: 1, column: 0, implicit: true });
    let previous: string | null = null;
    let stack = emptyJumpStack();
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'a.ts', implicit));
    ({ stack, previous } = acceptTabChange(false, stack, previous, 'b.ts', implicit));
    expect(stack.entries[0]).toMatchObject({ path: 'a.ts', line: 1, column: 0, implicit: true });
    expect(stack.entries[1]).toMatchObject({ path: 'b.ts', line: 1, column: 0, implicit: true });
    expect(previous).toBe('b.ts');
  });

  it('replaces an implicit slot of the same file and keeps its id', () => {
    const opened = pushJump(
      emptyJumpStack(),
      { path: 'a.ts', line: 1, column: 0, implicit: true },
      { path: 'b.ts', line: 1, column: 0, implicit: true },
    );
    const slotId = opened.entries[1]?.id;
    const jumped = pushJump(opened, loc('b.ts', 40, 2), loc('c.ts', 8, 1));
    expect(jumped.entries.map((entry) => `${entry.path}:${entry.line}`)).toEqual(['a.ts:1', 'b.ts:40', 'c.ts:8']);
    expect(jumped.entries[1]).toMatchObject({ line: 40, column: 2, id: slotId });
    expect(jumped.entries[1]?.implicit).toBeUndefined();
    expect(historyEntriesForJump(opened, jumped)).toEqual([jumped.entries[2]?.id]);
  });

  it('does not leave a line-1 step in front of the first real jump from that file', () => {
    let stack = pushJump(
      emptyJumpStack(),
      { path: 'a.ts', line: 1, column: 0, implicit: true },
      { path: 'b.ts', line: 4, column: 0, implicit: true },
    );
    stack = moveJump(stack, -1, loc('b.ts', 4, 0))!;
    const originId = stack.entries[0]?.id;
    stack = pushJump(stack, loc('a.ts', 80, 4), loc('c.ts', 2, 1));
    expect(stack.entries.map((entry) => entry.path)).toEqual(['a.ts', 'c.ts']);
    expect(stack.entries[0]).toMatchObject({ line: 80, column: 4, id: originId });
    expect(stack.entries[0]?.implicit).toBeUndefined();
  });

  it('does not overwrite the current slot with a caret from another file', () => {
    const stack = pushJump(emptyJumpStack(), loc('a.ts', 45, 3), loc('b.ts', 2, 1));
    const back = moveJump(stack, -1, loc('a.ts', 9, 0));
    expect(back?.entries[1]).toMatchObject(loc('b.ts', 2, 1));
    expect(back?.entries[back.index]).toMatchObject(loc('a.ts', 45, 3));
  });
});
