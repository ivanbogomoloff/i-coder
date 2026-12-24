import { get } from 'svelte/store';
import { ui } from './app';
import { createId, type PersistedPlan, type PlanQuestion, type PlanStatus } from '../types';
import { planState } from './plan-state';
import {
  activeSessionId,
  hasChatSession,
  readSessionMessages,
  readSessionPlan,
  reconcilePlanTabs,
  replaceSessionMessage,
  writeSessionPlan,
} from './chat-sessions';
import {
  applyTaskProgressToMarkdown,
  extractPlanMarkdown,
  findSectionForStage,
  isSearchRefusalDraft,
  markAllTasksCompleted,
  parsePlanSections,
  parsePlanTasks,
} from '../agent/plan-checklist';
import { parsePlanQuestions } from '../agent/plan-questions';
import type { StageEvent } from '../agent/xml-protocol';
import {
  ensurePlanTabOpen,
  focusPlanTab,
  isPlanSessionTabLocked,
  isPlanTab,
  lockPlanSessionTab,
  unlockPlanSessionTab,
} from '../fs/editor';
import { getArchivedPlan, upsertArchivedPlan } from './plan-archive';

export type { PlanStatus };
export { planState };

export type PlanState = PersistedPlan;

function planTarget(sessionId?: string): string {
  return sessionId || activeSessionId();
}

function planOf(sessionId?: string): PlanState | null {
  const id = planTarget(sessionId);
  if (!id) return get(planState);
  return readSessionPlan(id);
}

function commitPlan(sessionId: string | undefined, next: PlanState | null) {
  const id = planTarget(sessionId);
  if (!id) {
    planState.set(next);
    return;
  }
  writeSessionPlan(id, next);
}

/** True when the plan finished successfully. */
export function isPlanFullyCompleted(
  plan: { status?: PlanStatus } | null | undefined,
): boolean {
  return plan?.status === 'completed';
}

export function hasPlanTab(): boolean {
  return get(ui).openTabs.some((path) => isPlanTab(path)) || get(planState) != null;
}

export function isPlanExecuting(): boolean {
  return get(planState)?.status === 'executing';
}

const draftingSessions = new Set<string>();

function planIsShowable(plan: PlanState | null): boolean {
  const markdown = plan?.markdown.trim() ?? '';
  if (markdown && !isSearchRefusalDraft(markdown)) return true;
  return (plan?.questions?.length ?? 0) > 0;
}

function questionsFromReply(assistantReply: string, fallback?: string): PlanQuestion[] | undefined {
  const fromReply = parsePlanQuestions(assistantReply);
  if (fromReply.length) return fromReply;
  if (fallback) {
    const fromFallback = parsePlanQuestions(fallback);
    if (fromFallback.length) return fromFallback;
  }
  return undefined;
}

function focusPlanIfVisible(sessionId?: string) {
  const id = planTarget(sessionId);
  if (!id || isPlanSessionTabLocked(id)) return;
  if (id === activeSessionId()) focusPlanTab(id);
}

/** Begin / refresh draft while plan reply is streaming. */
export function upsertPlanDraft(assistantReply: string, sessionId?: string) {
  const markdown = extractPlanMarkdown(assistantReply);
  const prev = planOf(sessionId);
  if (isSearchRefusalDraft(markdown) || isSearchRefusalDraft(assistantReply)) return;
  const tasks = parsePlanTasks(markdown);
  // Exploration turns are thoughts and tool tags only — keep the draft already on screen.
  if (!markdown.trim()) {
    if (!prev) commitPlan(sessionId, { markdown: '', tasks: [], status: 'drafting' });
    else if (prev.status !== 'executing') commitPlan(sessionId, { ...prev, status: 'drafting' });
    return;
  }
  commitPlan(sessionId, {
    ...(prev?.id ? { id: prev.id } : {}),
    markdown,
    tasks,
    status: prev?.status === 'executing' ? 'executing' : 'drafting',
    ...(prev?.questions?.length ? { questions: prev.questions } : {}),
  });
}

