/**
 * Strip balance_* / phase events / icoder_usage from i-coder SSE and JSON
 * and report them to callers. Keeps OpenAI-compatible delta.content lines
 * intact for the AI SDK.
 */
import { writable } from 'svelte/store';
import type { LlmCallUsage } from '../types';

/** null until a routed i-coder response reports whether the model can think. */
export const thinkingSupported = writable<boolean | null>(null);

export type StreamPhaseName = 'thinking' | 'reasoning' | 'generating';

export type StreamPhase = {
  phase: StreamPhaseName;
  message: string;
  tokens?: number;
};

export type StreamPhaseListener = (phase: StreamPhase | null) => void;

export type IcoderUsageListener = (usage: LlmCallUsage) => void;

type BalancePatch = { balanceLite?: number; balancePro?: number };
type BalanceListener = (patch: BalancePatch) => void;

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Read the gateway usage object. Null when the call reported no prompt and no completion. */
export function parseIcoderUsage(raw: unknown): LlmCallUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const usage = raw as Record<string, unknown>;
  const promptTokens = nonNegative(usage.prompt_tokens);
  const completionTokens = nonNegative(usage.completion_tokens);
  if (promptTokens <= 0 && completionTokens <= 0) return null;
  const parsed: LlmCallUsage = {
    promptTokens,
    completionTokens,
    precachedTokens: nonNegative(usage.precached_prompt_tokens),
    reasoningTokens: nonNegative(usage.reasoning_tokens),
  };
  if (typeof usage.billable_tokens === 'number' && Number.isFinite(usage.billable_tokens)) {
    parsed.billableTokens = Math.max(0, Math.floor(usage.billable_tokens));
  }
  return parsed;
}

/** Strip balance, thinking flag and usage from one JSON object. Returns true when the object changed. */
function consumeIcoderFields(
  json: Record<string, unknown>,
  onBalance: BalanceListener,
  onUsage?: IcoderUsageListener,
): boolean {
  const patch: BalancePatch = {};
  let changed = false;
  if (typeof json.balance_lite === 'number' && Number.isFinite(json.balance_lite)) {
    patch.balanceLite = json.balance_lite;
    delete json.balance_lite;
    changed = true;
  }
  if (typeof json.balance_pro === 'number' && Number.isFinite(json.balance_pro)) {
    patch.balancePro = json.balance_pro;
    delete json.balance_pro;
    changed = true;
  }
  if (typeof json.thinking_supported === 'boolean') {
    thinkingSupported.set(json.thinking_supported);
    delete json.thinking_supported;
    changed = true;
  }
  const usage = parseIcoderUsage(json.icoder_usage);
  if (usage) {
    delete json.icoder_usage;
    onUsage?.(usage);
    changed = true;
  }
  if (patch.balanceLite != null || patch.balancePro != null) onBalance(patch);
  return changed;
}

let phaseListener: StreamPhaseListener | null = null;

/** Subscribe to deterministic backend phase heartbeats (ChatPanel / agent loop). */
export function setStreamPhaseListener(fn: StreamPhaseListener | null): void {
  phaseListener = fn;
}

export function notifyStreamPhase(phase: StreamPhase | null): void {
  phaseListener?.(phase);
}

function isPhaseName(v: unknown): v is StreamPhaseName {
  return v === 'thinking' || v === 'reasoning' || v === 'generating';
}

function parsePhaseEvent(json: Record<string, unknown>): StreamPhase | null {
  if (json.type !== 'phase' || !isPhaseName(json.phase)) return null;
  const message = typeof json.message === 'string' ? json.message : '';
  const tokens =
    typeof json.tokens === 'number' && Number.isFinite(json.tokens)
      ? Math.max(0, Math.floor(json.tokens))
      : undefined;
  return { phase: json.phase, message, tokens };
}

/**
 * Rewrite one SSE line. Returns null when the line should be dropped
 * (phase heartbeats — consumed locally, not forwarded to the AI SDK).
 */
export function rewriteIcoderSSELine(
  line: string,
  onBalance: BalanceListener,
  onPhase?: StreamPhaseListener,
  onUsage?: IcoderUsageListener,
): string | null {
  const dataIdx = line.indexOf('data:');
  if (dataIdx < 0) return line;
  const after = line.slice(dataIdx + 5);
  const data = after.trim();
  if (!data || data === '[DONE]') return line;
  try {
    const json = JSON.parse(data) as Record<string, unknown>;
    if (!json || typeof json !== 'object') return line;

    const phase = parsePhaseEvent(json);
    if (phase) {
      onPhase?.(phase);
      phaseListener?.(phase);
      return null;
    }

    if (!consumeIcoderFields(json, onBalance, onUsage)) return line;
    const space = after.startsWith(' ') ? ' ' : '';
    return `${line.slice(0, dataIdx)}data:${space}${JSON.stringify(json)}`;
  } catch {
    return line;
  }
}

/** Tee an SSE Response: strip balance/phase fields and invoke callbacks. */
function tapIcoderJsonResponse(
  res: Response,
  onBalance: BalanceListener,
  onUsage?: IcoderUsageListener,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const raw = await res.text();
      try {
        const json = JSON.parse(raw) as Record<string, unknown>;
        if (json && typeof json === 'object' && !Array.isArray(json)) {
          consumeIcoderFields(json, onBalance, onUsage);
          controller.enqueue(encoder.encode(JSON.stringify(json)));
          controller.close();
          return;
        }
      } catch {
        // Keep the original body when it is not a JSON object.
      }
      if (raw) controller.enqueue(encoder.encode(raw));
      controller.close();
    },
  });
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

export function tapIcoderBalanceStream(
  res: Response,
  onBalance: BalanceListener,
  onPhase?: StreamPhaseListener,
  onUsage?: IcoderUsageListener,
): Response {
  if (!res.body || !res.ok) return res;
  const ct = (res.headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('application/json') && !ct.includes('text/event-stream')) {
    return tapIcoderJsonResponse(res, onBalance, onUsage);
  }
  if (!ct.includes('text/event-stream') && !ct.includes('stream')) return res;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';

  const rewriteBufferedLines = (flush = false): string => {
    if (flush) buffer += decoder.decode();
    const parts = buffer.split('\n');
    buffer = flush ? '' : (parts.pop() ?? '');
    let out = '';
    for (const line of parts) {
      const rewritten = rewriteIcoderSSELine(line, onBalance, onPhase, onUsage);
      if (rewritten != null) out += rewritten + '\n';
    }
    if (flush && buffer) {
      const rewritten = rewriteIcoderSSELine(buffer, onBalance, onPhase, onUsage);
      if (rewritten != null) out += rewritten;
      buffer = '';
    }
    return out;
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      // A raw chunk may contain only a phase event. Keep draining until there
      // is actual OpenAI SSE data to enqueue or the upstream stream ends.
      // Returning from pull() after enqueueing only phase separators can leave
      // some browser implementations waiting despite [DONE] already arriving.
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          const out = rewriteBufferedLines(true);
          if (out.trim()) {
            controller.enqueue(encoder.encode(out));
          }
          onPhase?.(null);
          phaseListener?.(null);
          controller.close();
          return;
        }

        buffer += decoder.decode(value, { stream: true });
        const out = rewriteBufferedLines();
        if (out.trim()) {
          controller.enqueue(encoder.encode(out));
          return;
        }
      }
    },
    cancel(reason) {
      onPhase?.(null);
      phaseListener?.(null);
      return reader.cancel(reason);
    },
  });

  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}
