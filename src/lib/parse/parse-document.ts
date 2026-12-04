import {
  PARSED_DOCUMENT_BYTE_CAP,
  parsedDocumentKind,
  type ParsedSlice,
} from './markdown';
import type { ParseWorkerRequest, ParseWorkerResponse } from './protocol';

export { PARSED_DOCUMENT_BYTE_CAP, PARSED_READ_LINE_CAP, parsedDocumentKind } from './markdown';

export function isParsedDocumentPath(path: string): boolean {
  return parsedDocumentKind(path) != null;
}

type Job = {
  request: ParseWorkerRequest;
  signal?: AbortSignal;
  settled: boolean;
  resolve: (value: ParsedSlice) => void;
  reject: (error: unknown) => void;
};

let worker: Worker | null = null;
let active: Job | null = null;
let seq = 0;
const queue: Job[] = [];

function settle(job: Job, run: () => void) {
  if (job.settled) return;
  job.settled = true;
  run();
}

function dropWorker() {
  worker?.terminate();
  worker = null;
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./parser.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<ParseWorkerResponse>) => {
    const job = active;
    if (!job || event.data?.id !== job.request.id) return;
    active = null;
    const data = event.data;
    settle(job, () => {
      if (data.ok) {
        job.resolve({ text: data.text, totalLines: data.totalLines, startLine: data.startLine });
      } else {
        job.reject(new Error(data.error || 'parse failed'));
      }
    });
    pump();
  };
  worker.onerror = (event) => {
    const job = active;
    active = null;
    dropWorker();
    const message = event.message || 'parser worker failed';
    if (job) settle(job, () => job.reject(new Error(message)));
    pump();
  };
  return worker;
}

function failAborted(job: Job) {
  settle(job, () => job.reject(new DOMException('Aborted', 'AbortError')));
}

function abortActive(job: Job) {
  if (active !== job) return;
  active = null;
  dropWorker();
  failAborted(job);
  pump();
}

function pump() {
  if (active || queue.length === 0) return;
  const job = queue.shift();
  if (!job) return;
  if (job.signal?.aborted) {
    failAborted(job);
    pump();
    return;
  }
  active = job;
  const onAbort = () => {
    job.signal?.removeEventListener('abort', onAbort);
    abortActive(job);
  };
  job.signal?.addEventListener('abort', onAbort, { once: true });
  const previousResolve = job.resolve;
  const previousReject = job.reject;
  job.resolve = (value) => {
    job.signal?.removeEventListener('abort', onAbort);
    previousResolve(value);
  };
  job.reject = (error) => {
    job.signal?.removeEventListener('abort', onAbort);
    previousReject(error);
  };
  ensureWorker().postMessage(job.request, [job.request.buffer]);
}

function copyBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Parse xlsx or pdf bytes off the main thread. One request runs at a time. */
export function parseDocumentBytes(
  bytes: Uint8Array,
  path: string,
  range?: { startLine?: number; endLine?: number },
  signal?: AbortSignal,
): Promise<ParsedSlice> {
  const ext = parsedDocumentKind(path);
  if (!ext) return Promise.reject(new Error('unsupported document'));
  if (bytes.byteLength > PARSED_DOCUMENT_BYTE_CAP) {
    return Promise.reject(new Error('file is larger than 32 MB'));
  }
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const job: Job = {
      request: {
        id: ++seq,
        ext,
        buffer: copyBuffer(bytes),
        startLine: range?.startLine,
        endLine: range?.endLine,
      },
      signal,
      settled: false,
      resolve,
      reject,
    };
    queue.push(job);
    pump();
  });
}
