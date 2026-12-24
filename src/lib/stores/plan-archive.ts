import { get, writable } from 'svelte/store';
import type { PersistedPlan, PlanStatus, PlanTaskProgress } from '../types';
import { normalizePlanQuestions } from '../agent/plan-questions';
import { storageGet, storageSet } from '../platform/local-store';
import { currentProjectKey } from './project-history';

export const PLAN_ARCHIVE_MAX = 5;

export type PlanArchiveEntry = {
  id: string;
  sessionId: string;
  messageId: string;
  savedAt: number;
  plan: PersistedPlan;
};

/** Reactive set of archived plan ids for the current project (drives chat buttons). */
export const planArchiveIds = writable<Set<string>>(new Set());

function storageKey(projectKey: string): string {
  return `icoder.planArchive.v1:${projectKey}`;
}

function activeKey(): string {
  return currentProjectKey() ?? 'default';
}

function normalizeTaskProgress(raw: unknown, completed: boolean): PlanTaskProgress {
  if (raw === 'pending' || raw === 'in_progress' || raw === 'completed') return raw;
  return completed ? 'completed' : 'pending';
}

function normalizeArchivedPlan(raw: unknown): PersistedPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.markdown !== 'string') return null;
  if (!Array.isArray(p.tasks)) return null;
  const tasks = [];
  for (const item of p.tasks) {
    if (!item || typeof item !== 'object') return null;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || typeof t.action !== 'string') return null;
    if (typeof t.filePath !== 'string' || typeof t.description !== 'string') return null;
    const completed = t.completed === true;
    const progress = normalizeTaskProgress(t.progress, completed);
    tasks.push({
      id: t.id,
      action: t.action,
      filePath: t.filePath,
      description: t.description,
      completed: progress === 'completed',
      progress,
    });
  }
  const statusRaw = p.status;
  const status: PlanStatus =
    statusRaw === 'drafting' ||
    statusRaw === 'ready' ||
    statusRaw === 'executing' ||
    statusRaw === 'completed'
      ? statusRaw
      : 'ready';
  const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : undefined;
  const questions = normalizePlanQuestions(p.questions);
  const nextStatus = questions?.length && status === 'ready' ? 'drafting' : status;
  return {
    ...(id ? { id } : {}),
    markdown: p.markdown,
    tasks,
    status: nextStatus,
    ...(questions?.length ? { questions } : {}),
  };
}

function normalizeEntry(raw: unknown): PlanArchiveEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id.trim()) return null;
  if (typeof e.sessionId !== 'string') return null;
  if (typeof e.messageId !== 'string') return null;
  if (typeof e.savedAt !== 'number' || !Number.isFinite(e.savedAt)) return null;
  const plan = normalizeArchivedPlan(e.plan);
  if (!plan) return null;
  return {
    id: e.id.trim(),
    sessionId: e.sessionId,
    messageId: e.messageId,
    savedAt: e.savedAt,
    plan: { ...plan, id: plan.id ?? e.id.trim() },
  };
}

function readEntries(projectKey: string): PlanArchiveEntry[] {
  try {
    const raw = storageGet(storageKey(projectKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeEntry).filter((e): e is PlanArchiveEntry => e != null);
  } catch {
    return [];
  }
}

function writeEntries(projectKey: string, entries: PlanArchiveEntry[]) {
  try {
    storageSet(storageKey(projectKey), JSON.stringify(entries));
  } catch (error) {
    console.warn('[plan-archive] save failed', error);
  }
}

function syncIds(entries: PlanArchiveEntry[]) {
  planArchiveIds.set(new Set(entries.map((entry) => entry.id)));
}

/** Load archive ids for the open project (call on project activate). */
export function loadPlanArchiveForProject(projectKey = activeKey()) {
  syncIds(readEntries(projectKey));
}

/** Clear the reactive id set (project close). */
export function clearPlanArchiveStore() {
  planArchiveIds.set(new Set());
}

export function listPlanArchive(projectKey = activeKey()): PlanArchiveEntry[] {
  return readEntries(projectKey);
}

export function getArchivedPlan(id: string, projectKey = activeKey()): PlanArchiveEntry | null {
  if (!id) return null;
  return readEntries(projectKey).find((entry) => entry.id === id) ?? null;
}

export function hasArchivedPlan(id: string): boolean {
  if (!id) return false;
  if (get(planArchiveIds).has(id)) return true;
  return listPlanArchive().some((entry) => entry.id === id);
}

/**
 * Insert or replace by id. Keeps at most PLAN_ARCHIVE_MAX entries (oldest savedAt dropped).
 */
export function upsertArchivedPlan(entry: PlanArchiveEntry, projectKey = activeKey()) {
  const next: PlanArchiveEntry = {
    ...entry,
    id: entry.id.trim(),
    plan: { ...entry.plan, id: entry.plan.id ?? entry.id.trim() },
  };
  if (!next.id) return;
  let entries = readEntries(projectKey).filter((item) => item.id !== next.id);
  entries.push(next);
  entries.sort((a, b) => a.savedAt - b.savedAt);
  if (entries.length > PLAN_ARCHIVE_MAX) {
    entries = entries.slice(entries.length - PLAN_ARCHIVE_MAX);
  }
  writeEntries(projectKey, entries);
  syncIds(entries);
}
