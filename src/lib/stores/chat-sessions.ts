import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import type {
  ChatMessage,
  ChatMode,
  FileEditMode,
  LlmCallUsage,
  ModelRequestSettings,
  PersistedPlan,
  SessionTokenUsage,
} from '../types';
import { createId } from '../types';
import { normalizeChatMode } from '../chat-mode';
import { isDesktop } from '../platform/detect';
import { normalizeModelRequest } from '../llm/model-request';
import { isSearchRefusalDraft } from '../agent/plan-checklist';
import { normalizePlan } from './persist';
import { activeModelId, bindModelRetarget, bindSessionReset, chatMode, messages, modelRequest, models, ui } from './app';
import { planState } from './plan-state';
import {
  PLAN_TAB,
  ensurePlanTabOpen,
  isPlanSessionTabLocked,
  isPlanTab,
  planTabSessionId,
  removeLegacyPlanTab,
  removePlanTab,
} from '../fs/editor';
import type { StreamPhase } from '../llm/icoder-stream';
import type { ChatMention } from './composer';
import type { DbEngine } from '../db/types';

/** Chat tab bound to one `.http` file. Mode stays agent. */
export type HttpClientSession = {
  path: string;
  /** 1-based METHOD line under the caret when the tab was opened. */
  line: number | null;
};

/** Chat tab bound to one inline automation script. Mode is agent or ask. */
export type AutomationScriptSession = {
  formKey: string;
};

/** Chat tab bound to one saved database connection. Mode stays agent. */
export type DbClientSession = {
  connectionId: string;
  name: string;
  engine: DbEngine;
  database: string;
  /** database.schema.table when the chat was opened from a table. */
  table: string | null;
};

export type ChatSession = {
  id: string;
  /** Stable number assigned at creation. Not reused when a neighbor is closed. */
  n: number;
  messages: ChatMessage[];
  plan: PersistedPlan | null;
  draftText: string;
  /** Model chosen for this session. Independent from the other sessions. */
  modelId: string | null;
  mode: ChatMode;
  /** Sampling preset, thinking and temperature for this session. */
  request: ModelRequestSettings;
  /** Skills pinned from the catalog. Their instructions are added to every sent message. */
  pinnedSkillIds?: string[];
  /** User-chosen tab label. Empty shows the first message, or the numbered tab before that. */
  title: string;
  /** Unix ms when the tab was created. Missing on chats saved before history. */
  createdAt?: number;
  /** Append merge-conflict resolve rules to the agent system prompt for this tab. */
  conflictResolve?: boolean;
  /** Ask-only tab that explains the open git diff with its own system prompt. */
  explainDiff?: boolean;
  /** HTTP-client tab: locked agent mode and the HTTP system prompt. */
  httpClient?: HttpClientSession;
  /** Database tab: locked agent mode and the database system prompt. */
  dbClient?: DbClientSession;
  /** Automation-script tab: Agent (code) or Ask, edits the open inline form. */
  automationScript?: AutomationScriptSession;
  /**
   * Git compare review thread. In memory only: not a right-panel tab and not saved.
   * `line` is 1-based on `side` of the diff.
   */
  reviewThread?: {
    path: string;
    side: 'old' | 'new';
    /** First line of the selection, 1-based on `side`. */
    line: number;
    /** Last line of the selection. Equal to `line` for a single line. */
    endLine: number;
    /** Line or selection text captured when the thread was opened. */
    lineText: string;
  };
  /**
   * File-edit protocol frozen when the session was created.
   * Later changes to the model setting do not rewrite it.
   */
  fileProtocol: FileEditMode;
  /** Local Y-m-d frozen when the first chat message of this session was sent. */
  promptDate?: string;
  /** Actual model-call spend. Missing on chats saved before usage was recorded. */
  tokenUsage?: SessionTokenUsage;
};

export type ProjectChatDocument = {
  version: 2;
  activeId: string;
  sessions: ChatSession[];
  /**
   * Desktop only. Set after stored `agent` sessions were moved to `general`.
   * A later explicit «Агент (код)» stays `agent`.
   */
  generalDefaultMigrated?: boolean;
};

export type SessionRunStatus = 'idle' | 'running' | 'queued';

export type SessionRun = {
  status: SessionRunStatus;
  streaming: string;
  phase: StreamPhase | null;
  /** Live tool status. Plan mode uses it for the whole tool; document parsing sets `парсинг...`. */
  toolLine: string | null;
  /**
   * `<code_index>` attached to the current request only. Not written into messages.
   * Cleared when the run ends, so the next turn does not keep the old preview.
   */
  codeIndexBlock?: string | null;
};

const idleRun = (): SessionRun => ({ status: 'idle', streaming: '', phase: null, toolLine: null });

export const chatSessions = writable<ChatSession[]>([]);
export const activeChatSessionId = writable('');
export const sessionRuns = writable<Record<string, SessionRun>>({});

/** Automation / external request: ChatPanel opens a tab with draft text. */
export type OpenChatRequest = {
  prompt: string;
  title: string;
  /** Merge-conflict resolve session: agent mode + conflict system postfix. */
  conflictResolve?: boolean;
  /** Explain-diff session: Ask mode and the explain-diff system prompt. */
  explainDiff?: boolean;
  /** HTTP-client tab opened from a `.http` file. */
  httpClient?: HttpClientSession;
  /** Database tab opened from the database module. */
  dbClient?: DbClientSession;
  /** Automation-script tab opened from the inline script field. */
  automationScript?: AutomationScriptSession;
  /** Send the prompt immediately instead of leaving it in the composer draft. */
  send?: boolean;
  /** Mentions attached to an immediate send (e.g. conflict badge). */
  mentions?: ChatMention[];
};
export const openChatRequest = writable<OpenChatRequest | null>(null);

