import { derived, get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { getArchiveBytes } from '../cloud/api';
import { listCloudProjects } from '../cloud/api';
import {
  embeddingIndexDownloadUrl,
  embeddingIndexUploadUrl,
  putIndexBlob,
  setCloudEmbeddingEnabled,
} from '../cloud/embedding-api';
import { shouldIgnorePath } from '../llm/context-filter';
import { models, workspaceName } from '../stores/app';
import { authState } from '../stores/auth';
import type { AuthUsage } from '../auth/api';
import { fsStore } from '../fs/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import type { LlmModel } from '../types';
import { isIcoderFamily } from '../types';
import {
  decodeIndexBlob,
  encodeIndexBlob,
  UnsupportedIndexVersionError,
  type IndexChunk,
} from './blob';
import {
  deleteProjectChunkIds,
  listProjectChunks,
  replaceProjectChunks,
  upsertProjectChunks,
} from './db';
import {
  buildEmbedSpec,
  defaultModelForRole,
  EMBEDDING_ROLE,
  modelBalance,
  modelForIndexTag,
  RERANK_ROLE,
  resolveRoleModel,
} from './embed-api';
import { ensureCodexSession } from '../llm/codex-oauth';
import {
  cancelIndex,
  embedQueryRemote,
  enqueueIndex,
  loadVectors,
  rerankRemote,
  removeVectors,
  resetVectorIndex,
  searchVectors,
  setIndexListeners,
  upsertVectors,
} from './engine';
import { emitToast } from '../toast';
import {
  embeddingPrefs,
  embeddingPrefsExist,
  loadEmbeddingNoticeSeen,
  loadEmbeddingPrefs,
  saveEmbeddingNoticeSeen,
  saveEmbeddingPrefs,
  type ProjectEmbeddingPrefs,
  type TriState,
} from './prefs';
import { hashText } from './skeleton';
import { isIndexableFile, mayHoldIndexable, type DirRules } from './indexable';
import {
  bindWorkspaceToProject,
  onAgentDirtyChange,
  setAgentScopeProject,
  snapshotAgentDirty,
  takeAgentDirty,
  takeAllAgentDirty,
  type AgentDirtyKind,
} from './agent-scope';
import { INSUFFICIENT_TOKENS_CODE, type IndexItem } from './queue-core';
import type { WorkerIndexResult } from './wire';

const DEFAULT_PREFS: ProjectEmbeddingPrefs = {
  embedding: 'no',
  reranker: 'yes',
  dirs: {},
  embeddingModelId: null,
  rerankerModelId: null,
};

function indexRecommendation(): string {
  return tr('lib.embedding.recommend');
}

function noEmbedderReason(): string {
  return tr('lib.embedding.noModel');
}

type LiveChunk = { path: string; text: string; startLine: number; endLine: number };

/** One embedding-index hit for the project search box. */
export type EmbeddingSearchHit = {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
};

function liveChunkOf(chunk: { path: string; text: string; startLine?: number; endLine?: number }): LiveChunk {
  const startLine = typeof chunk.startLine === 'number' && chunk.startLine > 0 ? Math.floor(chunk.startLine) : 1;
  const endLine =
    typeof chunk.endLine === 'number' && chunk.endLine >= startLine ? Math.floor(chunk.endLine) : startLine;
  return { path: chunk.path, text: chunk.text, startLine, endLine };
}
/** A file waiting for its embedding result. `seq` tells a current result from a stale one. */
type QueueRecord = { text: string; seq: number };

export const embeddingChunkCountStore = writable(0);
/** Files waiting for embedding (queued, in flight or waiting for backoff). */
export const embeddingQueueCountStore = writable(0);
/** Indexable files found by the last scan (or stored in the index on open). */
export const embeddingTotalStore = writable(0);
/** Why indexing cannot proceed right now (no model, empty balance). Null when it can. The queue is kept. */
export const embeddingBlockedReasonStore = writable<string | null>(null);

/** Text for an empty balance; names the tariff when the model is i-coder Lite or Pro. */
export function balanceBlockedReason(model: LlmModel | null): string {
  const tariff = model?.provider === 'icoder_pro' ? ' Pro' : model?.provider === 'icoder_lite' ? ' Lite' : '';
  return tr('lib.embedding.balanceBlocked', { tariff });
}

export type EmbeddingProgress = { total: number; indexed: number; remaining: number };

/** Progress by file: `remaining` is the queue, `indexed` is what is already done. */
export const embeddingProgressStore = derived(
  [embeddingTotalStore, embeddingQueueCountStore],
  ([$total, $queue]): EmbeddingProgress => {
    // Files queued after the scan (agent edits) are counted too, so indexed never goes negative.
    const total = Math.max($total, $queue);
    return { total, remaining: $queue, indexed: total - $queue };
  },
);

let activeKey = '';
let dimensions = 0;
let modelTag = '';
const live = new Map<string, LiveChunk>();
let fileHashes: Record<string, string> = {};
let busy = false;
let queue = new Map<string, QueueRecord>();
let seqCounter = 0;
let onlineHooked = false;
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Resumes a balance-paused queue as soon as the embedder's tariff gets tokens again. */
let lastUsage: AuthUsage | null = null;
authState.subscribe((state) => {
  const before = lastUsage;
  const usage = state.usage ?? null;
  lastUsage = usage;
  if (!usage || !activeKey || !queue.size || get(embeddingBlockedReasonStore) === null) return;
  const embedder = pickEmbedder();
  if (!embedder) return;
  const now = modelBalance(embedder, usage);
  const prev = modelBalance(embedder, before) ?? 0;
  if (now !== null && now > 0 && prev <= 0) void resumeEmbeddingQueue();
});

setIndexListeners({ onResult: (result) => void handleIndexResult(result) });
onAgentDirtyChange((projectKey) => saveLater(agentKey(projectKey), () => snapshotAgentDirty(projectKey)));

function filesKey(projectKey: string): string {
  return `embeddingFiles:${projectKey}`;
}

function queueKey(projectKey: string): string {
  return `embeddingQueue:${projectKey}`;
}

function agentKey(projectKey: string): string {
  return `embeddingAgentDirty:${projectKey}`;
}

function noteCount() {
  embeddingChunkCountStore.set(live.size);
}

function updateQueueCount() {
  embeddingQueueCountStore.set(queue.size);
}

export function embeddingChunkCount(): number {
  return live.size;
}

/** Debounced IDB write; the last scheduled reader for a key wins. */
function saveLater(key: string, read: () => unknown): void {
  const prev = saveTimers.get(key);
  if (prev) clearTimeout(prev);
  saveTimers.set(
    key,
    setTimeout(() => {
      saveTimers.delete(key);
      void saveHandleValue(key, read()).catch((error) => console.warn('[embedding] save failed', error));
    }, 300),
  );
}

function saveQueueLater(): void {
  if (!activeKey) return;
  const map = queue;
  saveLater(queueKey(activeKey), () => Object.fromEntries(map));
}

export async function onProjectOpened(projectKey: string): Promise<void> {
  try {
    await openProject(projectKey);
    hookOnline();
    await restoreAgentLeftovers(projectKey);
    void resumeEmbeddingQueue();
  } catch (error) {
    console.warn('[embedding] project open failed', error);
  }
}

async function openProject(projectKey: string): Promise<void> {
  activeKey = projectKey;
  setAgentScopeProject(projectKey);
  const fs = get(fsStore);
  if (fs) bindWorkspaceToProject(fs, projectKey);
  live.clear();
  noteCount();
  dimensions = 0;
  modelTag = '';
  fileHashes = {};
  queue = new Map();
  updateQueueCount();
  embeddingTotalStore.set(0);
  embeddingBlockedReasonStore.set(null);
  void cancelIndex('all').catch(() => undefined);
  await resetVectorIndex().catch(() => undefined);
  const prefs = await ensureProjectPrefs(projectKey);
  await maybeShowIndexRecommendation(projectKey, prefs);
  const storedHashes = await loadHandleValue(filesKey(projectKey));
  if (storedHashes && typeof storedHashes === 'object') fileHashes = storedHashes as Record<string, string>;
  // Files already in the index count as done until the next scan replaces this number.
  embeddingTotalStore.set(Object.keys(fileHashes).length);
  queue = await loadQueue(projectKey, prefs.embedding === 'yes');
  updateQueueCount();
  const rows = await listProjectChunks(projectKey);
  if (rows.length && rows.every((row) => typeof row.startLine === 'number')) {
    await adopt(rows[0].dimensions, rows);
    await dropUnindexablePaths();
    return;
  }
  // Chunks saved before line ranges existed: drop them and rebuild with the new text format.
  if (rows.length) await clearAllChunks();
  await dropUnindexablePaths();
  if (prefs.embedding !== 'yes') return;
  if (projectKey.startsWith('cloud:')) {
    const restored = await restoreCloud(projectKey.slice('cloud:'.length)).catch(() => false);
    if (restored) {
      await dropUnindexablePaths();
      return;
    }
  }
  void reindexProject();
}

/**
 * Stops all embedding work and forgets the open project. Called when the workspace
 * is closed or replaced. The pending queue is saved first, so a later open resumes it.
 */
export async function stopEmbeddingIndex(): Promise<void> {
  saveQueueLater();
  activeKey = '';
  queue = new Map();
  updateQueueCount();
  embeddingTotalStore.set(0);
  embeddingBlockedReasonStore.set(null);
  live.clear();
  noteCount();
  fileHashes = {};
  dimensions = 0;
  modelTag = '';
  if (uploadTimer) {
    clearTimeout(uploadTimer);
    uploadTimer = null;
  }
  embedderRetryUnsub?.();
  embedderRetryUnsub = null;
  await cancelIndex('all').catch(() => undefined);
  await resetVectorIndex().catch(() => undefined);
}

/** Restores the pending-file list saved before the page was closed. */
async function loadQueue(projectKey: string, enabled: boolean): Promise<Map<string, QueueRecord>> {
  const next = new Map<string, QueueRecord>();
  if (!enabled) return next;
  const stored = await loadHandleValue(queueKey(projectKey));
  if (stored && typeof stored === 'object') {
    for (const [path, value] of Object.entries(stored as Record<string, { text?: unknown }>)) {
      if (typeof value?.text === 'string') next.set(path, { text: value.text, seq: ++seqCounter });
    }
  }
  return next;
}

/** Changes left by a run that never reached its flush (page reload, crash). */
async function restoreAgentLeftovers(projectKey: string): Promise<void> {
  // Without a workspace every path would look deleted; keep the saved set for the next open.
  if (!get(fsStore)) return;
  const key = agentKey(projectKey);
  const leftovers = new Map<string, AgentDirtyKind>();
  const stored = await loadHandleValue(key);
  if (stored && typeof stored === 'object') {
    for (const [path, kind] of Object.entries(stored as Record<string, AgentDirtyKind>)) leftovers.set(path, kind);
  }
  for (const [path, kind] of takeAllAgentDirty(projectKey)) {
    leftovers.delete(path);
    leftovers.set(path, kind);
  }
  if (!leftovers.size) return;
  await saveHandleValue(key, {});
  await applyDirty(leftovers);
}

function hookOnline(): void {
  if (onlineHooked || typeof window === 'undefined') return;
  onlineHooked = true;
  window.addEventListener('online', () => void resumeEmbeddingQueue());
}

/** First open: embedding is off. Cloud projects keep the server flag in sync. */
async function ensureProjectPrefs(projectKey: string): Promise<ProjectEmbeddingPrefs> {
  const existed = await embeddingPrefsExist(projectKey);
  if (!existed) {
    const prefs: ProjectEmbeddingPrefs = { ...DEFAULT_PREFS, dirs: {} };
    await saveEmbeddingPrefs(projectKey, prefs);
    if (projectKey.startsWith('cloud:')) {
      await setCloudEmbeddingEnabled(projectKey.slice('cloud:'.length), false).catch(() => undefined);
    }
    return prefs;
  }
  const local = await loadEmbeddingPrefs(projectKey);
  return resolveCloudPrefs(projectKey, local);
}

/** Keep local embedding flag aligned with cloud project setting. */
async function resolveCloudPrefs(projectKey: string, prefs: ProjectEmbeddingPrefs): Promise<ProjectEmbeddingPrefs> {
  if (!projectKey.startsWith('cloud:')) return prefs;
  const id = projectKey.slice('cloud:'.length);
  const list = await listCloudProjects().catch(() => []);
  const enabled = list.find((row) => row.id === id)?.embedding_enabled;
  if (enabled == null) return prefs;
  const want: TriState = enabled ? 'yes' : 'no';
  if (prefs.embedding === want) return prefs;
  const next = { ...prefs, embedding: want };
  await saveEmbeddingPrefs(projectKey, next);
  return next;
}

/** Once per project, while embedding indexing is off. */
async function maybeShowIndexRecommendation(projectKey: string, prefs: ProjectEmbeddingPrefs): Promise<void> {
  if (prefs.embedding === 'yes') return;
  if (await loadEmbeddingNoticeSeen(projectKey)) return;
  emitToast(indexRecommendation(), {
    sticky: true,
    variant: 'info',
    action: {
      label: tr('lib.embedding.settings'),
      onClick: () => {
        void import('../fs/editor').then((m) => m.openSettingsTab('project'));
      },
    },
  });
  await saveEmbeddingNoticeSeen(projectKey);
}

/**
 * Saves folder rules and applies them: files that are now excluded leave the queue and the index.
 * Runs a reindex when indexing is on, so newly included folders get embedded.
 */
export async function updateProjectIndexDirs(projectKey: string, dirs: DirRules): Promise<void> {
  const prev = get(embeddingPrefs);
  const next: ProjectEmbeddingPrefs = { ...prev, dirs };
  await saveEmbeddingPrefs(projectKey, next);
  if (projectKey !== activeKey || next.embedding !== 'yes') return;
  const dropped = [...queue.keys()].filter((path) => !isIndexableFile(path, dirs));
  if (dropped.length) {
    for (const path of dropped) queue.delete(path);
    updateQueueCount();
    saveQueueLater();
    await cancelIndex(dropped).catch(() => undefined);
  }
  // reindexProject returns early while a scan is running, so wait for it first.
  while (busy) await new Promise((resolve) => setTimeout(resolve, 50));
  if (activeKey !== projectKey) return;
  await reindexProject();
}

export async function updateProjectEmbedding(
  projectKey: string,
  patch: Partial<ProjectEmbeddingPrefs>,
): Promise<void> {
  const prev = get(embeddingPrefs);
  const next = { ...prev, ...patch };
  await saveEmbeddingPrefs(projectKey, next);
  if (projectKey.startsWith('cloud:') && patch.embedding) {
    await setCloudEmbeddingEnabled(projectKey.slice('cloud:'.length), patch.embedding === 'yes').catch(() => undefined);
  }
  if (next.embedding !== 'yes' && prev.embedding === 'yes') {
    queue.clear();
    updateQueueCount();
    embeddingTotalStore.set(0);
    embeddingBlockedReasonStore.set(null);
    saveQueueLater();
    void cancelIndex('all').catch(() => undefined);
  }
  if (next.embedding === 'yes' && prev.embedding !== 'yes') void reindexProject();
  // Vectors of two embedding models do not mix: a new model means a full reindex.
  const embeddingModelChanged =
    patch.embeddingModelId !== undefined && patch.embeddingModelId !== prev.embeddingModelId;
  if (embeddingModelChanged && next.embedding === 'yes' && projectKey === activeKey) {
    if (live.size || queue.size || Object.keys(fileHashes).length) await dropIndexAndReindex();
  }
}

/** Background entry: never rejects, so fire-and-forget callers stay safe. */
export async function reindexProject(): Promise<void> {
  try {
    await runReindex();
  } catch (error) {
    console.warn('[embedding] reindex failed', error);
  }
}

/**
 * Manual full rebuild: drops every chunk and re-embeds all workspace files.
 * Unlike reindexProject, which skips files whose digest is unchanged.
 * Refuses when there is no usable embedding model, so the current index is not wiped for nothing.
 */
export async function rebuildProjectIndex(): Promise<void> {
  if (!activeKey || get(embeddingPrefs).embedding !== 'yes') return;
  const embedder = pickEmbedder();
  if (!embedder) throw new Error(noEmbedderReason());
  const balance = modelBalance(embedder, get(authState).usage);
  if (balance !== null && balance <= 0) throw new Error(balanceBlockedReason(embedder));
  await dropIndexAndReindex();
}

/** Drops the queue, the cancel-able worker jobs and every stored chunk, then reindexes from scratch. */
async function dropIndexAndReindex(): Promise<void> {
  if (!activeKey) return;
  const projectKey = activeKey;
  // reindexProject returns early while a scan is running, so wait for it first.
  while (busy) await new Promise((resolve) => setTimeout(resolve, 50));
  if (activeKey !== projectKey) return;
  queue.clear();
  updateQueueCount();
  saveQueueLater();
  await cancelIndex('all').catch(() => undefined);
  await clearAllChunks();
  if (activeKey !== projectKey) return;
  await reindexProject();
}

async function runReindex(): Promise<void> {
  const fs = get(fsStore);
  if (!activeKey || !fs || get(embeddingPrefs).embedding !== 'yes' || busy) return;
  const projectKey = activeKey;
  busy = true;
  try {
    const files: { path: string; text: string }[] = [];
    const seen = new Set<string>();
    const rules: DirRules = get(embeddingPrefs).dirs ?? {};
    const walk = async (rel = '') => {
      const items = await fs.listDir(rel);
      for (const item of items) {
        if (item.kind === 'directory') {
          if (shouldIgnorePath(item.path, true, fs.gitignore)) continue;
          if (!mayHoldIndexable(item.path, rules)) continue;
          await walk(item.path);
        } else if (isIndexableFile(item.path, rules) && !shouldIgnorePath(item.path, false, fs.gitignore)) {
          seen.add(item.path);
          try {
            files.push({ path: item.path, text: await fs.readFile(item.path) });
          } catch {
            /* unreadable: keep the existing entry */
          }
        }
      }
    };
    await walk();
    if (activeKey !== projectKey) return;
    for (const path of staleIndexPaths(seen)) await removeEmbeddingPath(path);
    embeddingTotalStore.set(files.length);
    await enqueueFiles(files);
  } finally {
    busy = false;
  }
}

/** Indexed paths that no longer exist in the workspace. */
function staleIndexPaths(seen: Set<string>): string[] {
  const indexed = new Set<string>([...Object.keys(fileHashes)]);
  for (const chunk of live.values()) indexed.add(chunk.path);
  return [...indexed].filter((path) => !seen.has(path));
}

export async function reindexFile(path: string, content: string): Promise<void> {
  try {
    await enqueueFiles([{ path, text: content }]);
  } catch (error) {
    console.warn('[embedding] file reindex failed', error);
  }
}

/**
 * Adds files to the pending queue (IDB mirror) and sends them to the worker.
 * The worker debounces, batches and retries. Results apply only after the worker
 * returns chunks, so the old index stays in place until then.
 */
async function enqueueFiles(files: { path: string; text: string }[]): Promise<void> {
  if (!activeKey || get(embeddingPrefs).embedding !== 'yes') return;
  const rules: DirRules = get(embeddingPrefs).dirs ?? {};
  const items: IndexItem[] = [];
  for (const file of files) {
    if (!isIndexableFile(file.path, rules)) {
      // Edited into an excluded folder or type: forget any older chunks of this path.
      await removeEmbeddingPath(file.path);
      continue;
    }
    const seq = ++seqCounter;
    queue.set(file.path, { text: file.text, seq });
    items.push({ path: file.path, text: file.text, seq, knownDigest: fileHashes[file.path] });
  }
  if (!items.length) return;
  updateQueueCount();
  saveQueueLater();
  await sendItems(items);
}

async function sendItems(items: IndexItem[]): Promise<void> {
  if (!activeKey) return;
  const embedder = pickEmbedder();
  if (!embedder) {
    // Files stay in the queue; the reason shows in the progress bar.
    embeddingBlockedReasonStore.set(noEmbedderReason());
    console.warn('[embedding] no embedder model yet; queued until models load');
    scheduleEmbedderRetry();
    return;
  }
  const balance = modelBalance(embedder, get(authState).usage);
  if (balance !== null && balance <= 0) {
    // Known empty balance: do not send. The queue resumes when the balance grows.
    embeddingBlockedReasonStore.set(balanceBlockedReason(embedder));
    return;
  }
  await pinDefaultModels();
  embeddingBlockedReasonStore.set(null);
  await ensureCodexSession(embedder);
  await enqueueIndex(items, buildEmbedSpec(embedder, '/embeddings', EMBEDDING_ROLE)).catch((error) =>
    console.warn('[embedding] enqueue failed', error),
  );
}

/**
 * Saves the resolved default models once, the first time they are needed. Later changes
 * to balance or BYOK checkboxes then do not silently swap the model that built the index.
 */
async function pinDefaultModels(): Promise<void> {
  if (!activeKey) return;
  const prefs = get(embeddingPrefs);
  const usage = get(authState).usage;
  const all = get(models);
  const patch: Partial<ProjectEmbeddingPrefs> = {};
  if (!prefs.embeddingModelId) {
    const model = defaultModelForRole('embedding', all, usage);
    if (model) patch.embeddingModelId = model.id;
  }
  if (!prefs.rerankerModelId) {
    const model = defaultModelForRole('reranker', all, usage);
    if (model) patch.rerankerModelId = model.id;
  }
  if (Object.keys(patch).length) await saveEmbeddingPrefs(activeKey, { ...prefs, ...patch });
}

/** Sends every pending file again: after open, when back online, or when models load. */
export async function resumeEmbeddingQueue(): Promise<void> {
  if (!activeKey || get(embeddingPrefs).embedding !== 'yes') return;
  await dropUnindexablePaths();
  if (!queue.size) return;
  const items: IndexItem[] = [...queue].map(([path, record]) => ({
    path,
    text: record.text,
    seq: record.seq,
    knownDigest: fileHashes[path],
  }));
  await sendItems(items);
}

/** Drops queue records, hashes and chunks whose path is no longer allowed by the current preset or folder rules. */
async function dropUnindexablePaths(): Promise<void> {
  if (!activeKey) return;
  const rules: DirRules = get(embeddingPrefs).dirs ?? {};
  const paths = new Set<string>([
    ...queue.keys(),
    ...Object.keys(fileHashes),
    ...[...live.values()].map((chunk) => chunk.path),
  ]);
  let dropped = false;
  for (const path of paths) {
    if (isIndexableFile(path, rules)) continue;
    await removeEmbeddingPath(path);
    dropped = true;
  }
  if (dropped) embeddingTotalStore.set(Object.keys(fileHashes).length);
}

async function handleIndexResult(result: WorkerIndexResult): Promise<void> {
  // No open project (closed or switched): a late worker result must not touch any index.
  if (!activeKey) return;
  const record = queue.get(result.path);
  // Superseded by a newer edit, cancelled, or from another project: ignore.
  if (!record || record.seq !== result.seq) return;
  if (result.status === 'failed') {
    if (result.code === INSUFFICIENT_TOKENS_CODE) {
      // Empty balance: keep every record. The queue resumes when the balance grows.
      embeddingBlockedReasonStore.set(balanceBlockedReason(pickEmbedder()));
      updateQueueCount();
      saveQueueLater();
      return;
    }
    if (result.permanent) {
      console.warn('[embedding] file dropped', result.path, result.message);
      queue.delete(result.path);
    } else {
      console.warn('[embedding] file stays queued until next resume', result.path, result.message);
    }
    updateQueueCount();
    saveQueueLater();
    return;
  }
  if (result.status === 'ok') {
    try {
      // false: the model changed and a full reindex was started; keep this record queued.
      if (!(await applyFileResult(result.path, result.digest, result.chunks))) return;
    } catch (error) {
      console.warn('[embedding] apply failed; file stays queued', error);
      return;
    }
  }
  // A file went through (ok or unchanged): the model and balance are working.
  embeddingBlockedReasonStore.set(null);
  if (queue.get(result.path)?.seq === result.seq) queue.delete(result.path);
  updateQueueCount();
  saveQueueLater();
}

/**
 * Atomic swap for one file: runs only after the worker returned vectors.
 * Old chunks are dropped here, not before the request.
 */
async function applyFileResult(path: string, digest: string, chunks: IndexChunk[]): Promise<boolean> {
  if (!activeKey) return false;
  if (!chunks.length) {
    await dropPath(path);
    delete fileHashes[path];
    await persistHashes();
    scheduleCloudUpload();
    return true;
  }
  const dims = chunks[0].vector.length;
  if (!dims) return false;
  if (dimensions && dimensions !== dims) {
    // A different embedding model makes every stored vector unusable. The reindex
    // re-enqueues all files, this one included.
    await clearAllChunks();
    void reindexProject();
    return false;
  }
  const current = pickEmbedder();
  if (current && modelTag && embedderTag(current) !== modelTag) {
    // The embedding model changed under an index built with another one: vectors would not mix.
    await clearAllChunks();
    void reindexProject();
    return false;
  }
  await dropPath(path);
  if (current) modelTag = embedderTag(current);
  await upsertProjectChunks(activeKey, chunks, dims);
  dimensions = dims;
  for (const chunk of chunks) live.set(chunk.id, liveChunkOf(chunk));
  noteCount();
  await upsertVectors(dims, chunks.map((chunk) => ({ id: chunk.id, vector: chunk.vector })));
  fileHashes[path] = digest;
  await persistHashes();
  scheduleCloudUpload();
  return true;
}

export async function removeEmbeddingPath(path: string): Promise<void> {
  const under = (key: string) => key === path || key.startsWith(`${path}/`);
  const removed = [...queue.keys()].filter(under);
  if (removed.length) {
    for (const key of removed) queue.delete(key);
    updateQueueCount();
    saveQueueLater();
    await cancelIndex(removed).catch(() => undefined);
  }
  const hasHashes = Object.keys(fileHashes).some(under);
  if (!live.size && !hasHashes) return;
  await dropPath(path);
  delete fileHashes[path];
  for (const key of Object.keys(fileHashes)) {
    if (key.startsWith(`${path}/`)) delete fileHashes[key];
  }
  await persistHashes();
  scheduleCloudUpload();
}

/**
 * Called once when an agent run ends (done, step limit, abort or error). Takes this
 * session's changes and reindexes the final content of each file, or removes it.
 * Never throws.
 */
export async function flushAgentIndex(sessionId: string): Promise<void> {
  try {
    if (!activeKey) return;
    await applyDirty(takeAgentDirty(sessionId, activeKey));
  } catch (error) {
    console.warn('[embedding] agent index flush failed', error);
  }
}

/** Reads each path's final content; a missing path means it was deleted. */
async function applyDirty(dirty: Map<string, AgentDirtyKind>): Promise<void> {
  if (!dirty.size) return;
  const fs = get(fsStore);
  if (!fs) return;
  for (const path of dirty.keys()) {
    let content: string | null = null;
    try {
      content = await fs.readFile(path);
    } catch {
      content = null;
    }
    if (content !== null) await reindexFile(path, content);
    else await removeEmbeddingPath(path);
  }
}

/**
 * Vector search (and optional rerank) for the chat query.
 * `onBusy(true)` fires right before the first embedding/rerank request, `onBusy(false)` after it settles.
 * Early returns without requests do not call `onBusy`.
 */
export async function searchCodeIndex(
  query: string,
  rerank: boolean,
  onBusy?: (busy: boolean) => void,
): Promise<{ block: string; paths: string[] } | null> {
  if (!live.size) return null;
  const embedder = pickEmbedder();
  if (!embedder) return null;
  onBusy?.(true);
  try {
    // Query and rerank go straight to the worker: no debounce, no index queue.
    await ensureCodexSession(embedder);
    const vector = await embedQueryRemote(buildEmbedSpec(embedder, '/embeddings', EMBEDDING_ROLE), query);
    const k = rerank ? 20 : 3;
    const ids = await searchVectors(vector, k);
    let chosen = ids.slice(0, 3);
    const ranker = rerank && ids.length ? pickReranker() : null;
    if (ranker) {
      await ensureCodexSession(ranker);
      const docs = ids.map((id) => live.get(id)?.text ?? '');
      const order = await rerankRemote(buildEmbedSpec(ranker, '/rerank', RERANK_ROLE), query, docs, 3);
      const ranked = order.map((index) => ids[index]).filter((id): id is string => !!id);
      if (ranked.length) chosen = ranked.slice(0, 3);
    }
    const texts = chosen.map((id) => live.get(id)?.text).filter((text): text is string => !!text);
    if (!texts.length) return null;
    const paths = [...new Set(chosen.map((id) => live.get(id)?.path).filter((p): p is string => !!p))];
    const block = `<code_index>\nThese are file outlines, not bodies. Read a file before quoting or editing it.\n${texts.join('\n\n')}\n</code_index>`;
    return { block, paths };
  } finally {
    onBusy?.(false);
  }
}

/**
 * Semantic project search: embed the query, take a vector pool, then rerank down to `limit`.
 * Throws when there is no embedding model or its balance is empty. An empty index resolves to [].
 * A reranker failure keeps the vector order.
 */
export async function searchCodeIndexHits(
  query: string,
  opts?: { limit?: number; rerank?: boolean },
): Promise<EmbeddingSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const limit = Math.max(1, Math.floor(opts?.limit ?? 20));
  const wantRerank = opts?.rerank ?? get(embeddingPrefs).reranker === 'yes';
  const embedder = pickEmbedder();
  if (!embedder) throw new Error(noEmbedderReason());
  const balance = modelBalance(embedder, get(authState).usage);
  if (balance !== null && balance <= 0) throw new Error(balanceBlockedReason(embedder));
  if (!live.size) return [];

  await ensureCodexSession(embedder);
  const vector = await embedQueryRemote(buildEmbedSpec(embedder, '/embeddings', EMBEDDING_ROLE), q);
  const pool = wantRerank ? Math.max(limit * 2, 40) : limit;
  const ids = await searchVectors(vector, Math.min(live.size, pool));
  let chosen = ids.slice(0, limit);
  const ranker = wantRerank && ids.length ? pickReranker() : null;
  if (ranker) {
    const rankBalance = modelBalance(ranker, get(authState).usage);
    if (rankBalance === null || rankBalance > 0) {
      try {
        await ensureCodexSession(ranker);
        const docs = ids.map((id) => live.get(id)?.text ?? '');
        const order = await rerankRemote(buildEmbedSpec(ranker, '/rerank', RERANK_ROLE), q, docs, limit);
        const ranked: string[] = [];
        const seen = new Set<string>();
        for (const index of order) {
          const id = ids[index];
          if (!id || seen.has(id)) continue;
          seen.add(id);
          ranked.push(id);
          if (ranked.length >= limit) break;
        }
        if (ranked.length) chosen = ranked;
      } catch (error) {
        console.warn('[embedding] rerank failed; using vector order', error);
      }
    }
  }

  const hits: EmbeddingSearchHit[] = [];
  for (const id of chosen) {
    const chunk = live.get(id);
    if (!chunk) continue;
    hits.push({ id, path: chunk.path, startLine: chunk.startLine, endLine: chunk.endLine, text: chunk.text });
    if (hits.length >= limit) break;
  }
  return hits;
}

