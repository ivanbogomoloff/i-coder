import type {
  ModelRequestPresetId,
  ModelRequestPresetValues,
  ModelRequestSettings,
  ProviderId,
} from '../types';
import { mergePayloadIntoBodyJson } from './extra';

export const MODEL_REQUEST_PRESET_IDS = ['low', 'medium', 'high'] as const;

export const MODEL_REQUEST_PRESETS: Record<
  ModelRequestPresetId,
  ModelRequestPresetValues & { reasoningBudget: number | null }
> = {
  low: { thinking: false, temperature: 0.2, reasoningBudget: 0 },
  medium: { thinking: true, temperature: 0.4, reasoningBudget: 2048 },
  high: { thinking: true, temperature: 0.6, reasoningBudget: null },
};

export const MODEL_REQUEST_PRESET_OPTIONS: {
  id: ModelRequestPresetId;
  icon: string;
  title: string;
  label: string;
}[] = [
  { id: 'low', icon: '⚡', title: 'Быстрый', label: '⚡ Быстрый' },
  { id: 'medium', icon: '⚖️', title: 'Базовый', label: '⚖️ Базовый' },
  { id: 'high', icon: '🧠', title: 'Эксперт', label: '🧠 Эксперт' },
];

export function defaultModelRequest(): ModelRequestSettings {
  return {
    preset: 'medium',
    presets: {
      low: { thinking: MODEL_REQUEST_PRESETS.low.thinking, temperature: MODEL_REQUEST_PRESETS.low.temperature },
      medium: {
        thinking: MODEL_REQUEST_PRESETS.medium.thinking,
        temperature: MODEL_REQUEST_PRESETS.medium.temperature,
      },
      high: {
        thinking: MODEL_REQUEST_PRESETS.high.thinking,
        temperature: MODEL_REQUEST_PRESETS.high.temperature,
      },
    },
  };
}

export function normalizeTemperature(value: number): number {
  if (!Number.isFinite(value)) return MODEL_REQUEST_PRESETS.medium.temperature;
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * 10) / 10;
}

