import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFs } from './workspace';
import { createFakeRoot } from './testing/fake-handles';

function setup() {
  const fake = createFakeRoot();
  const ws = new WorkspaceFs(fake.root);
  return { ...fake, ws };
}

describe('WorkspaceFs writes', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries once when the lock is released shortly after', async () => {
    const { ws, file, stats } = setup();
    await ws.writeFile('a.txt', 'one');
    const handle = file('a.txt')!;
    handle.locked = true;
    setTimeout(() => {
      handle.locked = false;
    }, 50);

    await ws.writeFile('a.txt', 'two');

    expect(handle.text).toBe('two');
    expect(stats.lockConflicts).toBe(1);
  });

  it('reports the path when the lock never clears', async () => {
    const { ws, file } = setup();
    await ws.writeFile('locked.txt', 'x');
    file('locked.txt')!.locked = true;

    const err = await ws.writeFile('locked.txt', 'y').then(
      () => null,
      (e: Error) => e,
    );

    expect(err).not.toBeNull();
    expect(err!.name).toBe('NoModificationAllowedError');
    expect(err!.message).toContain('locked.txt');
    expect(err!.message).toContain('другой программе');
  });

  it('aborts the writable when write() fails, so the lock is released', async () => {
    const { ws, file } = setup();
    await ws.writeFile('b.txt', 'before');
    const handle = file('b.txt')!;
    handle.failNextWrite = true;

    await expect(ws.writeFile('b.txt', 'after')).rejects.toThrow('simulated write failure');

    expect(handle.locked).toBe(false);
    await ws.writeFile('b.txt', 'after');
    expect(handle.text).toBe('after');
  });

  it('serializes overlapping writes to the same file without lock conflicts', async () => {
    const { ws, file, stats } = setup();
    await ws.writeFile('c.txt', 'start');
    const conflictsBefore = stats.lockConflicts;

    await Promise.all([ws.writeFile('c.txt', '1'), ws.writeFile('c.txt', '2'), ws.writeFile('c.txt', '3')]);

    expect(file('c.txt')!.text).toBe('3');
    expect(stats.lockConflicts).toBe(conflictsBefore);
  });

  it('does not write anything on read-only operations used when a folder opens', async () => {
    const { ws, stats } = setup();
    await ws.createDirectory('src');
    await ws.writeFile('src/index.ts', 'export {};\n');
    await ws.writeFile('.gitignore', 'dist\n');
    const createsBefore = stats.createWritableCalls;
    const lookupsBefore = stats.createLookups;

    await ws.listDir('');
    await ws.walkTree(4);
    await ws.readFile('src/index.ts');
    await ws.exists('.git');
    await ws.listChildNames('src');

    expect(stats.createWritableCalls).toBe(createsBefore);
    expect(stats.createLookups).toBe(lookupsBefore);
  });
});
