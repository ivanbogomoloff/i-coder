import type { ParsedKind } from './markdown';

export type ParseWorkerRequest = {
  id: number;
  ext: ParsedKind;
  buffer: ArrayBuffer;
  startLine?: number;
  endLine?: number;
};

export type ParseWorkerSuccess = {
  id: number;
  ok: true;
  text: string;
  totalLines: number;
  startLine: number;
};

export type ParseWorkerFailure = {
  id: number;
  ok: false;
  error: string;
};

export type ParseWorkerResponse = ParseWorkerSuccess | ParseWorkerFailure;