/** Send text in an existing session (handled by ChatPanel). */
export const pendingChatSend = writable<{ sessionId: string; text: string } | null>(null);

export function requestChatSend(sessionId: string, text: string): void {
  pendingChatSend.set({ sessionId, text });
}

/** Queue a new chat tab with optional title and composer text (handled by ChatPanel). */
export function requestOpenChat(
  prompt: unknown,
  title: unknown = '',
  opts?: {
    conflictResolve?: boolean;
    explainDiff?: boolean;
    send?: boolean;
    mentions?: ChatMention[];
    httpClient?: HttpClientSession;
    dbClient?: DbClientSession;
    automationScript?: AutomationScriptSession;
  },
): void {
  const text = typeof prompt === 'string' ? prompt : prompt == null ? '' : String(prompt);
  const tab =
    typeof title === 'string' ? title.trim() : title == null ? '' : String(title).trim();
  openChatRequest.set({
    prompt: text,
    title: tab,
    ...(opts?.conflictResolve ? { conflictResolve: true } : {}),
    ...(opts?.explainDiff ? { explainDiff: true } : {}),
    ...(opts?.httpClient ? { httpClient: opts.httpClient } : {}),
    ...(opts?.dbClient ? { dbClient: opts.dbClient } : {}),
    ...(opts?.automationScript ? { automationScript: opts.automationScript } : {}),
    ...(opts?.send ? { send: true } : {}),
    ...(opts?.mentions?.length ? { mentions: opts.mentions } : {}),
  });
}

let mirroring = false;
const projectChatListeners = new Set<(doc: ProjectChatDocument) => void>();
let onActiveChange: ((id: string) => void) | null = null;
let stopRun: ((id: string) => void) | null = null;
let closeBrowserSession: ((id: string) => void) | null = null;
let trackedChatIds = new Set<string>();

export function onProjectChatChange(fn: (doc: ProjectChatDocument) => void): () => void {
  projectChatListeners.add(fn);
  return () => projectChatListeners.delete(fn);
}

export function bindActiveSessionListener(fn: (id: string) => void) {
  onActiveChange = fn;
}

export function bindStopSessionRun(fn: (id: string) => void) {
  stopRun = fn;
}

export function bindCloseBrowserSession(fn: (id: string) => void) {
  closeBrowserSession = fn;
}

function retainChatIds(sessions: { id: string }[]) {
  const next = new Set(sessions.map((session) => session.id));
  if (closeBrowserSession) {
    for (const id of trackedChatIds) {
      if (!next.has(id)) closeBrowserSession(id);
    }
  }
  trackedChatIds = next;
}

export function activeSessionId(): string {
  return get(activeChatSessionId);
}

export function sessionTitle(session: Pick<ChatSession, 'n' | 'messages'> & { title?: string }): string {
  const custom = session.title?.trim();
  if (custom) return custom;
  const first = session.messages.find((message) => message.role === 'user');
  if (!first) return tr('chat.session.defaultTitle', { n: session.n });
  const raw = (first.displayContent ?? first.content).replace(/\s+/g, ' ').trim();
  const words = raw.split(' ').filter(Boolean).slice(0, 4).join(' ');
  return words || tr('chat.session.defaultTitle', { n: session.n });
}

function cloneRequest(value: ModelRequestSettings): ModelRequestSettings {
  return normalizeModelRequest(value);
}

