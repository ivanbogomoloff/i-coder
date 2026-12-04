import { describe, expect, it } from 'vitest';
import { withFileQueue, withFileQueues } from './file-queue';

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('file queue', () => {
  it('runs tasks for one path in order and treats equivalent paths as the same key', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const first = withFileQueue('src/a.ts', () => {
      order.push('first-start');
      return new Promise<void>((resolve) => {
        releaseFirst = () => {
          order.push('first-end');
          resolve();
        };
      });
    });
    await flush();
    const second = withFileQueue('./src/a.ts', async () => {
      order.push('second');
    });
    await flush();
    expect(order).toEqual(['first-start']);
    releaseFirst();
    await first;
    await second;
    expect(order).toEqual(['first-start', 'first-end', 'second']);
  });

  it('lets different paths run at the same time', async () => {
    let releaseA!: () => void;
    const hold = withFileQueue('a.ts', () => new Promise<void>((resolve) => {
      releaseA = resolve;
    }));
    await flush();
    let ran = false;
    await withFileQueue('b.ts', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    releaseA();
    await hold;
  });

  it('skips an aborted waiter and lets the next task run', async () => {
    let releaseFirst!: () => void;
    const first = withFileQueue('wait.ts', () => new Promise<void>((resolve) => {
      releaseFirst = resolve;
    }));
    await flush();
    const controller = new AbortController();
    let ran = false;
    const waiting = withFileQueue(
      'wait.ts',
      async () => {
        ran = true;
      },
      controller.signal,
    );
    const next = withFileQueue('wait.ts', async () => 'next');
    controller.abort();
    releaseFirst();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await expect(next).resolves.toBe('next');
    expect(ran).toBe(false);
    await first;
  });

  it('locks both rename paths in one order so the queues cannot deadlock', async () => {
    const order: string[] = [];
    let releaseHold!: () => void;
    const hold = withFileQueues(['b.ts', 'a.ts'], () => {
      order.push('hold');
      return new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
    });
    await flush();
    const other = withFileQueues(['a.ts', 'b.ts'], async () => {
      order.push('other');
    });
    await flush();
    expect(order).toEqual(['hold']);
    releaseHold();
    await hold;
    await other;
    expect(order).toEqual(['hold', 'other']);
  });
});
