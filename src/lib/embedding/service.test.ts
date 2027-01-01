import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from 'svelte/store';

const h = vi.hoisted(() => ({
  listener: null as null | { onResult: (result: any) => void },
}));

vi.mock('./engine', () => ({
  setIndexListeners: vi.fn((l: { onResult: (result: any) => void }) => {
    h.listener = l;
  }),
  cancelIndex: vi.fn(async () => {}),
  embedQueryRemote: vi.fn(async () => new Float32Array([1, 0])),
  enqueueIndex: vi.fn(async () => {}),
  loadVectors: vi.fn(async () => {}),
  rerankRemote: vi.fn(async () => []),
  removeVectors: vi.fn(async () => {}),
  resetVectorIndex: vi.fn(async () => {}),
  searchVectors: vi.fn(async () => []),
  upsertVectors: vi.fn(async () => {}),
}));

vi.mock('./db', () => ({
  deleteProjectChunkIds: vi.fn(async () => {}),
  listProjectChunks: vi.fn(async () => []),
  replaceProjectChunks: vi.fn(async () => {}),
  upsertProjectChunks: vi.fn(async () => {}),
}));

vi.mock('./prefs', () => {
  const embeddingPrefs = writable({ embedding: 'yes', reranker: 'yes' });
  return {
    embeddingPrefs,
    embeddingPrefsExist: vi.fn(async () => true),
    loadEmbeddingNoticeSeen: vi.fn(async () => true),
    loadEmbeddingPrefs: vi.fn(async () => ({ embedding: 'yes', reranker: 'yes' })),
    saveEmbeddingNoticeSeen: vi.fn(async () => {}),
    // Like the real save: the store reflects what was written.
    saveEmbeddingPrefs: vi.fn(async (_key: string, prefs: unknown) => embeddingPrefs.set(prefs as any)),
  };
});

vi.mock('../stores/auth', () => ({
  authState: writable({ status: 'anonymous', user: null, usage: null, plan: null }),
}));

vi.mock('./skeleton', () => ({ hashText: () => 'hash' }));

vi.mock('../fs/store', () => ({ fsStore: writable(null) }));

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async () => undefined),
  saveHandleValue: vi.fn(async () => {}),
}));

vi.mock('../stores/app', () => ({
  models: writable([
    { id: 'emb', name: 'Embedder', provider: 'openai', baseURL: '', modelId: 'text-embedding', apiKey: 'k', proxyUrl: '', embedding: true },
    { id: 'icoder_lite_builtin', name: 'i-coder Lite', provider: 'icoder_lite', baseURL: '', modelId: '', apiKey: '', proxyUrl: '' },
  ]),
  workspaceName: writable('ws'),
}));

vi.mock('../cloud/api', () => ({
  getArchiveBytes: vi.fn(async () => new Uint8Array()),
  listCloudProjects: vi.fn(async () => []),
}));

vi.mock('../cloud/embedding-api', () => ({
  embeddingIndexDownloadUrl: vi.fn(async () => ''),
  embeddingIndexUploadUrl: vi.fn(async () => ''),
  putIndexBlob: vi.fn(async () => {}),
  setCloudEmbeddingEnabled: vi.fn(async () => {}),
}));

vi.mock('../llm/context-filter', () => ({ shouldIgnorePath: () => false }));
vi.mock('../treesitter/languages', () => ({
  languageIdForPath: (path: string) => (/\.(json|txt|log)$/.test(path) ? null : 'typescript'),
}));
vi.mock('../toast', () => ({ emitToast: vi.fn() }));

// llm/context pulls the editor, which subscribes to `ui`. This file's app mock does not provide it.
vi.mock('../llm/context', () => ({
  formatTokenCount: (n: number) => String(n),
}));