function sameRequest(a: ModelRequestSettings, b: ModelRequestSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type SessionFallback = {
  mode?: ChatMode;
  request?: ModelRequestSettings | null;
};

function fileProtocolFromModel(modelId: string | null): FileEditMode {
  if (!modelId) return 'search-replace';
  const model = get(models).find((item) => item.id === modelId);
  return model?.fileEditMode === 'line-patches' ? 'line-patches' : 'search-replace';
}

function blankSession(
  n: number,
  history: ChatMessage[] = [],
  plan: PersistedPlan | null = null,
  modelId: string | null = get(activeModelId),
  mode: ChatMode = get(chatMode),
  request: ModelRequestSettings = get(modelRequest),
  fileProtocol: FileEditMode = fileProtocolFromModel(modelId),
): ChatSession {
  return {
    id: createId(),
    n,
    messages: history,
    plan,
    draftText: '',
    modelId,
    mode,
    request: cloneRequest(request),
    title: '',
    fileProtocol,
    createdAt: Date.now(),
  };
}

/** In-memory copy of the project chat migration flag. Desktop sessions are migrated once on load. */
let generalDefaultMigrated = false;

export function snapshotProjectChat(): ProjectChatDocument {
  const sessions = get(chatSessions).filter((session) => !session.reviewThread);
  const activeRaw = get(activeChatSessionId);
  const activeId = sessions.some((session) => session.id === activeRaw) ? activeRaw : sessions[0]?.id || '';
  return {
    version: 2,
    activeId,
    sessions,
    ...(generalDefaultMigrated ? { generalDefaultMigrated: true } : {}),
  };
}

function touch() {
  const doc = snapshotProjectChat();
  if (!doc.sessions.length) return;
  for (const fn of projectChatListeners) fn(doc);
}

function sessionById(id: string): ChatSession | undefined {
  return get(chatSessions).find((session) => session.id === id);
}

export function readSessionMessages(sessionId: string): ChatMessage[] {
  return sessionById(sessionId)?.messages ?? [];
}

export function hasChatSession(sessionId: string): boolean {
  return !!sessionById(sessionId);
}

export function readSessionPlan(sessionId: string): PersistedPlan | null {
  return sessionById(sessionId)?.plan ?? null;
}

export function readSessionModel(sessionId: string): string | null {
  return sessionById(sessionId)?.modelId ?? get(activeModelId);
}

export function readSessionMode(sessionId: string): ChatMode {
  return sessionById(sessionId)?.mode ?? get(chatMode);
}

export function readSessionRequest(sessionId: string): ModelRequestSettings {
  return cloneRequest(sessionById(sessionId)?.request ?? get(modelRequest));
}

function mirrorActive(session: ChatSession) {
  mirroring = true;
  messages.set(session.messages);
  planState.set(session.plan);
  if (get(activeModelId) !== session.modelId) activeModelId.set(session.modelId);
  if (get(chatMode) !== session.mode) chatMode.set(session.mode);
  if (!sameRequest(get(modelRequest), session.request)) modelRequest.set(cloneRequest(session.request));
  mirroring = false;
}

function isShowablePlan(plan: PersistedPlan | null): boolean {
  const markdown = plan?.markdown.trim() ?? '';
  return !!markdown && !isSearchRefusalDraft(markdown);
}

/** Open or drop only this session's plan tab. Other sessions' tabs stay. */
function syncSessionPlanTab(sessionId: string, plan: PersistedPlan | null) {
  if (!sessionById(sessionId)) return;
  if (sessionById(sessionId)?.reviewThread || isPlanSessionTabLocked(sessionId)) {
    removePlanTab(sessionId);
    return;
  }
  if (isShowablePlan(plan)) ensurePlanTabOpen(sessionId, false);
  else removePlanTab(sessionId);
}

function migrateLegacyPlanTab() {
  if (!get(ui).openTabs.includes(PLAN_TAB)) return;
  const focused = get(ui).activeTab === PLAN_TAB;
  const id = get(activeChatSessionId);
  const plan = id ? readSessionPlan(id) : null;
  removeLegacyPlanTab();
  if (!id || isPlanSessionTabLocked(id) || !isShowablePlan(plan)) return;
  ensurePlanTabOpen(id, focused);
}

/** Match editor plan tabs to the sessions that currently have a showable plan. */
export function reconcilePlanTabs() {
  migrateLegacyPlanTab();
  const sessions = get(chatSessions);
  const live = new Set(sessions.map((session) => session.id));
  for (const tab of get(ui).openTabs) {
    if (!isPlanTab(tab) || tab === PLAN_TAB) continue;
    const id = planTabSessionId(tab);
    if (!id || !live.has(id)) {
      if (id) removePlanTab(id);
    }
  }
  for (const session of sessions) syncSessionPlanTab(session.id, session.plan);
}

export function writeSessionMessages(sessionId: string, next: ChatMessage[]) {
  const sessions = get(chatSessions).map((session) =>
    session.id === sessionId ? { ...session, messages: next } : session,
  );
  chatSessions.set(sessions);
  if (sessionId === get(activeChatSessionId)) {
    const session = sessions.find((item) => item.id === sessionId);
    if (session) mirrorActive(session);
  }
  touch();
}

export function appendSessionMessage(sessionId: string, message: ChatMessage) {
  writeSessionMessages(sessionId, [...readSessionMessages(sessionId), message]);
}

/** Replace a message with the same id in place. Appends when the id is not present. */
export function replaceSessionMessage(sessionId: string, message: ChatMessage) {
  const list = readSessionMessages(sessionId);
  const index = list.findIndex((m) => m.id === message.id);
  writeSessionMessages(
    sessionId,
    index < 0 ? [...list, message] : list.map((m, i) => (i === index ? message : m)),
  );
}

export function removeSessionMessage(sessionId: string, messageId: string) {
  writeSessionMessages(
    sessionId,
    readSessionMessages(sessionId).filter((message) => message.id !== messageId),
  );
}

export function writeSessionPlan(sessionId: string, plan: PersistedPlan | null) {
  const current = get(chatSessions);
  if (!current.some((session) => session.id === sessionId)) return;
  const sessions = current.map((session) =>
    session.id === sessionId ? { ...session, plan } : session,
  );
  chatSessions.set(sessions);
  if (sessionId === get(activeChatSessionId)) {
    mirroring = true;
    planState.set(plan);
    mirroring = false;
  }
  syncSessionPlanTab(sessionId, plan);
  touch();
}

export function patchSessionRun(sessionId: string, patch: Partial<SessionRun>) {
  sessionRuns.update((runs) => {
    const prev = runs[sessionId] ?? idleRun();
    return { ...runs, [sessionId]: { ...prev, ...patch } };
  });
}

export function clearSessionRun(sessionId: string) {
  sessionRuns.update((runs) => {
    if (!runs[sessionId]) return runs;
    const next = { ...runs };
    delete next[sessionId];
    return next;
  });
}

export function sessionRunOf(sessionId: string): SessionRun {
  return get(sessionRuns)[sessionId] ?? idleRun();
}

function adopt(doc: ProjectChatDocument) {
  generalDefaultMigrated = isDesktop();
  const keptReviews = get(chatSessions).filter((session) => session.reviewThread);
  const fromDoc = doc.sessions.filter((session) => !session.reviewThread);
  const incoming = fromDoc.length ? fromDoc : [blankSession(1)];
  const incomingIds = new Set(incoming.map((session) => session.id));
  const sessions = [...incoming, ...keptReviews.filter((session) => !incomingIds.has(session.id))];
  retainChatIds(sessions);
  const active = sessions.find((session) => session.id === doc.activeId) ?? sessions[0]!;
  chatSessions.set(sessions);
  activeChatSessionId.set(active.id);
  mirrorActive(active);
  reconcilePlanTabs();
  onActiveChange?.(active.id);
}

export function replaceProjectChat(doc: ProjectChatDocument) {
  adopt(doc);
}

export function resetChatSessions() {
  const reviewIds = new Set(
    get(chatSessions).filter((session) => session.reviewThread).map((session) => session.id),
  );
  adopt({ version: 2, activeId: '', sessions: [blankSession(1)] });
  sessionRuns.update((runs) => {
    const next: Record<string, SessionRun> = {};
    for (const id of reviewIds) {
      if (runs[id]) next[id] = runs[id];
    }
    return next;
  });
  openChatRequest.set(null);
}

export function createChatSession(): string {
  const sessions = get(chatSessions);
  const n = sessions.reduce((max, session) => Math.max(max, session.n), 0) + 1;
  const session = blankSession(n);
  chatSessions.set([...sessions, session]);
  touch();
  return session.id;
}

/** Enough of a saved chat to open it in a new tab. */
export type ArchivedChatOpen = {
  id: string;
  messages: ChatMessage[];
  plan: PersistedPlan | null;
  title: string;
  mode: ChatMode;
  modelId: string | null;
  request: ModelRequestSettings;
  fileProtocol: FileEditMode;
  promptDate?: string;
  pinnedSkillIds?: string[];
  conflictResolve?: boolean;
  explainDiff?: boolean;
  httpClient?: HttpClientSession;
  dbClient?: DbClientSession;
  automationScript?: AutomationScriptSession;
  tokenUsage?: SessionTokenUsage;
};

/** Open a new tab with the saved history. The archive id is not reused. */
export function openArchivedChatSession(snapshot: ArchivedChatOpen): string {
  const sessions = get(chatSessions);
  const n = sessions.reduce((max, session) => Math.max(max, session.n), 0) + 1;
  const httpClient = snapshot.httpClient ? { ...snapshot.httpClient } : undefined;
  const dbClient = snapshot.dbClient ? { ...snapshot.dbClient } : undefined;
  const automationScript = normalizeAutomationScript(snapshot.automationScript);
  const session: ChatSession = {
    id: createId(),
    n,
    createdAt: Date.now(),
    messages: snapshot.messages.map((message) => ({ ...message })),
    plan: snapshot.plan ? structuredClone(snapshot.plan) : null,
    draftText: '',
    modelId: snapshot.modelId,
    mode: httpClient || dbClient
      ? 'agent'
      : snapshot.explainDiff
        ? 'ask'
        : automationScript
          ? snapshot.mode === 'ask'
            ? 'ask'
            : 'agent'
          : normalizeChatMode(snapshot.mode, get(chatMode)),
    request: cloneRequest(snapshot.request),
    title: snapshot.title.trim(),
    fileProtocol: snapshot.fileProtocol === 'line-patches' ? 'line-patches' : 'search-replace',
    ...(snapshot.promptDate ? { promptDate: snapshot.promptDate } : {}),
    ...(snapshot.pinnedSkillIds?.length ? { pinnedSkillIds: [...snapshot.pinnedSkillIds] } : {}),
    ...(snapshot.conflictResolve ? { conflictResolve: true } : {}),
    ...(snapshot.explainDiff ? { explainDiff: true } : {}),
    ...(httpClient ? { httpClient } : {}),
    ...(dbClient ? { dbClient } : {}),
    ...(automationScript ? { automationScript } : {}),
    ...(snapshot.tokenUsage ? { tokenUsage: { ...snapshot.tokenUsage } } : {}),
  };
  adopt({ version: 2, activeId: session.id, sessions: [...sessions, session] });
  touch();
  return session.id;
}

export function rememberSessionDraft(sessionId: string, draftText: string) {
  chatSessions.update((sessions) =>
    sessions.map((session) => (session.id === sessionId ? { ...session, draftText } : session)),
  );
}

export function sessionDraft(sessionId: string): string {
  return sessionById(sessionId)?.draftText ?? '';
}

export function switchChatSession(sessionId: string) {
  const session = sessionById(sessionId);
  if (!session || session.reviewThread || session.id === get(activeChatSessionId)) return;
  activeChatSessionId.set(session.id);
  mirrorActive(session);
  onActiveChange?.(session.id);
  touch();
}

function panelSessions(sessions: ChatSession[]): ChatSession[] {
  return sessions.filter((session) => !session.reviewThread);
}

export function closeChatSession(sessionId: string) {
  const visible = panelSessions(get(chatSessions));
  if (visible.length < 2) return;
  if (!visible.some((session) => session.id === sessionId)) return;
  stopRun?.(sessionId);
  const index = visible.findIndex((session) => session.id === sessionId);
  const next = visible.filter((session) => session.id !== sessionId);
  clearSessionRun(sessionId);
  const active =
    get(activeChatSessionId) === sessionId
      ? (next[Math.max(0, index - 1)] ?? next[0]!).id
      : get(activeChatSessionId);
  adopt({ version: 2, activeId: active, sessions: next });
  touch();
}

export function closeOtherChatSessions(keepId: string) {
  const visible = panelSessions(get(chatSessions));
  const keep = visible.find((session) => session.id === keepId);
  if (!keep || visible.length < 2) return;
  for (const session of visible) {
    if (session.id === keepId) continue;
    stopRun?.(session.id);
    clearSessionRun(session.id);
  }
  adopt({ version: 2, activeId: keepId, sessions: [keep] });
  touch();
}

export type ReviewThreadAnchor = NonNullable<ChatSession['reviewThread']>;

/** In-memory review thread. Copies the visible chat's mode and model without switching to it. */
export function createReviewSession(anchor: ReviewThreadAnchor, request?: ModelRequestSettings | null): string {
  const sessions = get(chatSessions);
  const n = sessions.reduce((max, session) => Math.max(max, session.n), 0) + 1;
  const active = sessionById(get(activeChatSessionId));
  const modelId = active?.modelId ?? get(activeModelId);
  const session = blankSession(
    n,
    [],
    null,
    modelId,
    active?.mode ?? get(chatMode),
    request ?? active?.request ?? get(modelRequest),
    active?.fileProtocol ?? fileProtocolFromModel(modelId),
  );
  const endLine = anchor.endLine > anchor.line ? anchor.endLine : anchor.line;
  session.reviewThread = {
    path: anchor.path,
    side: anchor.side,
    line: anchor.line,
    endLine,
    lineText: anchor.lineText,
  };
  chatSessions.set([...sessions, session]);
  touch();
  return session.id;
}

export function readSessionReview(sessionId: string): ReviewThreadAnchor | null {
  const anchor = sessionById(sessionId)?.reviewThread;
  return anchor ? { ...anchor } : null;
}

/** Drop one review session. Ordinary chat tabs are left in place and are not rewritten. */
export function removeReviewSession(sessionId: string): void {
  const session = sessionById(sessionId);
  if (!session?.reviewThread) return;
  stopRun?.(sessionId);
  chatSessions.update((sessions) => sessions.filter((item) => item.id !== sessionId));
  clearSessionRun(sessionId);
}

export function writeSessionTitle(sessionId: string, title: string) {
  const session = sessionById(sessionId);
  if (!session) return;
  const next = title.trim();
  if (session.title === next) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === sessionId ? { ...item, title: next } : item)),
  );
  touch();
}