export async function exportIndexBlob(): Promise<Uint8Array | null> {
  if (!activeKey || !live.size || !dimensions) return null;
  const rows = await listProjectChunks(activeKey);
  return encodeIndexBlob({
    version: 2,
    dimensions,
    modelId: modelTag || 'embedding',
    chunks: rows.map((row) => ({
      id: row.id,
      path: row.path,
      hash: row.hash,
      startLine: row.startLine,
      endLine: row.endLine,
      text: row.text,
      vector: row.vector,
    })),
  });
}

function decodeImportedBlob(data: Uint8Array) {
  try {
    return decodeIndexBlob(data);
  } catch (error) {
    if (error instanceof UnsupportedIndexVersionError) {
      throw new Error(tr('lib.embedding.oldFormat'));
    }
    throw error;
  }
}

export async function importIndexBlob(data: Uint8Array, opts: { upload?: boolean } = {}): Promise<void> {
  const blob = decodeImportedBlob(data);
  if (dimensions && blob.dimensions !== dimensions && live.size) {
    throw new Error(tr('lib.embedding.dimensionMismatch'));
  }
  if (!activeKey) throw new Error(tr('lib.embedding.projectNotOpen'));
  // The index is only usable with the model that built it. Match it, never import silently.
  const matched = modelForIndexTag(blob.modelId, get(models));
  if (!matched) {
    throw new Error(tr('lib.embedding.modelMissing'));
  }
  const prefs = get(embeddingPrefs);
  if (prefs.embeddingModelId !== matched.id) {
    await saveEmbeddingPrefs(activeKey, { ...prefs, embeddingModelId: matched.id });
  }
  await replaceProjectChunks(activeKey, blob.chunks, blob.dimensions);
  fileHashes = groupHashes(blob.chunks);
  embeddingTotalStore.set(Object.keys(fileHashes).length);
  await persistHashes();
  await adopt(blob.dimensions, blob.chunks, blob.modelId);
  if (opts.upload !== false) scheduleCloudUpload();
}

