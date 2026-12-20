import { get, writable } from 'svelte/store';
import type {
  ChatMessage,
  ChatMode,
  FileEditMode,
  ModelRequestSettings,
  PersistedPlan,
  SessionTokenUsage,
} from '../types';
import { normalizeChatMode } from '../chat-mode';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { normalizeModelRequest } from '../llm/model-request';
import { chatHistoryLimit } from './app';
import {
  onProjectChatChange,
  snapshotProjectChat,
  normalizeSessionTokenUsage,
  type ChatSession,
  type AutomationScriptSession,
  type DbClientSession,
  type HttpClientSession,
  type ProjectChatDocument,
} from './chat-sessions';

export type ChatArchiveEntry = {
  id: string;
  n: number;
  /** Unix ms. 0 means the chat was saved before dates existed and sorts as oldest. */
  createdAt: number;
  title: string;
  messages: ChatMessage[];
  plan: PersistedPlan | null;
  mode: ChatMode;
  modelId: string | null;
  request: ModelRequestSettings;
  fileProtocol: FileEditMode;
  promptDate?: string;
  pinnedSkillIds?: string[];
  conflictResolve?: boolean;
  httpClient?: HttpClientSession;
  dbClient?: DbClientSession;
  automationScript?: AutomationScriptSession;
  tokenUsage?: SessionTokenUsage;
};

export const chatArchive = writable<ChatArchiveEntry[]>([]);

let archiveKey: string | null = null;
let activation = 0;
let queue = Promise.resolve();

export function archiveStorageKey(projectKey: string): string {
  return `chatArchive:${projectKey}`;
}

function hasUserMessage(messages: ChatMessage[]): boolean {
  return messages.some((message) => message.role === 'user');
}

function sortEntries(entries: ChatArchiveEntry[]): ChatArchiveEntry[] {
  return [...entries].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

function entryCreatedAt(session: ChatSession, prev?: ChatArchiveEntry): number {
  if (prev && prev.createdAt > 0) return prev.createdAt;
  if (session.createdAt && session.createdAt > 0) return session.createdAt;
  return 0;
}

function toEntry(session: ChatSession, createdAt: number): ChatArchiveEntry {
  return {
    id: session.id,
    n: session.n,
    createdAt,
    title: session.title,
    messages: session.messages,
    plan: session.plan,
    mode: session.mode,
    modelId: session.modelId,
    request: session.request,
    fileProtocol: session.fileProtocol,
    ...(session.promptDate ? { promptDate: session.promptDate } : {}),
    ...(session.pinnedSkillIds?.length ? { pinnedSkillIds: session.pinnedSkillIds } : {}),
    ...(session.conflictResolve ? { conflictResolve: true } : {}),
    ...(session.httpClient ? { httpClient: session.httpClient } : {}),
    ...(session.dbClient ? { dbClient: session.dbClient } : {}),
    ...(session.automationScript ? { automationScript: session.automationScript } : {}),
    ...(session.tokenUsage ? { tokenUsage: { ...session.tokenUsage } } : {}),
  };
}

/** Keep closed chats, refresh open ones, and drop the oldest past `limit`. Limit 0 clears the list. */
export function mergeChatArchive(
  existing: ChatArchiveEntry[],
  sessions: ChatSession[],
  limit: number,
): ChatArchiveEntry[] {
  if (limit <= 0) return [];
  const byId = new Map<string, ChatArchiveEntry>();
  for (const entry of existing) {
    if (!hasUserMessage(entry.messages)) continue;
    byId.set(entry.id, entry);
  }
  for (const session of sessions) {
    if (!hasUserMessage(session.messages)) continue;
    const prev = byId.get(session.id);
    byId.set(session.id, toEntry(session, entryCreatedAt(session, prev)));
  }
  return sortEntries([...byId.values()]).slice(0, limit);
}

function normalizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ChatMessage =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as ChatMessage).id === 'string' &&
      typeof (item as ChatMessage).role === 'string' &&
      typeof (item as ChatMessage).content === 'string',
  );
}