export function normalizeProjectChat(
  raw: unknown,
  legacyPlan: PersistedPlan | null,
  fallback?: SessionFallback,
): ProjectChatDocument {
  const mode = fallback?.mode ?? get(chatMode);
  const request = fallback?.request ?? get(modelRequest);
  const fresh = (
    n = 1,
    history: ChatMessage[] = [],
    plan: PersistedPlan | null = null,
    fileProtocol?: FileEditMode,
  ) => blankSession(n, history, plan, get(activeModelId), mode, request, fileProtocol);
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as { version?: unknown }).version === 2) {
    const doc = raw as Partial<ProjectChatDocument>;
    let sessions = Array.isArray(doc.sessions)
      ? doc.sessions
          .map((item) => normalizeSession(item, mode, request))
          .filter((session): session is ChatSession => session != null)
      : [];
    const already = doc.generalDefaultMigrated === true;
    if (isDesktop() && !already) sessions = sessions.map(migrateStoredAgentSession);
    if (!sessions.length) return stampGeneralMigration({ version: 2, activeId: '', sessions: [fresh()] });
    const activeId = sessions.some((session) => session.id === doc.activeId) ? String(doc.activeId) : sessions[0]!.id;
    return stampGeneralMigration({ version: 2, activeId, sessions });
  }
  if (Array.isArray(raw)) {
    const session = fresh(1, raw as ChatMessage[], legacyPlan, 'search-replace');
    return stampGeneralMigration({ version: 2, activeId: session.id, sessions: [session] });
  }
  return stampGeneralMigration({ version: 2, activeId: '', sessions: [fresh()] });
}