/** Stamp archive id on the latest plan-mode assistant reply in the session. */
function stampPlanIdOnLastPlanReply(sessionId: string, planId: string): string | null {
  const list = readSessionMessages(sessionId);
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (message?.role !== 'assistant' || !message.planReply) continue;
    replaceSessionMessage(sessionId, { ...message, planId });
    return message.id;
  }
  return null;
}

/** Finalize plan after <done />. */
export function upsertPlanReady(assistantReply: string, sessionId?: string, questionSource?: string) {
  const extracted = extractPlanMarkdown(assistantReply);
  if (isSearchRefusalDraft(extracted) || isSearchRefusalDraft(assistantReply)) return;
  const prev = planOf(sessionId);
  const questions = questionsFromReply(assistantReply, questionSource);
  const markdown = extracted.trim() ? extracted : questions && prev?.markdown.trim() ? prev.markdown : extracted;
  const tasks = parsePlanTasks(markdown);
  const status: PlanStatus = tasks.length && !questions?.length ? 'ready' : 'drafting';
  const sid = planTarget(sessionId);
  // New ready result → new archive id (correction runs keep older message buttons).
  const planId = status === 'ready' ? createId() : undefined;
  const next: PersistedPlan = {
    ...(planId ? { id: planId } : {}),
    markdown,
    tasks,
    status,
    ...(questions?.length ? { questions } : {}),
  };
  commitPlan(sessionId, next);
  if (planId && sid && planIsShowable(next)) {
    const messageId = stampPlanIdOnLastPlanReply(sid, planId) ?? '';
    upsertArchivedPlan({
      id: planId,
      sessionId: sid,
      messageId,
      savedAt: Date.now(),
      plan: { ...next, id: planId },
    });
  }
  focusPlanIfVisible(sessionId);
}

/** Reopen an archived plan into the session after cancel (or focus if already active). */
export function openArchivedPlan(planId: string, sessionId?: string) {
  if (!planId) return;
  const sid = planTarget(sessionId);
  if (!sid) return;
  const current = planOf(sid);
  if (current?.id === planId && planIsShowable(current)) {
    focusPlanTab(sid);
    return;
  }
  const entry = getArchivedPlan(planId);
  if (!entry) return;
  commitPlan(sid, { ...entry.plan, id: entry.id });
  focusPlanIfVisible(sid);
}

/**
 * Hide this session's plan tab while the first draft is being written.
 * When a showable plan already exists (correction run), keep the tab open with the current plan;
 * it is updated by finishPlanDraft once the run stops.
 */
export function beginPlanDraft(sessionId?: string) {
  const id = planTarget(sessionId);
  if (!id) return;
  draftingSessions.add(id);
  if (!planIsShowable(planOf(id))) lockPlanSessionTab(id);
}

/**
 * Publish the plan once the drafting run has stopped.
 * An empty reply or a search refusal leaves the previous plan and does not open a tab.
 */
export function finishPlanDraft(
  sessionId: string | undefined,
  assistantReply: string | null,
  questionSource?: string,
) {
  const id = planTarget(sessionId);
  if (!id || !draftingSessions.has(id)) return;
  draftingSessions.delete(id);
  unlockPlanSessionTab(id);
  if (!hasChatSession(id)) return;
  const raw = assistantReply?.trim() ?? '';
  const extracted = raw ? extractPlanMarkdown(raw) : '';
  const questions = questionsFromReply(raw, questionSource);
  const body = extracted.trim() ? extracted : raw;
  const prev = planOf(id);
  // A correction reply without an extractable plan (tool tags / thoughts only) must not wipe the current plan.
  const noPlanInReply = !extracted.trim() && !questions?.length && planIsShowable(prev);
  if (
    (!body.trim() && !questions?.length) ||
    isSearchRefusalDraft(body) ||
    isSearchRefusalDraft(raw) ||
    noPlanInReply
  ) {
    if (planIsShowable(prev)) ensurePlanTabOpen(id, id === activeSessionId());
    return;
  }
  upsertPlanReady(raw || questionSource || '', id, questionSource);
}