import { fsStore } from '../fs/store';
import { models } from '../stores/app';
import {
  flushAgentIndex,
  embeddingBlockedReasonStore,
  embeddingChunkCount,
  embeddingProgressStore,
  embeddingQueueCountStore,
  onProjectOpened,
  rebuildProjectIndex,
  reindexFile,
  resumeEmbeddingQueue,
  searchCodeIndexHits,
  stopEmbeddingIndex,
  updateProjectEmbedding,
} from './service';
import { authState } from '../stores/auth';
import { cancelIndex, embedQueryRemote, enqueueIndex, removeVectors, rerankRemote, searchVectors } from './engine';
import { deleteProjectChunkIds, listProjectChunks, replaceProjectChunks, upsertProjectChunks } from './db';
import { noteAgentWrite } from './agent-scope';
import { emitToast } from '../toast';
import {
  embeddingPrefs,
  loadEmbeddingNoticeSeen,
  loadEmbeddingPrefs,
  saveEmbeddingNoticeSeen,
} from './prefs';

const PROJECT = 'local:proj-service-test';

const OFF_PREFS = {
  embedding: 'no',
  reranker: 'yes',
  dirs: {},
  embeddingModelId: null,
  rerankerModelId: null,
} as const;

/** Seq of the most recent job sent to the worker. */
function lastSentSeq(): number {
  const calls = vi.mocked(enqueueIndex).mock.calls;
  return calls[calls.length - 1][0][0].seq;
}

function emit(result: unknown) {
  h.listener!.onResult(result);
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('embedding service: atomic index swap', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(listProjectChunks).mockResolvedValueOnce([
      {
        id: 'a.ts#0',
        path: 'a.ts',
        hash: 'h1',
        startLine: 1,
        endLine: 1,
        text: 'old body',
        dimensions: 2,
        vector: new Float32Array([1, 0]),
      },
    ] as any);
    await onProjectOpened(PROJECT);
  });

  it('keeps old chunks and the queue record when the worker reports a retryable failure', async () => {
    await reindexFile('a.ts', 'new body');
    await settle();
    const seq = lastSentSeq();

    emit({ status: 'failed', seq, path: 'a.ts', permanent: false, message: 'rate limited' });
    await settle();

    expect(embeddingChunkCount()).toBe(1);
    expect(get(embeddingQueueCountStore)).toBe(1);
    expect(deleteProjectChunkIds).not.toHaveBeenCalled();
    expect(removeVectors).not.toHaveBeenCalled();
  });

  it('ignores a result whose seq is older than the queued record', async () => {
    await reindexFile('a.ts', 'v1');
    await settle();
    const stale = lastSentSeq();
    await reindexFile('a.ts', 'v2');
    await settle();

    emit({
      status: 'ok',
      seq: stale,
      path: 'a.ts',
      digest: 'd1',
      chunks: [{ id: 'a.ts#0', path: 'a.ts', hash: 'h', text: 'v1', vector: new Float32Array([0, 1]) }],
    });
    await settle();

    expect(upsertProjectChunks).not.toHaveBeenCalled();
    expect(get(embeddingQueueCountStore)).toBe(1);
  });

  it('swaps chunks only when the worker returns vectors, then clears the queue record', async () => {
    await reindexFile('a.ts', 'new body');
    await settle();
    const seq = lastSentSeq();

    emit({
      status: 'ok',
      seq,
      path: 'a.ts',
      digest: 'd2',
      chunks: [{ id: 'a.ts#0', path: 'a.ts', hash: 'h2', text: 'new body', vector: new Float32Array([0, 1]) }],
    });
    await settle();

    expect(deleteProjectChunkIds).toHaveBeenCalledWith(PROJECT, ['a.ts#0']);
    expect(upsertProjectChunks).toHaveBeenCalledTimes(1);
    expect(get(embeddingQueueCountStore)).toBe(0);
  });
});

describe('embedding service: agent run flush', () => {
  it('sends the final content once per path after the run, not per write', async () => {
    const readFile = vi.fn(async () => 'final content');
    const fs = { readFile, listDir: vi.fn(async () => []) } as unknown as any;
    fsStore.set(fs);
    await onProjectOpened(PROJECT);
    vi.mocked(enqueueIndex).mockClear();

    noteAgentWrite('run-flush', fs, 'b.ts');
    noteAgentWrite('run-flush', fs, 'b.ts');
    noteAgentWrite('run-flush', fs, 'b.ts');
    expect(enqueueIndex).not.toHaveBeenCalled();

    await flushAgentIndex('run-flush');
    await settle();

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledWith('b.ts');
    const sent = vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0]);
    expect(sent.map((item) => [item.path, item.text])).toEqual([['b.ts', 'final content']]);

    fsStore.set(null);
  });
});