function groupHashes(chunks: { path: string; text: string }[]): Record<string, string> {
  const byPath = new Map<string, string[]>();
  for (const chunk of chunks) {
    const list = byPath.get(chunk.path) ?? [];
    list.push(chunk.text);
    byPath.set(chunk.path, list);
  }
  const out: Record<string, string> = {};
  for (const [path, texts] of byPath) out[path] = hashText(texts.join('\n'));
  return out;
}

async function adopt(dims: number, chunks: IndexChunk[], tag = modelTag) {
  dimensions = dims;
  modelTag = tag;
  live.clear();
  for (const chunk of chunks) live.set(chunk.id, liveChunkOf(chunk));
  noteCount();
  await resetVectorIndex();
  await loadVectors(dims, chunks.map((chunk) => ({ id: chunk.id, vector: chunk.vector })));
}

async function clearAllChunks() {
  if (activeKey) await replaceProjectChunks(activeKey, [], 0);
  await resetVectorIndex().catch(() => undefined);
  live.clear();
  noteCount();
  dimensions = 0;
  modelTag = '';
  fileHashes = {};
  embeddingTotalStore.set(0);
  await persistHashes();
}

function embedderTag(embedder: LlmModel): string {
  return isIcoderFamily(embedder.provider) ? `icoder:${embedder.provider}` : embedder.modelId;
}

