import { isIcoderBuiltin, type LlmModel } from '../types';

export const DEFAULT_AGENT_STEPS = 12;
/** Agent step budget for built-in Lite/Pro. Custom models keep DEFAULT_AGENT_STEPS. */
export const BUILTIN_AGENT_STEPS = 50;
export const DEFAULT_NUDGE_RETRIES = 2;
/** Cap on follow-up requests after a failed command or protocol error. Each still spends a step. */
export const MAX_SELF_CORRECTIONS = 10;

function bounded(raw: number | null | undefined, min: number, max: number, fallback: number): number {
  if (raw == null || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

/** Agent step budget. Built-in i-coder models stay at 50. */
export function agentStepLimitFor(model: LlmModel): number {
  if (isIcoderBuiltin(model)) return BUILTIN_AGENT_STEPS;
  return bounded(model.agentStepLimit, 1, 100, DEFAULT_AGENT_STEPS);
}

/** How many times to re-prompt a reply that has no actions and no `<done />`. Built-ins stay at 2. */
export function nudgeLimitFor(model: LlmModel): number {
  if (isIcoderBuiltin(model)) return DEFAULT_NUDGE_RETRIES;
  return bounded(model.nudgeLimit, 0, 20, DEFAULT_NUDGE_RETRIES);
}