export function isModelRequestPresetId(value: unknown): value is ModelRequestPresetId {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function currentModelRequest(settings: ModelRequestSettings): {
  preset: ModelRequestPresetId;
  thinking: boolean;
  temperature: number;
} {
  const values = settings.presets[settings.preset];
  return { preset: settings.preset, thinking: values.thinking, temperature: values.temperature };
}

/** Write thinking and temperature into the selected preset. The preset stays selected. */
export function withActiveValues(
  settings: ModelRequestSettings,
  next: { thinking: boolean; temperature: number },
): ModelRequestSettings {
  const temperature = normalizeTemperature(next.temperature);
  return {
    preset: settings.preset,
    presets: {
      ...settings.presets,
      [settings.preset]: { thinking: next.thinking, temperature },
    },
  };
}

export function selectModelRequestPreset(
  settings: ModelRequestSettings,
  preset: ModelRequestPresetId,
): ModelRequestSettings {
  return { ...settings, preset };
}

function presetValues(raw: unknown, fallback: ModelRequestPresetValues): ModelRequestPresetValues {
  if (!raw || typeof raw !== 'object') return fallback;
  const o = raw as Record<string, unknown>;
  return {
    thinking: typeof o.thinking === 'boolean' ? o.thinking : fallback.thinking,
    temperature:
      typeof o.temperature === 'number' ? normalizeTemperature(o.temperature) : fallback.temperature,
  };
}

export function normalizeModelRequest(raw: unknown): ModelRequestSettings {
  const fallback = defaultModelRequest();
  if (!raw || typeof raw !== 'object') return fallback;
  const o = raw as Record<string, unknown>;
  const presetsRaw = o.presets;
  if (presetsRaw && typeof presetsRaw === 'object') {
    const stored = presetsRaw as Record<string, unknown>;
    return {
      preset: isModelRequestPresetId(o.preset) ? o.preset : 'medium',
      presets: {
        low: presetValues(stored.low, fallback.presets.low),
        medium: presetValues(stored.medium, fallback.presets.medium),
        high: presetValues(stored.high, fallback.presets.high),
      },
    };
  }
  const preset: ModelRequestPresetId = isModelRequestPresetId(o.preset) ? o.preset : 'medium';
  const thinking = typeof o.thinking === 'boolean' ? o.thinking : fallback.presets[preset].thinking;
  const temperature =
    typeof o.temperature === 'number'
      ? normalizeTemperature(o.temperature)
      : fallback.presets[preset].temperature;
  return {
    ...fallback,
    preset,
    presets: {
      ...fallback.presets,
      [preset]: { thinking, temperature },
    },
  };
}

/**
 * Reasoning token cap sent upstream.
 * `null` means omit the cap: thinking off, Expert, or a zero budget (Fast with thinking on).
 * A zero cap would turn thinking off on vLLM.
 */
export function reasoningBudgetFor(settings: ModelRequestSettings): number | null {
  const current = currentModelRequest(settings);
  if (!current.thinking) return null;
  const budget = MODEL_REQUEST_PRESETS[current.preset].reasoningBudget;
  if (budget == null || budget <= 0) return null;
  return budget;
}

export function modelRequestHeaders(settings: ModelRequestSettings): Record<string, string> {
  const current = currentModelRequest(settings);
  const headers: Record<string, string> = {
    'X-ICoder-Request-Preset': current.preset,
    'X-ICoder-Thinking': current.thinking ? '1' : '0',
    'X-ICoder-Temperature': String(current.temperature),
  };
  const budget = reasoningBudgetFor(settings);
  if (budget != null) headers['X-ICoder-Reasoning-Budget'] = String(budget);
  return headers;
}

/** OpenAI/Qwen body the i-coder gateway builds from the headers above. BYOK sends this directly. */
export function modelRequestPayload(settings: ModelRequestSettings): Record<string, unknown> {
  const current = currentModelRequest(settings);
  const extra: Record<string, unknown> = {
    chat_template_kwargs: { enable_thinking: current.thinking },
  };
  const budget = reasoningBudgetFor(settings);
  if (budget != null) extra.thinking_token_budget = budget;
  return {
    temperature: current.temperature,
    reasoning_effort: current.thinking ? current.preset : 'none',
    extra_body: extra,
  };
}

/** Gemini 2.5, Gemini 3, and models whose id says they think. */
export function geminiSupportsThinking(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();
  return id.includes('gemini-2.5') || id.includes('gemini-3') || id.includes('thinking');
}

const ANTHROPIC_THINKING_FLOOR = 8192;
const ANTHROPIC_OUTPUT_RESERVE = 4096;

function parseRequestBody(bodyJson: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(bodyJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Anthropic rejects OpenAI sampling fields. Thinking requires max_tokens above the budget and no temperature. */
function anthropicRequestBody(bodyJson: string, settings: ModelRequestSettings): string {
  const parsed = parseRequestBody(bodyJson);
  if (!parsed) return bodyJson;
  const current = currentModelRequest(settings);
  delete parsed.reasoning_effort;
  delete parsed.extra_body;
  if (!current.thinking) {
    delete parsed.thinking;
    parsed.temperature = current.temperature;
    return JSON.stringify(parsed);
  }
  delete parsed.temperature;
  const budget = reasoningBudgetFor(settings) ?? ANTHROPIC_THINKING_FLOOR;
  parsed.thinking = { type: 'enabled', budget_tokens: budget };
  const maxTokens =
    typeof parsed.max_tokens === 'number' && Number.isFinite(parsed.max_tokens) ? parsed.max_tokens : 0;
  const floor = budget + ANTHROPIC_OUTPUT_RESERVE;
  if (maxTokens < floor) parsed.max_tokens = floor;
  return JSON.stringify(parsed);
}

/** Codex/openai-oauth rejects temperature. Effort is low|medium|high; Qwen extra_body is omitted. */
function codexRequestBody(bodyJson: string, settings: ModelRequestSettings): string {
  const parsed = parseRequestBody(bodyJson);
  if (!parsed) return bodyJson;
  const current = currentModelRequest(settings);
  delete parsed.extra_body;
  delete parsed.temperature;
  if (current.thinking) parsed.reasoning_effort = current.preset;
  else delete parsed.reasoning_effort;
  return JSON.stringify(parsed);
}

/** Gemini sampling lives under generationConfig. Thinking budget is only sent when the model accepts it. */
function geminiRequestBody(bodyJson: string, settings: ModelRequestSettings, modelId: string): string {
  const parsed = parseRequestBody(bodyJson);
  if (!parsed) return bodyJson;
  const current = currentModelRequest(settings);
  delete parsed.temperature;
  delete parsed.reasoning_effort;
  delete parsed.extra_body;
  const existing = parsed.generationConfig;
  const generationConfig: Record<string, unknown> =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  generationConfig.temperature = current.temperature;
  const budget = reasoningBudgetFor(settings);
  if (current.thinking && budget != null && geminiSupportsThinking(modelId)) {
    generationConfig.thinkingConfig = { thinkingBudget: budget };
  } else {
    delete generationConfig.thinkingConfig;
  }
  parsed.generationConfig = generationConfig;
  return JSON.stringify(parsed);
}

/**
 * i-coder sends headers only; the gateway assembles the JSON body.
 * OpenAI-compatible BYOK writes temperature, reasoning_effort, and extra_body into the JSON body.
 * Anthropic, Gemini, and Codex receive their own sampling fields.
 */
export function applyModelRequestToInit(
  init: RequestInit | undefined,
  settings: ModelRequestSettings,
  opts?: { icoder?: boolean; provider?: ProviderId; modelId?: string },
): RequestInit {
  if (opts?.icoder) {
    const headers = new Headers(init?.headers || {});
    for (const [key, value] of Object.entries(modelRequestHeaders(settings))) {
      headers.set(key, value);
    }
    return { ...init, headers };
  }
  let body = init?.body;
  if (typeof body === 'string') {
    if (opts?.provider === 'anthropic') body = anthropicRequestBody(body, settings);
    else if (opts?.provider === 'gemini') body = geminiRequestBody(body, settings, opts.modelId ?? '');
    else if (opts?.provider === 'codex') body = codexRequestBody(body, settings);
    else body = mergePayloadIntoBodyJson(body, modelRequestPayload(settings));
  }
  return { ...init, body };
}