describe('embedding service: chunks saved before line ranges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    fsStore.set(null);
  });

  it('drops legacy chunks on open and re-embeds the workspace', async () => {
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => [{ path: 'a.ts', kind: 'file' }]),
    } as unknown as any;
    fsStore.set(fs);
    vi.mocked(listProjectChunks).mockResolvedValueOnce([
      { id: 'a.ts#0', path: 'a.ts', hash: 'h1', text: 'a.ts\nold', dimensions: 2, vector: new Float32Array([1, 0]) },
    ] as any);

    await onProjectOpened(PROJECT);
    await settle();
    await settle();

    expect(replaceProjectChunks).toHaveBeenCalledWith(PROJECT, [], 0);
    expect(upsertProjectChunks).not.toHaveBeenCalled();
    const sent = vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0]);
    // Open runs a reindex and then resumes the queue, so a path may be sent twice; the worker coalesces by path.
    expect([...new Set(sent.map((item) => item.path))]).toEqual(['a.ts']);
    expect(sent.every((item) => item.knownDigest === undefined)).toBe(true);
  });
});

describe('embedding service: progress by file', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    fsStore.set(null);
    await stopEmbeddingIndex();
  });

  it('counts scanned files as total and drains the queue as results arrive', async () => {
    const names = ['a.ts', 'b.ts', 'c.ts'];
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => names.map((path) => ({ path, kind: 'file' }))),
    } as unknown as any;
    fsStore.set(fs);

    await onProjectOpened(PROJECT);
    await settle();
    await settle();

    expect(get(embeddingProgressStore)).toEqual({ total: 3, indexed: 0, remaining: 3 });

    const seqByPath = new Map(
      vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0]).map((item) => [item.path, item.seq]),
    );
    emit({ status: 'unchanged', seq: seqByPath.get('a.ts'), path: 'a.ts' });
    emit({ status: 'unchanged', seq: seqByPath.get('b.ts'), path: 'b.ts' });
    await settle();

    expect(get(embeddingProgressStore)).toEqual({ total: 3, indexed: 2, remaining: 1 });
  });

  it('reports no total after the project is closed', async () => {
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => [{ path: 'a.ts', kind: 'file' }]),
    } as unknown as any;
    fsStore.set(fs);
    await onProjectOpened(PROJECT);
    await settle();
    expect(get(embeddingProgressStore).total).toBe(1);

    await stopEmbeddingIndex();
    expect(get(embeddingProgressStore)).toEqual({ total: 0, indexed: 0, remaining: 0 });
  });
});

describe('embedding service: stop when the project closes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    fsStore.set(null);
  });

  it('cancels the worker, empties the queue and ignores later resumes', async () => {
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => []),
    } as unknown as any;
    fsStore.set(fs);
    await onProjectOpened(PROJECT);
    await settle();
    await reindexFile('a.ts', 'v1');
    await settle();
    expect(get(embeddingQueueCountStore)).toBe(1);

    vi.clearAllMocks();
    await stopEmbeddingIndex();
    expect(cancelIndex).toHaveBeenCalledWith('all');
    expect(get(embeddingQueueCountStore)).toBe(0);
    expect(embeddingChunkCount()).toBe(0);

    await resumeEmbeddingQueue();
    await reindexFile('b.ts', 'body');
    await settle();
    expect(enqueueIndex).not.toHaveBeenCalled();
  });

  it('drops a worker result that arrives after the project was closed', async () => {
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => []),
    } as unknown as any;
    fsStore.set(fs);
    await onProjectOpened(PROJECT);
    await settle();
    await reindexFile('a.ts', 'v1');
    await settle();
    const seq = lastSentSeq();

    await stopEmbeddingIndex();
    vi.clearAllMocks();
    emit({
      status: 'ok',
      seq,
      path: 'a.ts',
      digest: 'd1',
      chunks: [{ id: 'a.ts#0', path: 'a.ts', hash: 'h', text: 'v1', vector: new Float32Array([0, 1]) }],
    });
    await settle();

    expect(upsertProjectChunks).not.toHaveBeenCalled();
    expect(deleteProjectChunkIds).not.toHaveBeenCalled();
  });
});

