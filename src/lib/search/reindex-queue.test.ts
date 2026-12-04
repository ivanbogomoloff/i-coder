import { describe, expect, it } from 'vitest';
import { createCoalescedRunner } from './reindex-queue';

/** Manually resolved pass, so a test controls exactly when a walk "finishes". */
function deferredPass() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('createCoalescedRunner', () => {
  it('runs one pass for a single call', async () => {
    let runs = 0;
    const run = createCoalescedRunner(async () => {
      runs += 1;
    });
    await run();
    expect(runs).toBe(1);
  });

  it('merges calls made during a running pass into one trailing pass', async () => {
    let runs = 0;
    const gates: ReturnType<typeof deferredPass>[] = [];
    const run = createCoalescedRunner(async () => {
      runs += 1;
      const gate = deferredPass();
      gates.push(gate);
      await gate.promise;
    });

    const first = run();
    const second = run();
    const third = run();
    expect(runs).toBe(1);

    gates[0].resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(2);

    gates[1].resolve();
    await Promise.all([first, second, third]);
    expect(runs).toBe(2);
  });

  it('shares one promise between coalesced callers', async () => {
    const gate = deferredPass();
    const run = createCoalescedRunner(() => gate.promise);
    const first = run();
    const second = run();
    expect(second).toBe(first);
    gate.resolve();
    await first;
  });

  it('starts a fresh pass for a call after the queue is idle', async () => {
    let runs = 0;
    const run = createCoalescedRunner(async () => {
      runs += 1;
    });
    await run();
    await run();
    expect(runs).toBe(2);
  });

  it('keeps the queue usable after a failing pass', async () => {
    let runs = 0;
    const run = createCoalescedRunner(async () => {
      runs += 1;
      if (runs === 1) throw new Error('walk failed');
    });
    await expect(run()).rejects.toThrow('walk failed');
    await run();
    expect(runs).toBe(2);
  });
});