/** Old desktop «Агент» becomes the mixed agent. HTTP and database chats stay on the code agent. */
function migrateStoredAgentSession(session: ChatSession): ChatSession {
  if (session.httpClient || session.dbClient || session.automationScript) return session;
  if (session.mode !== 'agent') return session;
  return { ...session, mode: 'general' };
}

function stampGeneralMigration(doc: ProjectChatDocument): ProjectChatDocument {
  if (!isDesktop()) return doc;
  return { ...doc, generalDefaultMigrated: true };
}

function normalizeSession(raw: unknown, mode: ChatMode, request: ModelRequestSettings): ChatSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const session = raw as Partial<ChatSession>;
  if (typeof session.id !== 'string' || !session.id) return null;
  const n = typeof session.n === 'number' && session.n > 0 ? Math.floor(session.n) : 1;
  const history = Array.isArray(session.messages) ? (session.messages as ChatMessage[]) : [];
  const plan = normalizePlan(session.plan);
  const draftText = typeof session.draftText === 'string' ? session.draftText : '';
  const modelId = Object.prototype.hasOwnProperty.call(session, 'modelId')
    ? typeof session.modelId === 'string' && session.modelId
      ? session.modelId
      : null
    : get(activeModelId);
  const sessionMode = normalizeChatMode(session.mode, mode);
  const sessionRequest =
    session.request && typeof session.request === 'object' ? cloneRequest(session.request) : cloneRequest(request);
  const title = typeof session.title === 'string' ? session.title.trim() : '';
  const createdAt =
    typeof session.createdAt === 'number' && Number.isFinite(session.createdAt) && session.createdAt > 0
      ? session.createdAt
      : undefined;
  const conflictResolve = session.conflictResolve === true;
  const explainDiff = session.explainDiff === true;
  const httpClient = normalizeHttpClient(session.httpClient);
  const dbClient = normalizeDbClient(session.dbClient);
  const automationScript = normalizeAutomationScript(session.automationScript);
  const fileProtocol: FileEditMode = session.fileProtocol === 'line-patches' ? 'line-patches' : 'search-replace';
  const promptDate = normalizePromptDate(session.promptDate);
  const pinnedSkillIds = normalizePinnedSkillIds(session.pinnedSkillIds);
  const tokenUsage = normalizeSessionTokenUsage(session.tokenUsage);
  return {
    id: session.id,
    n,
    messages: history,
    plan,
    draftText,
    modelId,
    mode: httpClient || dbClient
      ? 'agent'
      : explainDiff
        ? 'ask'
        : automationScript
          ? sessionMode === 'ask'
            ? 'ask'
            : 'agent'
          : sessionMode,
    request: sessionRequest,
    title,
    fileProtocol,
    ...(promptDate ? { promptDate } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(pinnedSkillIds.length ? { pinnedSkillIds } : {}),
    ...(conflictResolve ? { conflictResolve: true } : {}),
    ...(explainDiff ? { explainDiff: true } : {}),
    ...(httpClient ? { httpClient } : {}),
    ...(dbClient ? { dbClient } : {}),
    ...(automationScript ? { automationScript } : {}),
    ...(tokenUsage ? { tokenUsage } : {}),
  };
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function normalizeSessionTokenUsage(raw: unknown): SessionTokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Partial<SessionTokenUsage>;
  const usage: SessionTokenUsage = {
    requests: countOf(rec.requests),
    promptTokens: countOf(rec.promptTokens),
    completionTokens: countOf(rec.completionTokens),
    precachedTokens: countOf(rec.precachedTokens),
    reasoningTokens: countOf(rec.reasoningTokens),
    billableTokens: countOf(rec.billableTokens),
    hasBilling: rec.hasBilling === true,
  };
  if (
    usage.requests <= 0 &&
    usage.promptTokens <= 0 &&
    usage.completionTokens <= 0 &&
    usage.billableTokens <= 0
  ) {
    return undefined;
  }
  return usage;
}