describe('embedding service: indexing off by default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    fsStore.set(null);
  });

  it('shows the recommendation once per project and does not index', async () => {
    vi.mocked(loadEmbeddingPrefs).mockResolvedValueOnce(OFF_PREFS);
    vi.mocked(loadEmbeddingNoticeSeen).mockResolvedValueOnce(false);
    fsStore.set({
      readFile: vi.fn(async () => ''),
      listDir: vi.fn(async () => [{ path: 'a.ts', kind: 'file' }]),
    } as unknown as any);

    await onProjectOpened(PROJECT);
    await settle();

    expect(emitToast).toHaveBeenCalledTimes(1);
    expect(vi.mocked(emitToast).mock.calls[0][0]).toBe(
      'Turn on embedding indexing so the AI can search this project',
    );
    expect(saveEmbeddingNoticeSeen).toHaveBeenCalledWith(PROJECT);
    expect(enqueueIndex).not.toHaveBeenCalled();
  });

  it('does not repeat the recommendation after it was seen', async () => {
    vi.mocked(loadEmbeddingPrefs).mockResolvedValueOnce(OFF_PREFS);
    vi.mocked(loadEmbeddingNoticeSeen).mockResolvedValueOnce(true);

    await onProjectOpened(PROJECT);
    await settle();

    expect(emitToast).not.toHaveBeenCalled();
    expect(saveEmbeddingNoticeSeen).not.toHaveBeenCalled();
  });
});

describe('embedding service: drop paths that the preset no longer indexes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    embeddingPrefs.set({ ...OFF_PREFS, embedding: 'yes' });
  });

  afterEach(async () => {
    fsStore.set(null);
    await stopEmbeddingIndex();
  });

  it('removes AGENTS.md chunks on open and keeps code files', async () => {
    vi.mocked(listProjectChunks).mockResolvedValueOnce([
      {
        id: 'a.ts#0',
        path: 'a.ts',
        hash: 'h1',
        startLine: 1,
        endLine: 1,
        text: 'code',
        dimensions: 2,
        vector: new Float32Array([1, 0]),
      },
      {
        id: 'AGENTS.md#0',
        path: 'AGENTS.md',
        hash: 'h2',
        startLine: 1,
        endLine: 2,
        text: 'rules',
        dimensions: 2,
        vector: new Float32Array([0, 1]),
      },
    ] as any);

    await onProjectOpened(PROJECT);
    await settle();

    expect(embeddingChunkCount()).toBe(1);
    expect(deleteProjectChunkIds).toHaveBeenCalledWith(PROJECT, ['AGENTS.md#0']);
    expect(removeVectors).toHaveBeenCalledWith(['AGENTS.md#0']);
  });
});

describe('embedding service: folder rules on reindex', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    embeddingPrefs.set({ ...OFF_PREFS, embedding: 'yes' });
  });

  afterEach(() => {
    fsStore.set(null);
  });

  it('sends only files allowed by the language and folder heuristics', async () => {
    const tree: Record<string, { path: string; kind: 'file' | 'directory' }[]> = {
      '': [
        { path: 'src', kind: 'directory' },
        { path: 'var', kind: 'directory' },
        { path: 'README.md', kind: 'file' },
        { path: 'data.json', kind: 'file' },
      ],
      src: [
        { path: 'src/a.ts', kind: 'file' },
        { path: 'src/app.log', kind: 'file' },
      ],
      var: [{ path: 'var/cache', kind: 'directory' }],
      'var/cache': [{ path: 'var/cache/test.php', kind: 'file' }],
    };
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async (rel = '') => tree[rel] ?? []),
    } as unknown as any;
    fsStore.set(fs);

    await onProjectOpened(PROJECT);
    await settle();
    await settle();

    const sent = new Set(vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0].map((item) => item.path)));
    expect([...sent].sort()).toEqual(['README.md', 'src/a.ts']);
    expect(fs.listDir).not.toHaveBeenCalledWith('var/cache');
  });
});

