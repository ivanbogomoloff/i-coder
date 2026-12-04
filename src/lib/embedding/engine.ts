import IndexWorker from './index.worker.ts?worker';
import { httpFetch } from '../platform/http';
import type { IndexItem, IndexStatus } from './queue-core';
import type { EmbedSpec, WorkerIndexResult, WorkerInMsg, WorkerOutMsg } from './wire';

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let seq = 1;
const pending = new Map<number, Pending>();
let onResult: ((result: WorkerIndexResult) => void) | null = null;
let onStatus: ((status: IndexStatus) => void) | null = null;

function client(): Worker {
  if (!worker) {
    worker = new IndexWorker();
    worker.onmessage = (event: MessageEvent<WorkerOutMsg>) => {
      const data = event.data;
      if (data.type === 'result') {
        onResult?.(data.result);
        return;
      }
      if (data.type === 'status') {
        onStatus?.(data.status);
        return;
      }
      if (data.type === 'relay') {
        void relayRequest(data);
        return;
      }
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      if (data.type === 'error') job.reject(new Error(data.message || 'index worker failed'));
      else job.resolve(data);
    };
    worker.onerror = (event) => {
      for (const job of pending.values()) job.reject(new Error(event.message || 'index worker failed'));
      pending.clear();
    };
  }
  return worker;
}

/** Desktop: perform the worker's HTTP call through the Tauri-aware fetch (cookie jar). */
async function relayRequest(msg: Extract<WorkerOutMsg, { type: 'relay' }>): Promise<void> {
  const reply = (payload: Extract<WorkerInMsg, { type: 'relay-reply' }>) => client().postMessage(payload);
  try {
    const res = await httpFetch(msg.url, msg.init);
    const text = await res.text();
    reply({ type: 'relay-reply', rid: msg.rid, status: res.status, ok: res.ok, text });
  } catch (error) {
    reply({
      type: 'relay-reply',
      rid: msg.rid,
      status: null,
      ok: false,
      text: '',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function call<T>(message: Record<string, unknown>): Promise<T> {
  const id = seq++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (value) => resolve(value as T), reject });
    client().postMessage({ ...message, id });
  });
}

/** Subscribes to queue output: finished files and queue status. */
export function setIndexListeners(listeners: {
  onResult: (result: WorkerIndexResult) => void;
  onStatus?: (status: IndexStatus) => void;
}): void {
  onResult = listeners.onResult;
  onStatus = listeners.onStatus ?? null;
}

export function enqueueIndex(items: IndexItem[], spec: EmbedSpec): Promise<void> {
  return call({ type: 'enqueue', items, spec }).then(() => undefined);
}

export function cancelIndex(paths: string[] | 'all'): Promise<void> {
  return call({ type: 'cancel', paths }).then(() => undefined);
}

export function embedQueryRemote(spec: EmbedSpec, text: string): Promise<Float32Array> {
  return call<{ vectors: Float32Array[] }>({ type: 'embed-query', spec, text }).then((res) => {
    const vector = res.vectors[0];
    if (!vector) throw new Error('empty embedding');
    return vector;
  });
}

export function rerankRemote(spec: EmbedSpec, query: string, documents: string[], topN: number): Promise<number[]> {
  return call<{ order: number[] }>({ type: 'rerank', spec, query, documents, topN }).then((res) => res.order);
}

export function resetVectorIndex(): Promise<void> {
  return call({ type: 'reset' }).then(() => undefined);
}

export function loadVectors(dimensions: number, entries: { id: string; vector: Float32Array }[]): Promise<void> {
  return call({ type: 'load', dimensions, entries }).then(() => undefined);
}

export function upsertVectors(dimensions: number, entries: { id: string; vector: Float32Array }[]): Promise<void> {
  return call({ type: 'upsert', dimensions, entries }).then(() => undefined);
}

export function removeVectors(ids: string[]): Promise<void> {
  return call({ type: 'remove', ids }).then(() => undefined);
}

export function searchVectors(vector: Float32Array, k: number): Promise<string[]> {
  return call<{ ids: string[] }>({ type: 'search', vector, k }).then((res) => res.ids ?? []);
}