const emptyTokenUsage = (): SessionTokenUsage => ({
  requests: 0,
  promptTokens: 0,
  completionTokens: 0,
  precachedTokens: 0,
  reasoningTokens: 0,
  billableTokens: 0,
  hasBilling: false,
});

export function readSessionTokenUsage(sessionId: string): SessionTokenUsage | null {
  return sessionById(sessionId)?.tokenUsage ?? null;
}

/** Add one model call to the chat ledger and persist it with the session. */
export function recordSessionTokenUsage(sessionId: string, usage: LlmCallUsage): void {
  if (!sessionById(sessionId)) return;
  if (usage.promptTokens <= 0 && usage.completionTokens <= 0 && (usage.billableTokens ?? 0) <= 0) return;
  chatSessions.update((sessions) =>
    sessions.map((session) => {
      if (session.id !== sessionId) return session;
      const prev = session.tokenUsage ?? emptyTokenUsage();
      const billed = usage.billableTokens ?? 0;
      return {
        ...session,
        tokenUsage: {
          requests: prev.requests + 1,
          promptTokens: prev.promptTokens + Math.max(0, Math.floor(usage.promptTokens)),
          completionTokens: prev.completionTokens + Math.max(0, Math.floor(usage.completionTokens)),
          precachedTokens: prev.precachedTokens + Math.max(0, Math.floor(usage.precachedTokens)),
          reasoningTokens: prev.reasoningTokens + Math.max(0, Math.floor(usage.reasoningTokens)),
          billableTokens: prev.billableTokens + Math.max(0, Math.floor(billed)),
          hasBilling: prev.hasBilling || usage.billableTokens != null,
        },
      };
    }),
  );
  touch();
}

export function resetSessionTokenUsage(sessionId: string): void {
  if (!sessionById(sessionId)?.tokenUsage) return;
  chatSessions.update((sessions) =>
    sessions.map((session) => (session.id === sessionId ? { ...session, tokenUsage: undefined } : session)),
  );
  touch();
}

function normalizeDbClient(raw: unknown): DbClientSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { connectionId?: unknown; name?: unknown; engine?: unknown; database?: unknown; table?: unknown };
  const connectionId = typeof rec.connectionId === 'string' ? rec.connectionId.trim() : '';
  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  if (!connectionId || !name) return null;
  const engine: DbEngine | null = rec.engine === 'mariadb' ? 'mariadb' : rec.engine === 'postgresql' ? 'postgresql' : null;
  if (!engine) return null;
  const database = typeof rec.database === 'string' ? rec.database : '';
  const table = typeof rec.table === 'string' && rec.table.trim() ? rec.table.trim() : null;
  return { connectionId, name, engine, database, table };
}

function normalizeAutomationScript(raw: unknown): AutomationScriptSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const formKey = (raw as { formKey?: unknown }).formKey;
  if (typeof formKey !== 'string' || !formKey.trim()) return null;
  return { formKey: formKey.trim() };
}

