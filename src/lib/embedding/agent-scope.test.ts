import { describe, expect, it, vi } from 'vitest';
import {
  bindWorkspaceToProject,
  noteAgentDelete,
  noteAgentWrite,
  onAgentDirtyChange,
  setAgentScopeProject,
  snapshotAgentDirty,
  takeAgentDirty,
  takeAllAgentDirty,
} from './agent-scope';

// Each test uses its own project key: the module keeps state across tests.
let counter = 0;
function fresh() {
  const key = `proj-${++counter}`;
  const fs = {};
  bindWorkspaceToProject(fs, key);
  return { key, fs };
}

describe('agent-scope', () => {
  it('last kind wins for a path: write, delete, delete leaves delete', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    noteAgentDelete('s1', fs, 'a.ts');
    noteAgentDelete('s1', fs, 'a.ts');
    expect([...takeAgentDirty('s1', key)]).toEqual([['a.ts', 'delete']]);
  });

  it('delete followed by write leaves write', () => {
    const { key, fs } = fresh();
    noteAgentDelete('s1', fs, 'a.ts');
    noteAgentWrite('s1', fs, 'a.ts');
    expect([...takeAgentDirty('s1', key)]).toEqual([['a.ts', 'write']]);
  });

  it('take is synchronous and empties the session: a second take is empty', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    noteAgentWrite('s1', fs, 'b.ts');

    const first = takeAgentDirty('s1', key);
    expect(first.size).toBe(2);
    expect(takeAgentDirty('s1', key).size).toBe(0);
  });

  it('a write after the snapshot lands in the next run, not the taken one', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    const taken = takeAgentDirty('s1', key);

    noteAgentWrite('s1', fs, 'b.ts');
    expect([...taken.keys()]).toEqual(['a.ts']);
    expect([...takeAgentDirty('s1', key).keys()]).toEqual(['b.ts']);
  });

  it('sessions of one project are kept apart until taken', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    noteAgentDelete('s2', fs, 'b.ts');

    expect([...takeAgentDirty('s2', key).keys()]).toEqual(['b.ts']);
    expect([...takeAgentDirty('s1', key).keys()]).toEqual(['a.ts']);
  });

  it('takeAllAgentDirty merges sessions and clears the project', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    noteAgentDelete('s2', fs, 'a.ts');
    noteAgentWrite('s2', fs, 'c.ts');

    const merged = takeAllAgentDirty(key);
    expect(merged.get('a.ts')).toBe('delete');
    expect(merged.get('c.ts')).toBe('write');
    expect(takeAllAgentDirty(key).size).toBe(0);
  });

  it('snapshot is non-destructive', () => {
    const { key, fs } = fresh();
    noteAgentWrite('s1', fs, 'a.ts');
    noteAgentDelete('s1', fs, 'b.ts');

    expect(snapshotAgentDirty(key)).toEqual({ 'a.ts': 'write', 'b.ts': 'delete' });
    expect(snapshotAgentDirty(key)).toEqual({ 'a.ts': 'write', 'b.ts': 'delete' });
    expect(takeAgentDirty('s1', key).size).toBe(2);
  });

  it('notifies the listener on change with the project key', () => {
    const listener = vi.fn();
    onAgentDirtyChange(listener);
    const { key, fs } = fresh();

    noteAgentWrite('s1', fs, 'a.ts');
    expect(listener).toHaveBeenLastCalledWith(key);
  });

  it('falls back to the current project for workspaces that were never bound', () => {
    const key = `proj-${++counter}`;
    setAgentScopeProject(key);
    const unbound = {};
    noteAgentWrite('s1', unbound, 'x.ts');
    expect([...takeAgentDirty('s1', key)]).toEqual([['x.ts', 'write']]);
  });

  it('ignores changes when no project is known', () => {
    const unbound = {};
    setAgentScopeProject('');
    noteAgentWrite('s-nowhere', unbound, 'y.ts');
    expect(takeAgentDirty('s-nowhere', '')).toEqual(new Map());
  });
});
