/** Empty-context token estimate sent as X-ICoder-Cached-Prefix-Tokens. */

let cachedPrefixTokens = 0;
/** True after a chat completion for this tab reached the upstream. */
let sessionWarm = false;

const COLD_STATUSES = new Set([302, 400, 401, 402, 403, 413, 429, 503]);

export function setCachedPrefixTokens(n: number): void {
  if (!Number.isFinite(n) || n <= 0) {
    cachedPrefixTokens = 0;
    return;
  }
  cachedPrefixTokens = Math.floor(n);
}

export function getCachedPrefixTokens(): number {
  return cachedPrefixTokens;
}

export function isCachedPrefixSessionWarm(): boolean {
  return sessionWarm;
}

/**
 * Prefix the balance preflight may discount. Zero until this sticky session
 * has already forwarded a prompt, matching the server warmth map.
 */
export function cachedPrefixDiscount(): number {
  if (!sessionWarm) return 0;
  return cachedPrefixTokens;
}

/** Mark the session warm when the response is not a preflight rejection. */
export function noteIcoderCompletionStatus(status: number): void {
  if (!COLD_STATUSES.has(status)) sessionWarm = true;
}

export function resetCachedPrefixForTests(): void {
  cachedPrefixTokens = 0;
  sessionWarm = false;
}