function normalizeHttpClient(raw: unknown): HttpClientSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const path = (raw as { path?: unknown }).path;
  if (typeof path !== 'string' || !path.trim()) return null;
  const line = (raw as { line?: unknown }).line;
  const n = typeof line === 'number' && Number.isInteger(line) && line >= 1 ? line : null;
  return { path: path.trim(), line: n };
}

export function readSessionFileProtocol(sessionId: string): FileEditMode {
  return sessionById(sessionId)?.fileProtocol === 'line-patches' ? 'line-patches' : 'search-replace';
}

export function readSessionPromptDate(sessionId: string): string | null {
  return normalizePromptDate(sessionById(sessionId)?.promptDate) ?? null;
}

export function writeSessionPromptDate(sessionId: string, date: string): void {
  const promptDate = normalizePromptDate(date);
  if (!promptDate) return;
  const sessions = get(chatSessions);
  if (!sessions.some((session) => session.id === sessionId)) return;
  chatSessions.update((items) =>
    items.map((session) => (session.id === sessionId ? { ...session, promptDate } : session)),
  );
  touch();
}

function normalizePromptDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
}

function normalizePinnedSkillIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= 20) break;
  }
  return ids;
}

export function readSessionPinnedSkills(sessionId: string): string[] {
  return sessionById(sessionId)?.pinnedSkillIds ?? [];
}

export function writeSessionPinnedSkills(sessionId: string, ids: string[]) {
  const session = sessionById(sessionId);
  if (!session) return;
  const next = normalizePinnedSkillIds(ids);
  const current = session.pinnedSkillIds ?? [];
  if (current.length === next.length && current.every((id, index) => id === next[index])) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => {
      if (item.id !== sessionId) return item;
      if (!next.length) {
        const { pinnedSkillIds: _drop, ...rest } = item;
        return rest;
      }
      return { ...item, pinnedSkillIds: next };
    }),
  );
  touch();
}

export function readSessionExplainDiff(sessionId: string): boolean {
  return sessionById(sessionId)?.explainDiff === true;
}

export function writeSessionExplainDiff(sessionId: string, explainDiff: boolean) {
  const session = sessionById(sessionId);
  if (!session) return;
  const next = explainDiff === true;
  if (!!session.explainDiff === next) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => {
      if (item.id !== sessionId) return item;
      if (next) return { ...item, explainDiff: true, mode: 'ask' };
      const { explainDiff: _drop, ...rest } = item;
      return rest;
    }),
  );
  touch();
}

export function readSessionConflictResolve(sessionId: string): boolean {
  return sessionById(sessionId)?.conflictResolve === true;
}

export function writeSessionConflictResolve(sessionId: string, conflictResolve: boolean) {
  const session = sessionById(sessionId);
  if (!session) return;
  const next = conflictResolve === true;
  if (!!session.conflictResolve === next) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => {
      if (item.id !== sessionId) return item;
      if (next) return { ...item, conflictResolve: true };
      const { conflictResolve: _drop, ...rest } = item;
      return rest;
    }),
  );
  touch();
}

export function readSessionHttpClient(sessionId: string): HttpClientSession | null {
  return sessionById(sessionId)?.httpClient ?? null;
}

export function readSessionDbClient(sessionId: string): DbClientSession | null {
  return sessionById(sessionId)?.dbClient ?? null;
}

export function readSessionAutomationScript(sessionId: string): AutomationScriptSession | null {
  return sessionById(sessionId)?.automationScript ?? null;
}

export function findAutomationScriptSession(formKey: string): string | null {
  const key = formKey.trim();
  if (!key) return null;
  return get(chatSessions).find((session) => session.automationScript?.formKey === key)?.id ?? null;
}

export function writeSessionAutomationScript(sessionId: string, automationScript: AutomationScriptSession) {
  const session = sessionById(sessionId);
  if (!session) return;
  const formKey = automationScript.formKey.trim();
  if (!formKey) return;
  if (session.automationScript?.formKey === formKey) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === sessionId ? { ...item, automationScript: { formKey } } : item)),
  );
  touch();
}

export function rebindAutomationScriptFormKey(from: string, to: string) {
  const prev = from.trim();
  const next = to.trim();
  if (!prev || !next || prev === next) return;
  let changed = false;
  chatSessions.update((sessions) =>
    sessions.map((item) => {
      if (item.automationScript?.formKey !== prev) return item;
      changed = true;
      return { ...item, automationScript: { formKey: next } };
    }),
  );
  if (changed) touch();
}

export function writeSessionHttpClient(sessionId: string, httpClient: HttpClientSession) {
  const session = sessionById(sessionId);
  if (!session) return;
  const path = httpClient.path.trim();
  if (!path) return;
  const line =
    typeof httpClient.line === 'number' && Number.isInteger(httpClient.line) && httpClient.line >= 1
      ? httpClient.line
      : null;
  const next = { path, line };
  if (session.httpClient?.path === next.path && session.httpClient.line === next.line) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === sessionId ? { ...item, httpClient: next } : item)),
  );
  touch();
}