/** Embedding model of this project: saved in the project settings, or the default. */
function pickEmbedder(): LlmModel | null {
  return resolveRoleModel('embedding', get(embeddingPrefs), get(models), get(authState).usage);
}

/** Reranker model of this project; independent from the embedding model. */
function pickReranker(): LlmModel | null {
  return resolveRoleModel('reranker', get(embeddingPrefs), get(models), get(authState).usage);
}

let embedderRetryUnsub: (() => void) | null = null;

/** One-shot: when models appear, resume the queue (it may have waited for an embedder). */
function scheduleEmbedderRetry(): void {
  if (embedderRetryUnsub) return;
  let armed = true;
  const unsub = models.subscribe((list) => {
    if (!armed || !list.length || !pickEmbedder()) return;
    armed = false;
    embedderRetryUnsub = null;
    queueMicrotask(() => {
      unsub();
      void resumeEmbeddingQueue();
    });
  });
  if (armed) embedderRetryUnsub = unsub;
}

async function dropPath(path: string) {
  const ids = [...live.entries()].filter(([, chunk]) => chunk.path === path || chunk.path.startsWith(`${path}/`)).map(([id]) => id);
  for (const id of ids) live.delete(id);
  noteCount();
  if (activeKey) await deleteProjectChunkIds(activeKey, ids);
  if (ids.length) await removeVectors(ids);
}