function normalizeEntry(raw: unknown): ChatArchiveEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Partial<ChatArchiveEntry>;
  if (typeof entry.id !== 'string' || !entry.id) return null;
  const messages = normalizeMessages(entry.messages);
  if (!hasUserMessage(messages)) return null;
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) && entry.createdAt > 0
      ? entry.createdAt
      : 0;
  const n = typeof entry.n === 'number' && entry.n > 0 ? Math.floor(entry.n) : 1;
  const fileProtocol: FileEditMode = entry.fileProtocol === 'line-patches' ? 'line-patches' : 'search-replace';
  const promptDate =
    typeof entry.promptDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.promptDate)
      ? entry.promptDate
      : undefined;
  const httpClient =
    entry.httpClient && typeof entry.httpClient === 'object' && typeof entry.httpClient.path === 'string'
      ? entry.httpClient
      : undefined;
  const dbClient =
    entry.dbClient &&
    typeof entry.dbClient === 'object' &&
    typeof entry.dbClient.connectionId === 'string' &&
    typeof entry.dbClient.name === 'string'
      ? entry.dbClient
      : undefined;
  const automationScript =
    entry.automationScript &&
    typeof entry.automationScript === 'object' &&
    typeof entry.automationScript.formKey === 'string' &&
    entry.automationScript.formKey.trim()
      ? { formKey: entry.automationScript.formKey.trim() }
      : undefined;
  const pinnedSkillIds = Array.isArray(entry.pinnedSkillIds)
    ? entry.pinnedSkillIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const tokenUsage = normalizeSessionTokenUsage(entry.tokenUsage);
  return {
    id: entry.id,
    n,
    createdAt,
    title: typeof entry.title === 'string' ? entry.title.trim() : '',
    messages,
    plan: entry.plan && typeof entry.plan === 'object' ? (entry.plan as PersistedPlan) : null,
    mode: httpClient || dbClient
      ? 'agent'
      : automationScript
        ? entry.mode === 'ask'
          ? 'ask'
          : 'agent'
        : normalizeChatMode(entry.mode, 'agent'),
    modelId: typeof entry.modelId === 'string' && entry.modelId ? entry.modelId : null,
    request: normalizeModelRequest(entry.request),
    fileProtocol,
    ...(promptDate ? { promptDate } : {}),
    ...(pinnedSkillIds.length ? { pinnedSkillIds } : {}),
    ...(entry.conflictResolve === true ? { conflictResolve: true } : {}),
    ...(httpClient ? { httpClient } : {}),
    ...(dbClient ? { dbClient } : {}),
    ...(automationScript ? { automationScript } : {}),
    ...(tokenUsage ? { tokenUsage } : {}),
  };
}

function normalizeArchive(raw: unknown): ChatArchiveEntry[] {
  const list =
    raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? (raw as { entries: unknown[] }).entries
      : Array.isArray(raw)
        ? raw
        : [];
  const byId = new Map<string, ChatArchiveEntry>();
  for (const item of list) {
    const entry = normalizeEntry(item);
    if (entry) byId.set(entry.id, entry);
  }
  return sortEntries([...byId.values()]);
}

function sameArchive(a: ChatArchiveEntry[], b: ChatArchiveEntry[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function writeArchive(key: string, doc: ProjectChatDocument): Promise<void> {
  if (archiveKey !== key) return;
  const next = mergeChatArchive(get(chatArchive), doc.sessions, get(chatHistoryLimit));
  if (archiveKey !== key) return;
  if (sameArchive(get(chatArchive), next)) return;
  chatArchive.set(next);
  try {
    await saveHandleValue(archiveStorageKey(key), { version: 1, entries: next });
  } catch (error) {
    console.error('Failed to save chat archive:', error);
  }
}

function enqueue(doc: ProjectChatDocument): Promise<void> {
  const key = archiveKey;
  const run = queue.then(() => {
    if (!key || archiveKey !== key) return;
    return writeArchive(key, doc);
  });
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

export function flushChatArchive(): Promise<void> {
  return queue;
}

export async function activateChatArchive(projectKey: string): Promise<void> {
  const token = ++activation;
  archiveKey = null;
  let stored: unknown = null;
  try {
    stored = await loadHandleValue(archiveStorageKey(projectKey));
  } catch (error) {
    console.error('Failed to load chat archive:', error);
  }
  if (token !== activation) return;
  chatArchive.set(normalizeArchive(stored));
  archiveKey = projectKey;
  await enqueue(snapshotProjectChat());
}

export function deactivateChatArchive(): void {
  activation += 1;
  archiveKey = null;
  chatArchive.set([]);
}

onProjectChatChange((doc) => {
  void enqueue(doc);
});

chatHistoryLimit.subscribe(() => {
  if (!archiveKey) return;
  void enqueue(snapshotProjectChat());
});