const LITE = 'icoder_lite_builtin';

function setUsage(balanceLite: number, balancePro = 0) {
  authState.set({ status: 'authenticated', user: null, plan: null, usage: { balanceLite, balancePro } as any });
}

function resetPrefs(patch: Record<string, unknown> = {}) {
  embeddingPrefs.set({
    embedding: 'yes',
    reranker: 'yes',
    dirs: {},
    embeddingModelId: null,
    rerankerModelId: null,
    ...patch,
  } as any);
}

function pausedFailure(seq: number) {
  return { status: 'failed', seq, path: 'a.ts', permanent: false, message: 'no tokens', code: 'insufficient_tokens' };
}

describe('embedding service: balance pause and resume', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPrefs({ embeddingModelId: LITE });
    setUsage(100);
    fsStore.set(null);
  });

  afterEach(async () => {
    fsStore.set(null);
    await stopEmbeddingIndex();
    authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
    resetPrefs();
  });

  it('with an empty balance nothing is sent, the file stays queued and the reason is shown', async () => {
    await onProjectOpened(PROJECT);
    await settle();
    setUsage(0);
    vi.clearAllMocks();

    await reindexFile('a.ts', 'v1');
    await settle();

    expect(enqueueIndex).not.toHaveBeenCalled();
    expect(get(embeddingQueueCountStore)).toBe(1);
    expect(get(embeddingBlockedReasonStore)).toContain('Lite');
  });

  it('a 402 from the worker keeps the queue record and shows the balance reason', async () => {
    await onProjectOpened(PROJECT);
    await settle();
    await reindexFile('a.ts', 'v1');
    await settle();

    emit(pausedFailure(lastSentSeq()));
    await settle();

    expect(get(embeddingQueueCountStore)).toBe(1);
    expect(get(embeddingBlockedReasonStore)).toBe(
      'Not enough tokens on the Lite balance. Indexing cannot continue until you top up the balance.',
    );
  });

  it('growing the balance resumes the paused queue', async () => {
    await onProjectOpened(PROJECT);
    await settle();
    await reindexFile('a.ts', 'v1');
    await settle();
    emit(pausedFailure(lastSentSeq()));
    await settle();

    setUsage(0);
    await settle();
    vi.clearAllMocks();
    setUsage(50);
    await settle();
    await settle();

    expect(enqueueIndex).toHaveBeenCalled();
    expect(get(embeddingBlockedReasonStore)).toBeNull();
  });

  it('manual rebuild refuses while the balance is empty and keeps the index', async () => {
    await onProjectOpened(PROJECT);
    await settle();
    setUsage(0);
    vi.clearAllMocks();

    await expect(rebuildProjectIndex()).rejects.toThrow('Lite');
    expect(replaceProjectChunks).not.toHaveBeenCalled();
  });
});

describe('embedding service: changing project models', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetPrefs({ embeddingModelId: 'emb' });
    setUsage(100);
    fsStore.set({
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => [{ path: 'a.ts', kind: 'file' }]),
    } as unknown as any);
    await onProjectOpened(PROJECT);
    await settle();
    await settle();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    fsStore.set(null);
    await stopEmbeddingIndex();
    authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
    resetPrefs();
  });

  it('an embedding model change drops the index and reindexes with the new model', async () => {
    await updateProjectEmbedding(PROJECT, { embeddingModelId: LITE });
    await settle();
    await settle();

    expect(cancelIndex).toHaveBeenCalledWith('all');
    expect(replaceProjectChunks).toHaveBeenCalledWith(PROJECT, [], 0);
    expect(get(embeddingPrefs).embeddingModelId).toBe(LITE);
    const sent = vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0]);
    expect(sent.map((item) => item.path)).toEqual(['a.ts']);
  });

  it('a reranker change does not touch the index', async () => {
    await updateProjectEmbedding(PROJECT, { rerankerModelId: LITE });
    await settle();

    expect(replaceProjectChunks).not.toHaveBeenCalled();
    expect(cancelIndex).not.toHaveBeenCalled();
  });
});