export function writeSessionDbClient(sessionId: string, dbClient: DbClientSession) {
  const session = sessionById(sessionId);
  if (!session) return;
  const connectionId = dbClient.connectionId.trim();
  const name = dbClient.name.trim();
  if (!connectionId || !name) return;
  const engine: DbEngine = dbClient.engine === 'mariadb' ? 'mariadb' : 'postgresql';
  const next: DbClientSession = {
    connectionId,
    name,
    engine,
    database: dbClient.database,
    table: dbClient.table?.trim() ? dbClient.table.trim() : null,
  };
  const prev = session.dbClient;
  if (
    prev?.connectionId === next.connectionId &&
    prev.name === next.name &&
    prev.engine === next.engine &&
    prev.database === next.database &&
    prev.table === next.table
  ) {
    return;
  }
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === sessionId ? { ...item, dbClient: next, mode: 'agent' } : item)),
  );
  touch();
  if (sessionId === get(activeChatSessionId) && get(chatMode) !== 'agent') {
    mirroring = true;
    chatMode.set('agent');
    mirroring = false;
  }
}

export function writeSessionMode(sessionId: string, mode: ChatMode) {
  const session = sessionById(sessionId);
  if (!session) return;
  const nextMode =
    (session.httpClient || session.dbClient) && mode !== 'agent'
      ? 'agent'
      : session.explainDiff && mode !== 'ask'
        ? 'ask'
        : session.automationScript && mode !== 'agent' && mode !== 'ask'
          ? 'agent'
          : mode;
  if (session.mode !== nextMode) {
    chatSessions.update((sessions) =>
      sessions.map((item) => (item.id === sessionId ? { ...item, mode: nextMode } : item)),
    );
    touch();
  }
  if (sessionId === get(activeChatSessionId) && get(chatMode) !== nextMode) {
    mirroring = true;
    chatMode.set(nextMode);
    mirroring = false;
  }
}

function copyActiveFromStores() {
  if (mirroring) return;
  const id = get(activeChatSessionId);
  if (!id) return;
  const session = sessionById(id);
  if (!session) return;
  const nextMessages = get(messages);
  const nextPlan = get(planState);
  if (session.messages === nextMessages && session.plan === nextPlan) return;
  chatSessions.update((sessions) =>
    sessions.map((item) =>
      item.id === id ? { ...item, messages: nextMessages, plan: nextPlan } : item,
    ),
  );
  touch();
}

const boot = blankSession(1, [], get(planState));
chatSessions.set([boot]);
activeChatSessionId.set(boot.id);
trackedChatIds = new Set([boot.id]);
chatSessions.subscribe((sessions) => {
  retainChatIds(sessions);
});

export function writeSessionModel(sessionId: string, modelId: string | null) {
  const session = sessionById(sessionId);
  if (!session) return;
  if (session.modelId !== modelId) {
    chatSessions.update((sessions) =>
      sessions.map((item) => (item.id === sessionId ? { ...item, modelId } : item)),
    );
    touch();
  }
  if (sessionId === get(activeChatSessionId) && get(activeModelId) !== modelId) {
    mirroring = true;
    activeModelId.set(modelId);
    mirroring = false;
  }
}

export function writeSessionRequest(sessionId: string, request: ModelRequestSettings) {
  const session = sessionById(sessionId);
  if (!session) return;
  const next = cloneRequest(request);
  if (!sameRequest(session.request, next)) {
    chatSessions.update((sessions) =>
      sessions.map((item) => (item.id === sessionId ? { ...item, request: next } : item)),
    );
    touch();
  }
  if (sessionId === get(activeChatSessionId) && !sameRequest(get(modelRequest), next)) {
    mirroring = true;
    modelRequest.set(next);
    mirroring = false;
  }
}

function writeActiveSessionModel(modelId: string | null) {
  if (mirroring) return;
  const id = get(activeChatSessionId);
  if (!id) return;
  const session = sessionById(id);
  if (!session || session.modelId === modelId) return;
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === id ? { ...item, modelId } : item)),
  );
  touch();
}

function writeActiveSessionMode(mode: ChatMode) {
  if (mirroring) return;
  const id = get(activeChatSessionId);
  if (!id) return;
  const session = sessionById(id);
  if (!session) return;
  if ((session.httpClient || session.dbClient) && mode !== 'agent') {
    if (get(chatMode) !== 'agent') {
      mirroring = true;
      chatMode.set('agent');
      mirroring = false;
    }
    return;
  }
  if (session.mode === mode) return;
  chatSessions.update((sessions) => sessions.map((item) => (item.id === id ? { ...item, mode } : item)));
  touch();
}

function writeActiveSessionRequest(request: ModelRequestSettings) {
  if (mirroring) return;
  const id = get(activeChatSessionId);
  if (!id) return;
  const session = sessionById(id);
  if (!session || sameRequest(session.request, request)) return;
  const next = cloneRequest(request);
  chatSessions.update((sessions) =>
    sessions.map((item) => (item.id === id ? { ...item, request: next } : item)),
  );
  touch();
}

messages.subscribe(() => copyActiveFromStores());
planState.subscribe(() => copyActiveFromStores());
activeModelId.subscribe((modelId) => writeActiveSessionModel(modelId));
chatMode.subscribe((mode) => writeActiveSessionMode(mode));
modelRequest.subscribe((request) => writeActiveSessionRequest(request));
bindSessionReset(resetChatSessions);
bindModelRetarget((fromId, toId) => {
  let changed = false;
  chatSessions.update((sessions) =>
    sessions.map((session) => {
      if (session.modelId !== fromId) return session;
      changed = true;
      return { ...session, modelId: toId };
    }),
  );
  if (changed) touch();
});