/** Drop unanswered questions after the user submits the survey or sends another plan message. */
export function clearPlanQuestions(sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev?.questions?.length) return;
  const { questions: _questions, ...rest } = prev;
  commitPlan(sessionId, rest);
}

/** Replace the plan text and rebuild tasks from checklist marks. Status stays as it is. */
export function replacePlanMarkdown(markdown: string, sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev || prev.markdown === markdown) return;
  commitPlan(sessionId, { ...prev, markdown, tasks: parsePlanTasks(markdown) });
}

export function setPlanStatus(status: PlanStatus, sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev) return;
  commitPlan(sessionId, { ...prev, status });
}

function commitTasks(p: PlanState, tasks: PlanState['tasks']): PlanState {
  return { ...p, tasks, markdown: applyTaskProgressToMarkdown(p.markdown, tasks) };
}

export function togglePlanTask(id: string, sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev) return;
  const tasks = prev.tasks.map((t) => {
    if (t.id !== id) return t;
    const completed = !t.completed;
    return { ...t, completed, progress: completed ? ('completed' as const) : ('pending' as const) };
  });
  commitPlan(sessionId, commitTasks(prev, tasks));
}

/** start_stage → [/] for the stage; complete_stage → [x] for every task in it. */
export function applyPlanStageEvent(event: StageEvent, sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev) return;
  const sections = parsePlanSections(prev.markdown, prev.tasks);
  const section = findSectionForStage(sections, event.name);
  if (!section) return;
  const ids = new Set(section.taskIds);
  const tasks = prev.tasks.map((t) => {
    if (!ids.has(t.id)) return t;
    if (event.type === 'complete_stage') {
      return { ...t, completed: true, progress: 'completed' as const };
    }
    if (t.completed || t.progress === 'completed') return t;
    return { ...t, completed: false, progress: 'in_progress' as const };
  });
  commitPlan(sessionId, commitTasks(prev, tasks));
}

function planPathKey(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Mark the first incomplete checklist row whose file matches a successful write. */
export function completePlanTaskForPath(pathLabel: string, sessionId?: string) {
  const candidates = new Set(
    pathLabel
      .split('→')
      .map((part) => planPathKey(part))
      .filter(Boolean),
  );
  if (!candidates.size) return;
  const prev = planOf(sessionId);
  if (!prev) return;
  let marked = false;
  const tasks = prev.tasks.map((t) => {
    if (marked || t.completed) return t;
    if (!candidates.has(planPathKey(t.filePath))) return t;
    marked = true;
    return { ...t, completed: true, progress: 'completed' as const };
  });
  if (marked) commitPlan(sessionId, commitTasks(prev, tasks));
}

/** Plan finished successfully — keep tab open with completed status. */
export function completeAllPlanTasks(sessionId?: string) {
  const prev = planOf(sessionId);
  if (!prev) return;
  const tasks = markAllTasksCompleted(prev.tasks);
  commitPlan(sessionId, { ...commitTasks(prev, tasks), status: 'completed' });
  focusPlanIfVisible(sessionId);
}

/** Cancel one session's plan and close its tab. Caller should stop that run if needed. */
export function cancelPlan(sessionId?: string) {
  const id = planTarget(sessionId);
  if (id) {
    draftingSessions.delete(id);
    unlockPlanSessionTab(id);
  }
  commitPlan(id, null);
}

export function focusExistingPlanTab(sessionId?: string) {
  const id = planTarget(sessionId);
  if (!id || isPlanSessionTabLocked(id)) return;
  if (planIsShowable(planOf(id))) focusPlanTab(id);
}

/** After workspace tab restore: one tab per session that has a showable plan. */
export function syncPlanTabWithState() {
  reconcilePlanTabs();
}