describe('embedding service: manual rebuild', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    fsStore.set(null);
  });

  it('drops every chunk and re-embeds all files without known digests', async () => {
    const fs = {
      readFile: vi.fn(async (path: string) => `body of ${path}`),
      listDir: vi.fn(async () => [
        { path: 'a.ts', kind: 'file' },
        { path: 'b.ts', kind: 'file' },
      ]),
    } as unknown as any;
    fsStore.set(fs);
    await onProjectOpened(PROJECT);
    await settle();
    vi.clearAllMocks();

    await rebuildProjectIndex();
    await settle();

    expect(cancelIndex).toHaveBeenCalledWith('all');
    expect(replaceProjectChunks).toHaveBeenCalledWith(PROJECT, [], 0);
    expect(embeddingChunkCount()).toBe(0);
    const sent = vi.mocked(enqueueIndex).mock.calls.flatMap((call) => call[0]);
    expect(sent.map((item) => item.path).sort()).toEqual(['a.ts', 'b.ts']);
    expect(sent.every((item) => item.knownDigest === undefined)).toBe(true);
  });
});

const EMBED_MODEL = {
  id: 'emb',
  name: 'Embedder',
  provider: 'openai',
  baseURL: 'https://example.test/v1',
  modelId: 'text-embedding',
  apiKey: 'k',
  proxyUrl: '',
  embedding: true,
};

const RANK_MODEL = {
  id: 'rank',
  name: 'Ranker',
  provider: 'openai',
  baseURL: 'https://example.test/v1',
  modelId: 'rerank',
  apiKey: 'k',
  proxyUrl: '',
  reranker: true,
};

