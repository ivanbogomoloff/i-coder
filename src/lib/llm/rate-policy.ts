import { isIcoderFamily, type LlmModel } from '../types';
import { isBrowserFetchFailure } from './http-error';

const MAX_PAUSE_SECONDS = 300;
const MAX_ATTEMPTS = 10;

const lastRequestAt = new Map<string, number>();

export type ModelRatePolicy = {
  requestPauseSeconds: number;
  retryAttempts: number;
  retryBackoffSeconds: number;
};

function clampInt(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function modelRatePolicy(model: Pick<LlmModel, 'requestPauseSeconds' | 'retryAttempts' | 'retryBackoffSeconds'>): ModelRatePolicy {
  return {
    requestPauseSeconds: clampInt(model.requestPauseSeconds, 0, MAX_PAUSE_SECONDS),
    retryAttempts: clampInt(model.retryAttempts, 0, MAX_ATTEMPTS),
    retryBackoffSeconds: clampInt(model.retryBackoffSeconds, 0, MAX_PAUSE_SECONDS),
  };
}

/** Fields to persist. Zeros are omitted so an untouched model stays unchanged. */
export function ratePolicyFields(model: LlmModel): Partial<LlmModel> {
  const policy = modelRatePolicy(model);
  return {
    ...(policy.requestPauseSeconds > 0 ? { requestPauseSeconds: policy.requestPauseSeconds } : {}),
    ...(policy.retryAttempts > 0 ? { retryAttempts: policy.retryAttempts } : {}),
    ...(policy.retryBackoffSeconds > 0 ? { retryBackoffSeconds: policy.retryBackoffSeconds } : {}),
  };
}

export function ratePolicyActive(model: Pick<LlmModel, 'provider' | 'requestPauseSeconds' | 'retryAttempts' | 'retryBackoffSeconds'>): boolean {
  if (isIcoderFamily(model.provider)) return false;
  const policy = modelRatePolicy(model);
  return policy.requestPauseSeconds > 0 || policy.retryAttempts > 0 || policy.retryBackoffSeconds > 0;
}

/** AI SDK retries as well. Turn them off when this model has its own retry count. */
export function sdkMaxRetries(model: LlmModel): 0 | undefined {
  if (isIcoderFamily(model.provider)) return undefined;
  return modelRatePolicy(model).retryAttempts > 0 ? 0 : undefined;
}

export function resetModelRateClock(): void {
  lastRequestAt.clear();
}

export function paceDelayMs(modelId: string, pauseSeconds: number, now = Date.now()): number {
  if (pauseSeconds <= 0) return 0;
  const last = lastRequestAt.get(modelId) ?? 0;
  return Math.max(0, last + pauseSeconds * 1000 - now);
}

export function noteModelRequest(modelId: string, now = Date.now()): void {
  lastRequestAt.set(modelId, now);
}

/** Delay after 429/5xx/network failure number `attempt` (1-based). */
export function retryDelayMs(policy: ModelRatePolicy, attempt: number): number {
  const n = attempt < 1 ? 1 : attempt;
  return (policy.requestPauseSeconds + policy.retryBackoffSeconds * n) * 1000;
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new DOMException('The operation was aborted.', 'AbortError');
  return error;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal as AbortSignal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Spaces BYOK calls and retries 429, 5xx, and network failures.
 * Built-in i-coder models pass through: the gateway already paces and retries 429.
 */
export async function fetchWithModelRatePolicy(
  model: LlmModel,
  run: () => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  if (isIcoderFamily(model.provider)) return run();
  const policy = modelRatePolicy(model);
  const abort = signal ?? undefined;
  await sleep(paceDelayMs(model.id, policy.requestPauseSeconds), abort);
  noteModelRequest(model.id);
  let attempt = 0;
  for (;;) {
    try {
      const response = await run();
      if (attempt < policy.retryAttempts && isRetryableHttpStatus(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        attempt += 1;
        await sleep(retryDelayMs(policy, attempt), abort);
        noteModelRequest(model.id);
        continue;
      }
      return response;
    } catch (error) {
      if (abort?.aborted || isAbortError(error)) throw error;
      const retryable = isBrowserFetchFailure(error) || error instanceof TypeError;
      if (attempt < policy.retryAttempts && retryable) {
        attempt += 1;
        await sleep(retryDelayMs(policy, attempt), abort);
        noteModelRequest(model.id);
        continue;
      }
      throw error;
    }
  }
}
