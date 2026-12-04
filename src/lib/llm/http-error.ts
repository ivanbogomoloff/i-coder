import { APICallError, RetryError } from 'ai';
import { tr } from '../i18n';
import {
  isProviderHttpErrorStatus,
  LlmHttpError,
  llmHttpErrorFromResponse,
  traceIdFromHeaders,
} from './client';

/** Walk cause chain and RetryError.lastError / errors. */
export function unwrapErrorChain(e: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [e];

  while (queue.length) {
    const cur = queue.shift();
    if (cur == null || seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);

    if (cur instanceof Error && cur.cause != null) {
      queue.push(cur.cause);
    }
    if (RetryError.isInstance(cur)) {
      if (cur.lastError != null) queue.push(cur.lastError);
      for (const nested of cur.errors) {
        queue.push(nested);
      }
    }
  }

  return out;
}

/** WKWebView says "Load failed"; Chromium "Failed to fetch"; Firefox "NetworkError…". */
const BROWSER_FETCH_FAILURE =
  /load failed|failed to fetch|networkerror when attempting to fetch resource/i;

function browserFetchFailureMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return BROWSER_FETCH_FAILURE.test(message.trim());
}

/** True when the error or any wrapped cause is a browser/WKWebView fetch failure. */
export function isBrowserFetchFailure(error: unknown): boolean {
  return unwrapErrorChain(error).some(browserFetchFailureMessage);
}

export function browserFetchFailureText(_ru: boolean): string {
  return tr('lib.llm.fetchFailed');
}

/** Map AI SDK / fetch errors to LlmHttpError for chat bubbles. */
export function toLlmHttpError(e: unknown): LlmHttpError | null {
  for (const cur of unwrapErrorChain(e)) {
    if (cur instanceof LlmHttpError) return cur;

    if (APICallError.isInstance(cur) && isProviderHttpErrorStatus(cur.statusCode)) {
      const mapped = llmHttpErrorFromResponse(
        cur.statusCode,
        '',
        cur.responseBody || cur.message,
      );
      if (!mapped.traceId.trim()) {
        mapped.traceId = traceIdFromHeaders(cur.responseHeaders);
      }
      return mapped;
    }

    if (cur instanceof Error) {
      const m = cur.message.match(/\b([345]\d{2})\b/);
      if (m) {
        const status = Number(m[1]);
        if (status >= 300 && status < 400) {
          return llmHttpErrorFromResponse(status, '', cur.message);
        }
        if (isProviderHttpErrorStatus(status)) {
          return llmHttpErrorFromResponse(status, '', cur.message);
        }
      }
    }
  }
  return null;
}