describe('embedding service: semantic project search', () => {
  const stored = [
    {
      id: 'pay.ts#0',
      path: 'pay.ts',
      hash: 'h',
      startLine: 10,
      endLine: 40,
      text: 'pay.ts L10-40\nL10 settle payment',
      dimensions: 2,
      vector: new Float32Array([1, 0]),
    },
    {
      id: 'other.ts#0',
      path: 'other.ts',
      hash: 'h2',
      startLine: 3,
      endLine: 8,
      text: 'other.ts L3-8\nL3 render page',
      dimensions: 2,
      vector: new Float32Array([0, 1]),
    },
  ];

  beforeEach(async () => {
    vi.clearAllMocks();
    models.set([EMBED_MODEL, RANK_MODEL] as any);
    resetPrefs({ embeddingModelId: 'emb', rerankerModelId: 'rank' });
    setUsage(100);
    fsStore.set(null);
    vi.mocked(listProjectChunks).mockResolvedValue(stored as any);
    await onProjectOpened(PROJECT);
    await settle();
  });

  afterEach(async () => {
    fsStore.set(null);
    await stopEmbeddingIndex();
    authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
    resetPrefs();
    models.set([EMBED_MODEL, { id: LITE, name: 'i-coder Lite', provider: 'icoder_lite', baseURL: '', modelId: '', apiKey: '', proxyUrl: '' }] as any);
  });

  it('reranks a wider vector pool down to the limit and keeps line ranges', async () => {
    vi.mocked(searchVectors).mockResolvedValue(['pay.ts#0', 'other.ts#0']);
    vi.mocked(rerankRemote).mockResolvedValue([1, 0]);

    const hits = await searchCodeIndexHits('где обрабатываются платежи');

    expect(vi.mocked(searchVectors).mock.calls[0][1]).toBe(2);
    expect(vi.mocked(rerankRemote).mock.calls[0][2]).toEqual([
      'pay.ts L10-40\nL10 settle payment',
      'other.ts L3-8\nL3 render page',
    ]);
    expect(vi.mocked(rerankRemote).mock.calls[0][3]).toBe(20);
    expect(hits).toEqual([
      {
        id: 'other.ts#0',
        path: 'other.ts',
        startLine: 3,
        endLine: 8,
        text: 'other.ts L3-8\nL3 render page',
      },
      {
        id: 'pay.ts#0',
        path: 'pay.ts',
        startLine: 10,
        endLine: 40,
        text: 'pay.ts L10-40\nL10 settle payment',
      },
    ]);
  });

  it('keeps vector order when the reranker fails', async () => {
    vi.mocked(searchVectors).mockResolvedValue(['pay.ts#0', 'other.ts#0']);
    vi.mocked(rerankRemote).mockRejectedValueOnce(new Error('upstream'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchCodeIndexHits('платежи');

    expect(hits.map((hit) => hit.id)).toEqual(['pay.ts#0', 'other.ts#0']);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not rerank when the reranker is off', async () => {
    vi.mocked(searchVectors).mockResolvedValue(['other.ts#0', 'pay.ts#0']);

    const hits = await searchCodeIndexHits('платежи', { rerank: false });

    expect(rerankRemote).not.toHaveBeenCalled();
    expect(vi.mocked(searchVectors).mock.calls[0][1]).toBe(2);
    expect(hits.map((hit) => hit.id)).toEqual(['other.ts#0', 'pay.ts#0']);
  });

  it('asks the vector index for 40 candidates when the reranker is on', async () => {
    const many = Array.from({ length: 45 }, (_, i) => ({
      id: `f${i}.ts#0`,
      path: `f${i}.ts`,
      hash: 'h',
      startLine: 1,
      endLine: 2,
      text: `f${i}.ts L1-2\nL1 item ${i}`,
      dimensions: 2,
      vector: new Float32Array([1, 0]),
    }));
    await stopEmbeddingIndex();
    vi.mocked(listProjectChunks).mockResolvedValue(many as any);
    models.set([EMBED_MODEL, RANK_MODEL] as any);
    resetPrefs({ embeddingModelId: 'emb', rerankerModelId: 'rank' });
    await onProjectOpened(PROJECT);
    await settle();
    vi.mocked(searchVectors).mockResolvedValue(many.slice(0, 40).map((row) => row.id));
    vi.mocked(rerankRemote).mockResolvedValue(many.slice(0, 20).map((_, index) => index));

    const hits = await searchCodeIndexHits('платежи');

    expect(vi.mocked(searchVectors).mock.calls.at(-1)?.[1]).toBe(40);
    expect(vi.mocked(rerankRemote).mock.calls.at(-1)?.[3]).toBe(20);
    expect(hits).toHaveLength(20);
    expect(hits[0]).toMatchObject({ id: 'f0.ts#0', startLine: 1, endLine: 2 });
  });

  it('returns nothing and skips the network when the index is empty', async () => {
    await stopEmbeddingIndex();
    models.set([EMBED_MODEL, RANK_MODEL] as any);
    resetPrefs({ embeddingModelId: 'emb', rerankerModelId: 'rank' });

    await expect(searchCodeIndexHits('платежи')).resolves.toEqual([]);
    expect(embedQueryRemote).not.toHaveBeenCalled();
  });

  it('throws when no embedding model is available', async () => {
    models.set([]);
    resetPrefs({ embeddingModelId: null, rerankerModelId: null });

    await expect(searchCodeIndexHits('платежи')).rejects.toThrow(
      'No embedding model. Pick a model in the project settings, or enable the embedding checkbox on your BYOK model.',
    );
    expect(embedQueryRemote).not.toHaveBeenCalled();
  });

  it('throws when the embedding balance is empty', async () => {
    models.set([{ id: LITE, name: 'i-coder Lite', provider: 'icoder_lite', baseURL: '', modelId: '', apiKey: '', proxyUrl: '' }] as any);
    resetPrefs({ embeddingModelId: LITE });
    setUsage(0);

    await expect(searchCodeIndexHits('платежи')).rejects.toThrow('Lite');
    expect(embedQueryRemote).not.toHaveBeenCalled();
  });
});
