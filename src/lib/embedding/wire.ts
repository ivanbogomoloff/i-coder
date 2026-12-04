import type { CodeChunk } from './skeleton';
import type { IndexItem, IndexResult, IndexStatus } from './queue-core';

/** Plain, structured-cloneable description of one embedding or rerank POST. */
export type EmbedSpec = {
  url: string;
  headers: Record<string, string>;
  credentials: 'include' | 'omit';
  /** Model field for the request body (empty for the i-coder gateway). */
  model: string;
  /** Desktop: the worker asks the main thread to perform the request (Tauri cookie jar). */
  relay: boolean;
};

export type RelayInit = {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  credentials: 'include' | 'omit';
};

type Vec = { id: string; vector: Float32Array };

export type WorkerIndexResult = IndexResult<CodeChunk>;

export type WorkerInMsg =
  | { id: number; type: 'enqueue'; items: IndexItem[]; spec: EmbedSpec }
  | { id: number; type: 'cancel'; paths: string[] | 'all' }
  | { id: number; type: 'embed-query'; spec: EmbedSpec; text: string }
  | { id: number; type: 'rerank'; spec: EmbedSpec; query: string; documents: string[]; topN: number }
  | { id: number; type: 'reset' }
  | { id: number; type: 'load'; dimensions: number; entries: Vec[] }
  | { id: number; type: 'upsert'; dimensions: number; entries: Vec[] }
  | { id: number; type: 'remove'; ids: string[] }
  | { id: number; type: 'search'; vector: Float32Array; k: number }
  | { type: 'relay-reply'; rid: number; status: number | null; ok: boolean; text: string; error?: string };

export type WorkerOutMsg =
  | { id: number; type: 'ok' }
  | { id: number; type: 'error'; message: string }
  | { id: number; type: 'hits'; ids: string[] }
  | { id: number; type: 'vectors'; vectors: Float32Array[] }
  | { id: number; type: 'order'; order: number[] }
  | { type: 'result'; result: WorkerIndexResult }
  | { type: 'status'; status: IndexStatus }
  | { type: 'relay'; rid: number; url: string; init: RelayInit };
