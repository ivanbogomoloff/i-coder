import type { ProviderId } from '../types';
import { providerNeedsSessionId } from '../types';

const SESSION_KEY = 'ai-context:llm-session-id';

/** App title sent on every outbound request to an AI model. */
export const LLM_APP_TITLE_HEADER = 'X-Title';
export const LLM_APP_TITLE = 'aI Coder';

let memorySessionId: string | null = null;

function readSessionStore(): string | null {
  if (typeof sessionStorage === 'undefined') return memorySessionId;
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return memorySessionId;
  }
}

function writeSessionStore(id: string): void {
  memorySessionId = id;
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(SESSION_KEY, id);
  } catch {
    /* private mode / quota — keep memory fallback */
  }
}

/** Stable UUID for this browser tab (Cloud.ru KV-cache / sticky session). */
export function getLlmSessionId(): string {
  let id = readSessionStore();
  if (!id) {
    id = crypto.randomUUID();
    writeSessionStore(id);
  }
  return id;
}

/** Fresh UUID per outbound LLM HTTP request (Yandex / ops diagnostics). */
export function newClientRequestId(): string {
  return crypto.randomUUID();
}

/** Providers that need sticky X-Session-ID (i-coder gateway). */
export function needsSessionId(provider: ProviderId): boolean {
  return providerNeedsSessionId(provider);
}

/** Headers for cache stickiness + request tracing. */
export function llmCacheHeaders(provider: ProviderId): Record<string, string> {
  const headers: Record<string, string> = {
    'x-client-request-id': newClientRequestId(),
  };
  if (needsSessionId(provider)) {
    headers['X-Session-ID'] = getLlmSessionId();
  }
  return headers;
}

/** Test helper: clear in-memory + sessionStorage session id. */
export function resetLlmSessionIdForTests(): void {
  memorySessionId = null;
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}
