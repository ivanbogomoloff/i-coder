/**
 * Collects file changes made by the agent during one run. The index is updated
 * once, after the run ends (done, step limit, abort or error), instead of on every
 * edit. Pure bookkeeping: no imports from the embedding service (avoids cycles).
 *
 * Entries are keyed by project, then by session, so a run that outlives a project
 * switch still writes its changes to the right project.
 */

export type AgentDirtyKind = 'write' | 'delete';

type Dirty = Map<string, AgentDirtyKind>;

const buckets = new Map<string, Map<string, Dirty>>();
const workspaceProject = new WeakMap<object, string>();
let currentProject = '';
let listener: ((projectKey: string) => void) | null = null;

/** Project shown in the editor now; the fallback for workspaces that were never bound. */
export function setAgentScopeProject(projectKey: string): void {
  currentProject = projectKey;
}

/** Ties a workspace object to its project, so late writes from an old run stay on that project. */
export function bindWorkspaceToProject(fs: object, projectKey: string): void {
  workspaceProject.set(fs, projectKey);
}

/** Fires after any change so the service can persist the project's pending set. */
export function onAgentDirtyChange(fn: (projectKey: string) => void): void {
  listener = fn;
}

function projectFor(fs: object): string {
  return workspaceProject.get(fs) ?? currentProject;
}

function note(sessionId: string, fs: object, path: string, kind: AgentDirtyKind): void {
  const projectKey = projectFor(fs);
  if (!projectKey) return;
  let sessions = buckets.get(projectKey);
  if (!sessions) {
    sessions = new Map();
    buckets.set(projectKey, sessions);
  }
  let dirty = sessions.get(sessionId);
  if (!dirty) {
    dirty = new Map();
    sessions.set(sessionId, dirty);
  }
  // Last kind wins; re-inserting moves the path to the end of the run's order.
  dirty.delete(path);
  dirty.set(path, kind);
  listener?.(projectKey);
}

export function noteAgentWrite(sessionId: string, fs: object, path: string): void {
  note(sessionId, fs, path, 'write');
}

export function noteAgentDelete(sessionId: string, fs: object, path: string): void {
  note(sessionId, fs, path, 'delete');
}

/** Synchronously removes and returns one session's changes for a project. */
export function takeAgentDirty(sessionId: string, projectKey: string): Dirty {
  const sessions = buckets.get(projectKey);
  const dirty = sessions?.get(sessionId);
  if (!sessions || !dirty) return new Map();
  sessions.delete(sessionId);
  if (!sessions.size) buckets.delete(projectKey);
  listener?.(projectKey);
  return dirty;
}

/** Removes and merges every session's changes for a project (used when it reopens). */
export function takeAllAgentDirty(projectKey: string): Dirty {
  const merged: Dirty = new Map();
  const sessions = buckets.get(projectKey);
  if (!sessions) return merged;
  for (const dirty of sessions.values()) {
    for (const [path, kind] of dirty) {
      merged.delete(path);
      merged.set(path, kind);
    }
  }
  buckets.delete(projectKey);
  listener?.(projectKey);
  return merged;
}

/** Non-destructive view of a project's pending changes, for persistence. */
export function snapshotAgentDirty(projectKey: string): Record<string, AgentDirtyKind> {
  const out: Record<string, AgentDirtyKind> = {};
  for (const dirty of buckets.get(projectKey)?.values() ?? []) {
    for (const [path, kind] of dirty) out[path] = kind;
  }
  return out;
}