async function persistHashes() {
  if (!activeKey) return;
  await saveHandleValue(filesKey(activeKey), fileHashes);
}

let uploadTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCloudUpload() {
  if (!activeKey.startsWith('cloud:') || get(embeddingPrefs).embedding !== 'yes') return;
  if (uploadTimer) clearTimeout(uploadTimer);
  uploadTimer = setTimeout(() => {
    void uploadCloud().catch(() => undefined);
  }, 1500);
}

async function uploadCloud() {
  if (!activeKey.startsWith('cloud:')) return;
  const bytes = await exportIndexBlob();
  if (!bytes) return;
  const url = await embeddingIndexUploadUrl(activeKey.slice('cloud:'.length));
  await putIndexBlob(url, bytes);
}

async function restoreCloud(projectId: string): Promise<boolean> {
  try {
    const url = await embeddingIndexDownloadUrl(projectId);
    const bytes = await getArchiveBytes(url);
    await importIndexBlob(bytes, { upload: false });
    return true;
  } catch {
    return false;
  }
}

export function projectIndexLabel(): string {
  const name = get(workspaceName) || 'project';
  return name.replace(/[^\w.-]+/g, '_');
}

export function triLabel(value: TriState): string {
  return value === 'yes' ? tr('lib.embedding.yes') : tr('lib.embedding.no');
}
